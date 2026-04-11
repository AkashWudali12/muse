import sharp from "sharp";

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

export async function processVideoFrame(
  header: PacketHeader,
  payload: Uint8Array,
  sessionConfig: SessionConfig
): Promise<VideoProcessorResult> {
  if (!sessionConfig.output?.video) {
    return null;
  }

  const transformedPayload = await sharp(payload)
    .greyscale()
    .jpeg({ quality: 80 })
    .toBuffer();

  return {
    header,
    payload: new Uint8Array(transformedPayload),
  };
}
