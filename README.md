# Muse

Hackathon prototype for **practice-style violin coaching**: upload a performance clip to extract pose data, then run a **live session** where your webcam stream is analyzed on the server. MoveNet draws a skeleton on returned video frames, and on a timer an **LLM (vision)** plus **text-to-speech** can give short spoken tips—similar in spirit to “Duolingo for music,” but focused on posture and movement.

## What it does today

| Flow | Behavior |
|------|----------|
| **Video upload** | `POST /api/upload-video` accepts a raw video body. The server uses **ffmpeg** to sample frames (~12 fps), runs **TensorFlow.js MoveNet** (SinglePose Lightning) on each frame, and returns JSON with per-frame **pose angle vectors** and a **current pose** snapshot. |
| **WebSocket session** | The React client connects to the server, starts a session, then streams **JPEG video** (and PCM audio chunks; audio is accepted but **not processed** yet). |
| **Live video** | Each incoming frame is pose-estimated; the server can composite a **skeleton overlay** and send processed frames back to the client for preview. |
| **Coaching loop** | On an interval (default **10s**, configurable), the server sends the latest annotated frame to **OpenRouter** (vision chat), parses structured JSON (`silent` vs `feedback`), and for feedback calls **OpenAI TTS** and streams **MP3** coaching audio back to the client for playback. |

**Not implemented yet:** server-side audio analysis (`audioProcessor` is a stub), automated tests, and environment-based WebSocket URL for production builds (the client defaults to `ws://localhost:8080`).

## Repository layout

| Path | Role |
|------|------|
| `client/` | React 19 + Vite UI: upload, connect, session controls, webcam/mic capture, WebSocket client, coaching audio queue. |
| `server/` | Node HTTP + `ws` server, MoveNet + Sharp, coaching + TTS, `.env` configuration. |
| `shared/protocol.js` | Shared message types, media defaults, and binary packet helpers used by the client; TypeScript on the server compiles with this file in scope. |

## Prerequisites

- **Node.js** (recent LTS recommended; server targets ES2022).
- **ffmpeg** on your `PATH` (required for uploaded video frame extraction).
- API keys (for full coaching + voice):
  - [OpenRouter](https://openrouter.ai/) — vision LLM calls.
  - [OpenAI](https://platform.openai.com/) — speech API for coaching audio.

## Setup

Install dependencies in **both** apps (the repo root only forwards npm scripts):

```bash
cd server && npm install
cd ../client && npm install
```

### MoveNet weights

The server expects MoveNet assets under `server/models/movenet-lightning/`. If that folder is missing or incomplete, download them:

```bash
cd server && npm run download-movenet
```

### Environment variables

Copy the example file and fill in secrets:

```bash
cp server/.env.example server/.env
```

| Variable | Purpose |
|----------|---------|
| `OPENROUTER_API_KEY` | Bearer token for OpenRouter chat completions (vision). |
| `OPENAI_API_KEY` | OpenAI API key for `audio/speech` (TTS). |
| `COACHING_INTERVAL_MS` | Milliseconds between coaching attempts (default `10000`). |
| `COACHING_MODEL` | OpenRouter model id (default `openai/gpt-4o-mini`). |
| `PORT` | HTTP + WebSocket listen port (default `8080`). |

## Local development

Run the **server** and **client** in two terminals from the repo root:

```bash
npm run dev:server
```

```bash
npm run dev:client
```

- Server: `http://localhost:8080` (HTTP + WebSocket on the same port).
- Client: Vite dev server (URL printed in the terminal; typically `http://localhost:5173`).

Workflow in the UI:

1. Choose a video file and upload it so pose vectors are extracted (uses the server’s HTTP API).
2. Connect to the WebSocket server, then start a session (camera/microphone permissions required).
3. Watch the returned annotated frames and listen for occasional coaching audio when the model chooses to speak.

If coaching fails, check server logs and that `OPENROUTER_API_KEY` / `OPENAI_API_KEY` are set in `server/.env`.

## Building for production

```bash
npm run build:client   # static assets in client/dist
npm run build:server   # compiled JS in server/dist
```

Run the server:

```bash
cd server && node dist/index.js
```

Serve `client/dist` with any static host (nginx, S3 + CloudFront, etc.). **Important:** the client’s default WebSocket URL is `ws://localhost:8080` in `client/src/lib/streamClient.js`. For a real deployment you must point it at your public `wss://` endpoint (e.g. same host behind TLS, or edit and rebuild). Ensure CORS and routing allow `POST /api/upload-video` and WebSocket upgrades to the same backend (or split carefully with consistent URLs).

**Server hosting notes:** the process needs **ffmpeg**, the **MoveNet** files under `server/models/`, and outbound HTTPS to OpenRouter and OpenAI. Set `PORT` to the value your platform expects.

## Testing

There is **no** Jest/Vitest/Playwright suite in this repo yet.

What you can run today:

```bash
cd client && npm run lint
```

**Manual checks:**

- With `dev:server` running, open the client, upload a short video, confirm JSON pose data appears without errors.
- Start a session and confirm WebSocket stays connected, preview updates, and (with API keys) coaching audio occasionally plays.
- Stop the server and confirm the client shows an unreachable / connection error hint.

## Scripts (repo root)

| Script | Command |
|--------|---------|
| `dev:client` | Vite dev server in `client/`. |
| `dev:server` | `tsx watch` on `server/src/index.ts`. |
| `build:client` | Production build of the React app. |
| `build:server` | `tsc` compile for the Node server. |

## License / status

Hackathon experiment; APIs and dependencies are subject to their own terms. Verify keys, quotas, and data handling before any serious use.
