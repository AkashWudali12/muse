export const MESSAGE_TYPES = {
  CLIENT_HELLO: 'client.hello',
  SERVER_READY: 'server.ready',
  SESSION_START: 'session.start',
  SESSION_ACK: 'session.ack',
  SESSION_STOP: 'session.stop',
  SERVER_ERROR: 'server.error',
  VIDEO_FRAME: 'video.frame',
  AUDIO_CHUNK: 'audio.chunk',
  COACHING_AUDIO: 'coaching.audio',
}

export const MEDIA_FORMATS = {
  VIDEO_FRAME: 'image/jpeg',
  AUDIO_PCM16: 'pcm16le',
  AUDIO_MPEG: 'audio/mpeg',
}

export const DEFAULT_SESSION_CONFIG = {
  video: {
    enabled: true,
    format: MEDIA_FORMATS.VIDEO_FRAME,
    width: 640,
    height: 360,
    fps: 12,
  },
  audio: {
    enabled: true,
    format: MEDIA_FORMATS.AUDIO_PCM16,
    sampleRate: 48000,
    channels: 1,
    framesPerChunk: 2048,
  },
  output: {
    video: true,
    audio: true,
  },
}

export function createClientHello() {
  return {
    type: MESSAGE_TYPES.CLIENT_HELLO,
    protocolVersion: 1,
    capabilities: {
      plannedOutboundVideoType: 'video.frame',
      plannedOutboundAudioType: 'audio.chunk',
      plannedInboundVideoType: 'video.frame',
      plannedInboundAudioType: 'audio.chunk',
    },
  }
}

export function createServerReady(sessionActive = false) {
  return {
    type: MESSAGE_TYPES.SERVER_READY,
    protocolVersion: 1,
    sessionActive,
    supportedMessageTypes: Object.values(MESSAGE_TYPES),
    supportedFormats: Object.values(MEDIA_FORMATS),
  }
}

export function createSessionStart(config = DEFAULT_SESSION_CONFIG) {
  return {
    type: MESSAGE_TYPES.SESSION_START,
    sessionId: `session-${Date.now()}`,
    config,
  }
}

export function createSessionAck(sessionId, config, sessionActive = true) {
  return {
    type: MESSAGE_TYPES.SESSION_ACK,
    sessionId,
    sessionActive,
    config,
  }
}

export function createSessionStop(sessionId) {
  return {
    type: MESSAGE_TYPES.SESSION_STOP,
    sessionId,
  }
}

export function createServerError(message) {
  return {
    type: MESSAGE_TYPES.SERVER_ERROR,
    message,
  }
}

export function stringifyMessage(message) {
  return JSON.stringify(message)
}

function normalizeBinaryView(rawValue) {
  if (rawValue instanceof Uint8Array) {
    return rawValue
  }

  if (rawValue instanceof ArrayBuffer) {
    return new Uint8Array(rawValue)
  }

  if (ArrayBuffer.isView(rawValue)) {
    return new Uint8Array(rawValue.buffer, rawValue.byteOffset, rawValue.byteLength)
  }

  throw new Error('Unsupported binary payload.')
}

export function encodeBinaryPacket(header, payload) {
  const encoder = new TextEncoder()
  const headerBytes = encoder.encode(JSON.stringify(header))
  const payloadBytes = normalizeBinaryView(payload)
  const packet = new Uint8Array(4 + headerBytes.length + payloadBytes.length)
  const view = new DataView(packet.buffer)

  view.setUint32(0, headerBytes.length, true)
  packet.set(headerBytes, 4)
  packet.set(payloadBytes, 4 + headerBytes.length)

  return packet
}

export function parseBinaryPacket(rawValue) {
  const packet = normalizeBinaryView(rawValue)

  if (packet.byteLength < 4) {
    throw new Error('Binary packet is too short.')
  }

  const view = new DataView(packet.buffer, packet.byteOffset, packet.byteLength)
  const headerLength = view.getUint32(0, true)
  const headerStart = 4
  const headerEnd = headerStart + headerLength

  if (packet.byteLength < headerEnd) {
    throw new Error('Binary packet header is incomplete.')
  }

  const decoder = new TextDecoder()
  const header = JSON.parse(decoder.decode(packet.subarray(headerStart, headerEnd)))
  const payload = packet.slice(headerEnd)

  return { header, payload }
}

export function parseMessage(rawValue) {
  if (typeof rawValue === 'string') {
    return JSON.parse(rawValue)
  }

  if (rawValue instanceof ArrayBuffer) {
    return JSON.parse(new TextDecoder().decode(rawValue))
  }

  if (ArrayBuffer.isView(rawValue)) {
    return JSON.parse(new TextDecoder().decode(rawValue))
  }

  return JSON.parse(String(rawValue))
}
