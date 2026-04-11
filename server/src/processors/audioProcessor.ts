type PacketHeader = {
  type: string;
  sessionId: string;
  seq: number;
  ts: number;
  format: string;
  sampleRate: number;
  channels: number;
  framesPerChunk: number;
};

type SessionConfig = {
  output?: {
    audio?: boolean;
  };
};

type AudioProcessorResult = {
  header: PacketHeader;
  payload: Uint8Array;
} | null;

export async function processAudioChunk(
  _header: PacketHeader,
  _payload: Uint8Array,
  _sessionConfig: SessionConfig
): Promise<AudioProcessorResult> {
  return null;
}
