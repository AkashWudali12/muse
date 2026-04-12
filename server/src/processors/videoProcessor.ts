import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as tf from "@tensorflow/tfjs-node";
import * as poseDetection from "@tensorflow-models/pose-detection";
import sharp from "sharp";

const MODEL_DIR = join(dirname(fileURLToPath(import.meta.url)), "../../models/movenet-lightning");
const MOVENET_MODEL_JSON = join(MODEL_DIR, "model.json");

type PacketHeader = {
  type: string;
  sessionId: string;
  seq: number;
  ts: number;
  format: string;
  width: number;
  height: number;
};

type SessionConfig = {
  output?: {
    video?: boolean;
  };
};

type VideoProcessorResult = {
  header: PacketHeader;
  payload: Uint8Array;
} | null;

const POSE_CONNECTIONS: [number, number][] = [
  [0, 1], [0, 2], [1, 3], [2, 4],
  [5, 6], [5, 7], [7, 9], [6, 8], [8, 10],
  [5, 11], [6, 12], [11, 12],
  [11, 13], [13, 15], [12, 14], [14, 16],
];

const MIN_CONFIDENCE = 0.3;

let latestAnnotatedFrame: Buffer | null = null;

export function getLatestAnnotatedFrame(): Buffer | null {
  return latestAnnotatedFrame;
}

export function clearLatestAnnotatedFrame(): void {
  latestAnnotatedFrame = null;
}

let detector: poseDetection.PoseDetector | null = null;
let detectorReady = false;

async function getDetector(): Promise<poseDetection.PoseDetector> {
  if (detector && detectorReady) {
    return detector;
  }

  if (!existsSync(MOVENET_MODEL_JSON)) {
    throw new Error(
      `MoveNet model missing at ${MOVENET_MODEL_JSON}. Run: npm run download-movenet (from server/)`
    );
  }

  const modelUrl = pathToFileURL(MOVENET_MODEL_JSON).href;

  detector = await poseDetection.createDetector(
    poseDetection.SupportedModels.MoveNet,
    {
      modelType: poseDetection.movenet.modelType.SINGLEPOSE_LIGHTNING,
      modelUrl,
    }
  );
  detectorReady = true;
  console.log("MoveNet pose detector loaded.");
  return detector;
}

function buildSkeletonSvg(
  keypoints: poseDetection.Keypoint[],
  width: number,
  height: number
): string {
  const lines: string[] = [];

  for (const [from, to] of POSE_CONNECTIONS) {
    const a = keypoints[from];
    const b = keypoints[to];

    if (
      !a || !b ||
      (a.score ?? 0) < MIN_CONFIDENCE ||
      (b.score ?? 0) < MIN_CONFIDENCE
    ) {
      continue;
    }

    lines.push(
      `<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="#7696eb" stroke-width="3" stroke-linecap="round"/>`
    );
  }

  for (const kp of keypoints) {
    if ((kp.score ?? 0) < MIN_CONFIDENCE) {
      continue;
    }

    lines.push(
      `<circle cx="${kp.x}" cy="${kp.y}" r="5" fill="#22dee5"/>`
    );
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${lines.join("")}</svg>`;
}

export async function processVideoFrame(
  header: PacketHeader,
  payload: Uint8Array,
  sessionConfig: SessionConfig
): Promise<VideoProcessorResult> {
  if (!sessionConfig.output?.video) {
    return null;
  }

  try {
    const det = await getDetector();
    const imageTensor = tf.node.decodeImage(payload, 3) as tf.Tensor3D;

    const poses = await det.estimatePoses(imageTensor);
    imageTensor.dispose();

    if (!poses.length || !poses[0].keypoints.length) {
      return { header, payload };
    }

    const keypoints = poses[0].keypoints;
    const svgOverlay = buildSkeletonSvg(keypoints, header.width, header.height);

    const composited = await sharp(Buffer.from(payload))
      .resize(header.width, header.height, { fit: "fill" })
      .composite([
        {
          input: Buffer.from(svgOverlay),
          top: 0,
          left: 0,
        },
      ])
      .jpeg({ quality: 80 })
      .toBuffer();

    latestAnnotatedFrame = composited;

    return {
      header,
      payload: new Uint8Array(composited),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("Pose detection error:", message);
    return { header, payload };
  }
}
