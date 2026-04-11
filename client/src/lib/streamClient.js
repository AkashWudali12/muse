import {
  DEFAULT_SESSION_CONFIG,
  createClientHello,
  encodeBinaryPacket,
  parseBinaryPacket,
  createSessionStart,
  createSessionStop,
  parseMessage,
  stringifyMessage,
} from '../../../shared/protocol.js'

const DEFAULT_SERVER_URL = 'ws://localhost:8080'

export function createStreamClient({
  url = DEFAULT_SERVER_URL,
  onOpen,
  onClose,
  onMessage,
  onBinaryMessage,
  onError,
} = {}) {
  let socket = null
  let wasManualDisconnect = false

  function connect() {
    if (socket && socket.readyState <= WebSocket.OPEN) {
      return socket
    }

    wasManualDisconnect = false
    socket = new WebSocket(url)
    socket.binaryType = 'arraybuffer'

    socket.addEventListener('open', () => {
      onOpen?.()
      socket?.send(stringifyMessage(createClientHello()))
    })

    socket.addEventListener('message', (event) => {
      try {
        if (typeof event.data === 'string') {
          const message = parseMessage(event.data)
          onMessage?.(message)
          return
        }

        const packet = parseBinaryPacket(event.data)
        onBinaryMessage?.(packet)
      } catch (error) {
        onError?.(error)
      }
    })

    socket.addEventListener('error', (event) => {
      onError?.(event)
    })

    socket.addEventListener('close', (event) => {
      onClose?.({
        code: event.code,
        reason: event.reason,
        wasClean: event.wasClean,
        wasManualDisconnect,
      })
      socket = null
      wasManualDisconnect = false
    })

    return socket
  }

  function disconnect() {
    wasManualDisconnect = true
    socket?.close(1000, 'Client requested disconnect')
  }

  function startSession(config = DEFAULT_SESSION_CONFIG) {
    if (socket?.readyState !== WebSocket.OPEN) {
      throw new Error('WebSocket is not connected.')
    }

    const message = createSessionStart(config)
    socket.send(stringifyMessage(message))
    return message
  }

  function stopSession(sessionId) {
    if (socket?.readyState !== WebSocket.OPEN || !sessionId) {
      return null
    }

    const message = createSessionStop(sessionId)
    socket.send(stringifyMessage(message))
    return message
  }

  function sendMediaPacket(header, payload) {
    if (socket?.readyState !== WebSocket.OPEN) {
      throw new Error('WebSocket is not connected.')
    }

    socket.send(encodeBinaryPacket(header, payload))
    return header
  }

  function getReadyState() {
    return socket?.readyState ?? WebSocket.CLOSED
  }

  return {
    connect,
    disconnect,
    startSession,
    stopSession,
    sendMediaPacket,
    getReadyState,
  }
}

export { DEFAULT_SERVER_URL }
