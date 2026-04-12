import { encodeBinaryPacket, MESSAGE_TYPES, MEDIA_FORMATS } from "../protocol.js";
import { getLatestAnnotatedFrame, clearLatestAnnotatedFrame } from "./videoProcessor.js";

type SendFn = (data: Uint8Array, options: { binary: true }) => void;

const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";
const OPENAI_TTS_URL = "https://api.openai.com/v1/audio/speech";

const SYSTEM_PROMPT = `You are a real-time violin coaching assistant. You receive a single video frame with a skeleton overlay on the player.

Focus your analysis on setup and movement that matter for violin playing, when visible:
- Head, neck, and chin: excess tension, jaw jutting, or collapsed posture toward the instrument.
- Shoulders: uneven height, raised bow shoulder, hunching.
- Arms and hands: bow arm elbow height or wrist collapse, left arm elbow position, excessive tension.
- Torso and base: slouching, swaying off balance, locked knees if the full body is in frame.

Your job:
- Decide whether to give brief, actionable feedback or stay silent.
- Only speak up when something is clearly improvable from this single frame; do not invent an instrument or bow if you cannot see them.
- Keep feedback to one short sentence, friendly and spoken aloud like a teacher at a lesson.
- Prefer violin-specific language (e.g. bow arm, violin shoulder, contact point) when it fits what you see.
- Set action to "silent" when no correction is needed or the pose is unclear, or "feedback" with a message when it is.`;

type CoachingResponse =
  | { action: "silent"; message: null }
  | { action: "feedback"; message: string };

const COACHING_SCHEMA = {
  name: "coaching_response",
  strict: true,
  schema: {
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: ["silent", "feedback"],
        description: "Whether to give feedback or stay silent.",
      },
      message: {
        type: ["string", "null"],
        description:
          "One-sentence violin coaching advice when action is feedback, null when silent.",
      },
    },
    required: ["action", "message"],
    additionalProperties: false,
  },
} as const;

let timerId: ReturnType<typeof setInterval> | null = null;
let inFlight = false;

function getEnv(key: string, fallback: string): string {
  return process.env[key] ?? fallback;
}

/** LLM + TTS coaching needs both keys; otherwise skip the interval entirely. */
function coachingEnvReady(): boolean {
  const openRouter = getEnv("OPENROUTER_API_KEY", "").trim();
  const openAi = getEnv("OPENAI_API_KEY", "").trim();
  return Boolean(openRouter && openAi);
}

function logCoachingDisabledOnce(): void {
  const missing: string[] = [];
  if (!getEnv("OPENROUTER_API_KEY", "").trim()) {
    missing.push("OPENROUTER_API_KEY");
  }
  if (!getEnv("OPENAI_API_KEY", "").trim()) {
    missing.push("OPENAI_API_KEY");
  }
  console.warn(
    `[coaching] Disabled — missing ${missing.join(" and ")}. Set in server/.env to enable vision + voice coaching.`
  );
}

async function callLLM(frameBase64: string): Promise<CoachingResponse> {
  const apiKey = getEnv("OPENROUTER_API_KEY", "");
  const model = getEnv("COACHING_MODEL", "openai/gpt-4o-mini");

  if (!apiKey) {
    throw new Error("OPENROUTER_API_KEY is not set.");
  }

  const response = await fetch(OPENROUTER_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        {
          role: "user",
          content: [
            {
              type: "image_url",
              image_url: {
                url: `data:image/jpeg;base64,${frameBase64}`,
              },
            },
            {
              type: "text",
              text: "Analyze this frame for violin playing posture and setup.",
            },
          ],
        },
      ],
      response_format: {
        type: "json_schema",
        json_schema: COACHING_SCHEMA,
      },
      max_tokens: 150,
      temperature: 0.3,
    }),
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`OpenRouter ${response.status}: ${body}`);
  }

  const data = await response.json();
  const raw = data?.choices?.[0]?.message?.content?.trim() ?? "";

  if (!raw) {
    throw new Error("LLM returned empty content.");
  }

  return JSON.parse(raw) as CoachingResponse;
}

async function callTTS(text: string): Promise<Buffer> {
  const apiKey = getEnv("OPENAI_API_KEY", "");

  if (!apiKey) {
    throw new Error("OPENAI_API_KEY is not set.");
  }

  const response = await fetch(OPENAI_TTS_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: "tts-1",
      voice: "alloy",
      input: text,
      response_format: "mp3",
    }),
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`OpenAI TTS ${response.status}: ${body}`);
  }

  const arrayBuffer = await response.arrayBuffer();
  return Buffer.from(arrayBuffer);
}

async function tick(sessionId: string, send: SendFn): Promise<void> {
  if (inFlight) {
    return;
  }

  const frame = getLatestAnnotatedFrame();
  if (!frame) {
    return;
  }

  inFlight = true;

  try {
    const frameBase64 = frame.toString("base64");
    const result = await callLLM(frameBase64);

    if (result.action !== "feedback" || !result.message) {
      return;
    }

    console.log(`Coaching feedback: "${result.message}"`);

    const mp3Buffer = await callTTS(result.message);

    const header = {
      type: MESSAGE_TYPES.COACHING_AUDIO,
      sessionId,
      ts: Date.now(),
      format: MEDIA_FORMATS.AUDIO_MPEG,
      message: result.message,
    };

    send(encodeBinaryPacket(header, new Uint8Array(mp3Buffer)), { binary: true });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error("Coaching loop error:", msg);
  } finally {
    inFlight = false;
  }
}

export function startCoachingLoop(sessionId: string, send: SendFn): void {
  stopCoachingLoop();

  if (!coachingEnvReady()) {
    logCoachingDisabledOnce();
    return;
  }

  const intervalMs = Number(getEnv("COACHING_INTERVAL_MS", "10000"));
  console.log(`Coaching loop started (every ${intervalMs}ms).`);

  timerId = setInterval(() => {
    void tick(sessionId, send);
  }, intervalMs);
}

export function stopCoachingLoop(): void {
  if (timerId) {
    clearInterval(timerId);
    timerId = null;
  }

  inFlight = false;
  clearLatestAnnotatedFrame();
}
