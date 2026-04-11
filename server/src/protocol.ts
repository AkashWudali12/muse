import type { RawData } from "ws";
import {
  DEFAULT_SESSION_CONFIG,
  MEDIA_FORMATS,
  MESSAGE_TYPES,
  createServerError,
  createServerReady,
  createSessionAck,
  encodeBinaryPacket,
  parseBinaryPacket,
  parseMessage,
  stringifyMessage,
} from "../../shared/protocol.js";

export { DEFAULT_SESSION_CONFIG, MEDIA_FORMATS, MESSAGE_TYPES, encodeBinaryPacket, stringifyMessage };

export function readClientMessage(rawValue: RawData) {
  return parseMessage(rawValue);
}

export function readBinaryClientMessage(rawValue: RawData) {
  return parseBinaryPacket(rawValue);
}

export function buildServerReady(sessionActive = false) {
  return stringifyMessage(createServerReady(sessionActive));
}

export function buildSessionAck(sessionId: string, config = DEFAULT_SESSION_CONFIG, sessionActive = true) {
  return stringifyMessage(createSessionAck(sessionId, config, sessionActive));
}

export function buildServerError(message: string) {
  return stringifyMessage(createServerError(message));
}
