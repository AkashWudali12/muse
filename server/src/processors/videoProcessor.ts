import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawn } from "node:child_process";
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

type UploadedVideoPoseResult = {
  vectors: Array<Array<number | null>>;
  currentPose: Array<number | null> | null;
};

const POSE_CONNECTIONS: [number, number][] = [
  [0, 1], [0, 2], [1, 3], [2, 4],
  [5, 6], [5, 7], [7, 9], [6, 8], [8, 10],
  [5, 11], [6, 12], [11, 12],
  [11, 13], [13, 15], [12, 14], [14, 16],
];

const MIN_CONFIDENCE = 0.3;

let latestAnnotatedFrame: Buffer | null = null;
let latestPoseAngles: Array<number | null> | null = null;

const ANGLE_REFERENCE_PAIRS: Array<[number, number]> = [
  [5, 6],
  [0, 1],
  [0, 2],
  [1, 3],
  [2, 4],
  [6, 5],
  [5, 6],
  [5, 7],
  [6, 8],
  [7, 9],
  [8, 10],
  [12, 11],
  [11, 12],
  [11, 13],
  [12, 14],
  [13, 15],
  [14, 16],
];

export function getLatestAnnotatedFrame(): Buffer | null {
  return latestAnnotatedFrame;
}

export function clearLatestAnnotatedFrame(): void {
  latestAnnotatedFrame = null;
}

export function getCurrentPoseAngles(): Array<number | null> | null {
  return latestPoseAngles;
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
    latestPoseAngles = buildAngleVector(keypoints);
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

function normalizeAngleDegrees(angle: number): number {
  const normalized = angle % 360;
  return normalized < 0 ? normalized + 360 : normalized;
}

function buildAngleVector(
  keypoints: poseDetection.Keypoint[]
): Array<number | null> {
  return keypoints.slice(0, ANGLE_REFERENCE_PAIRS.length).map((point, index) => {
    const [originIndex, targetIndex] = ANGLE_REFERENCE_PAIRS[index];
    const origin = keypoints[originIndex];
    const target = keypoints[targetIndex];

    if (
      !point || !origin || !target ||
      (point.score ?? 0) < MIN_CONFIDENCE ||
      (origin.score ?? 0) < MIN_CONFIDENCE ||
      (target.score ?? 0) < MIN_CONFIDENCE
    ) {
      return null;
    }

    const originAngle = Math.atan2(point.y - origin.y, point.x - origin.x);
    const targetAngle = Math.atan2(target.y - point.y, target.x - point.x);
    const degrees = (targetAngle - originAngle) * (180 / Math.PI);

    return Number(normalizeAngleDegrees(degrees).toFixed(4));
  });
}

async function runFfmpeg(args: string[]): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn("ffmpeg", args, {
      stdio: ["ignore", "ignore", "pipe"],
    });

    let stderr = "";

    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });

    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolve();
        return;
      }

      reject(new Error(stderr.trim() || `ffmpeg exited with code ${code}`));
    });
  });
}

export async function extractPoseVectorsFromVideo(
  videoBuffer: Buffer
): Promise<UploadedVideoPoseResult> {
  const workingDir = await mkdtemp(join(tmpdir(), "muse-video-upload-"));
  const inputPath = join(workingDir, "input.mp4");
  const framesDir = join(workingDir, "frames");
  let latestUploadPose: Array<number | null> | null = null;

  try {
    await writeFile(inputPath, videoBuffer);
    await mkdir(framesDir, { recursive: true });

    await runFfmpeg([
      "-hide_banner",
      "-loglevel",
      "error",
      "-i",
      inputPath,
      "-vf",
      "fps=12",
      join(framesDir, "frame-%05d.jpg"),
    ]);

    const frameFiles = (await readdir(framesDir))
      .filter((file) => file.endsWith(".jpg"))
      .sort((a, b) => a.localeCompare(b));

    if (!frameFiles.length) {
      throw new Error("No video frames were extracted from the uploaded file.");
    }

    const det = await getDetector();
    const vectors: Array<Array<number | null>> = [];

    for (const frameFile of frameFiles) {
      const frameBuffer = await readFile(join(framesDir, frameFile));
      const imageTensor = tf.node.decodeImage(frameBuffer, 3) as tf.Tensor3D;
      const poses = await det.estimatePoses(imageTensor);
      imageTensor.dispose();

      const vector = poses[0]?.keypoints?.length
        ? buildAngleVector(poses[0].keypoints)
        : Array.from({ length: 17 }, () => null);

      vectors.push(vector);

      if (vector.some((value) => value !== null)) {
        latestUploadPose = vector;
      }
    }

    latestPoseAngles = latestUploadPose;

    return {
      vectors,
      currentPose: latestUploadPose,
    };
  } finally {
    await rm(workingDir, { recursive: true, force: true });
  }
}

export async function extractPoseVectorsFromVideoFile(
  videoPath: string
): Promise<UploadedVideoPoseResult> {
  const videoBuffer = await readFile(videoPath);
  return extractPoseVectorsFromVideo(videoBuffer);
}
