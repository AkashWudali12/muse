import "./tfjsNodeUtilPolyfill.js";
import "./env.js";
import { createServer } from "node:http";
import { WebSocketServer } from "ws";
import {
  DEFAULT_SESSION_CONFIG,
  MESSAGE_TYPES,
  buildServerError,
  buildServerReady,
  buildSessionAck,
  encodeBinaryPacket,
  readBinaryClientMessage,
  readClientMessage,
} from "./protocol.js";
import { startCoachingLoop, stopCoachingLoop } from "./processors/coachingProcessor.js";
import { processAudioChunk } from "./processors/audioProcessor.js";
import {
  extractPoseVectorsFromVideo,
  processVideoFrame,
} from "./processors/videoProcessor.js";

const port = Number(process.env.PORT ?? 8080);
const httpServer = createServer(async (req, res) => {
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
    });
    res.end();
    return;
  }

  if (req.method === "POST" && req.url === "/api/upload-video") {
    try {
      const chunks: Buffer[] = [];

      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }

      const videoBuffer = Buffer.concat(chunks);

      if (!videoBuffer.byteLength) {
        res.writeHead(400, {
          "Access-Control-Allow-Origin": "*",
          "Content-Type": "application/json",
        });
        res.end(JSON.stringify({ error: "Upload body is empty." }));
        return;
      }

      const result = await extractPoseVectorsFromVideo(videoBuffer);

      res.writeHead(200, {
        "Access-Control-Allow-Origin": "*",
        "Content-Type": "application/json",
      });
      res.end(JSON.stringify(result));
      return;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unable to process uploaded video.";

      res.writeHead(500, {
        "Access-Control-Allow-Origin": "*",
        "Content-Type": "application/json",
      });
      res.end(JSON.stringify({ error: message }));
      return;
    }
  }

  res.writeHead(404, {
    "Access-Control-Allow-Origin": "*",
    "Content-Type": "application/json",
  });
  res.end(JSON.stringify({ error: "Not found." }));
});

const wss = new WebSocketServer({ server: httpServer });

wss.on("connection", (socket) => {
  console.log("Client connected");
  let activeSessionId: string | null = null;
  let activeSessionConfig = DEFAULT_SESSION_CONFIG;
  let videoFramesReceived = 0;
  let audioChunksReceived = 0;

  socket.send(buildServerReady(false));

  socket.on("message", async (rawValue, isBinary) => {
    try {
      if (isBinary) {
        const { header, payload } = readBinaryClientMessage(rawValue);

        if (!activeSessionId || header.sessionId !== activeSessionId) {
          socket.send(buildServerError("Received media without an active session."));
          return;
        }

        switch (header.type) {
          case MESSAGE_TYPES.VIDEO_FRAME: {
            videoFramesReceived += 1;

            if (videoFramesReceived === 1) {
              console.log(
                `Receiving video frames (${header.format}, ${header.width}x${header.height}, ${payload.byteLength} bytes)`
              );
            }

            const processedFrame = await processVideoFrame(
              header,
              payload,
              activeSessionConfig
            );

            if (processedFrame) {
              socket.send(
                encodeBinaryPacket(processedFrame.header, processedFrame.payload),
                { binary: true }
              );
            }

            break;
          }

          case MESSAGE_TYPES.AUDIO_CHUNK: {
            audioChunksReceived += 1;

            if (audioChunksReceived === 1) {
              console.log(
                `Receiving audio chunks (${header.format}, ${header.sampleRate} Hz, ${payload.byteLength} bytes)`
              );
            }

            const processedAudio = await processAudioChunk(
              header,
              payload,
              activeSessionConfig
            );

            if (processedAudio) {
              socket.send(
                encodeBinaryPacket(processedAudio.header, processedAudio.payload),
                { binary: true }
              );
            }
            break;
          }

          default: {
            socket.send(buildServerError(`Unsupported binary packet type: ${header.type}`));
          }
        }

        return;
      }

      const message = readClientMessage(rawValue);

      switch (message.type) {
        case MESSAGE_TYPES.CLIENT_HELLO: {
          socket.send(buildServerReady(Boolean(activeSessionId)));
          break;
        }

        case MESSAGE_TYPES.SESSION_START: {
          const sessionId =
            typeof message.sessionId === "string" ? message.sessionId : `session-${Date.now()}`;
          activeSessionId = sessionId;
          activeSessionConfig = message.config ?? DEFAULT_SESSION_CONFIG;
          videoFramesReceived = 0;
          audioChunksReceived = 0;

          socket.send(
            buildSessionAck(sessionId, activeSessionConfig, true)
          );

          startCoachingLoop(sessionId, (data, options) => {
            socket.send(data, options);
          });
          break;
        }

        case MESSAGE_TYPES.SESSION_STOP: {
          if (!activeSessionId) {
            socket.send(buildServerError("No active session to stop."));
            return;
          }

          stopCoachingLoop();
          socket.send(buildSessionAck(activeSessionId, DEFAULT_SESSION_CONFIG, false));
          activeSessionId = null;
          activeSessionConfig = DEFAULT_SESSION_CONFIG;
          videoFramesReceived = 0;
          audioChunksReceived = 0;
          break;
        }

        default: {
          socket.send(buildServerError(`Unsupported message type: ${message.type}`));
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "Invalid client message.";
      socket.send(buildServerError(message));
    }
  });

  socket.on("close", () => {
    stopCoachingLoop();
    activeSessionId = null;
    activeSessionConfig = DEFAULT_SESSION_CONFIG;
    videoFramesReceived = 0;
    audioChunksReceived = 0;
    console.log("Client disconnected");
  });
});

httpServer.listen(port, () => {
  console.log(`HTTP and WebSocket server listening on http://localhost:${port}`);
});
