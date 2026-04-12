import { useEffect, useRef, useState } from 'react'
import './App.css'
import {
  DEFAULT_SESSION_CONFIG,
  MEDIA_FORMATS,
  MESSAGE_TYPES,
} from '../../shared/protocol.js'
import { createCoachingAudioQueue } from './lib/coachingAudioQueue.js'
import { createMediaCaptureSession } from './lib/mediaCapture.js'
import { createStreamClient, DEFAULT_SERVER_URL } from './lib/streamClient.js'

const DEFAULT_UPLOAD_URL = `${DEFAULT_SERVER_URL.replace(/^ws/, 'http')}/api/upload-video`

function App() {
  const clientRef = useRef(null)
  const mediaCaptureRef = useRef(null)
  const previewVideoRef = useRef(null)
  const outputFrameUrlRef = useRef(null)
  const uploadInputRef = useRef(null)
  const pendingSessionStartRef = useRef(false)
  const uploadStateRef = useRef('idle')
  const restartRequestedRef = useRef(false)

  const [connectionState, setConnectionState] = useState('disconnected')
  const [sessionState, setSessionState] = useState('idle')
  const [activeSessionId, setActiveSessionId] = useState(null)
  const [, setCaptureState] = useState('idle')
  const [outputFrameUrl, setOutputFrameUrl] = useState(null)
  const [coachingCaption, setCoachingCaption] = useState(null)
  const [, setEventLog] = useState([])
  const [connectionHint, setConnectionHint] = useState(
    'Upload a performance video to extract pose vectors before starting a live session.'
  )
  const [selectedFile, setSelectedFile] = useState(null)
  const [uploadState, setUploadState] = useState('idle')
  const [uploadError, setUploadError] = useState(null)
  const [poseVectors, setPoseVectors] = useState([])
  const [currentPose, setCurrentPose] = useState(null)

  useEffect(() => {
    uploadStateRef.current = uploadState
  }, [uploadState])

  function resetOutputPreview() {
    if (outputFrameUrlRef.current) {
      URL.revokeObjectURL(outputFrameUrlRef.current)
      outputFrameUrlRef.current = null
    }

    setOutputFrameUrl(null)
  }

  function addEventLogEntry(title, detail) {
    setEventLog((currentLog) => {
      const nextEntry = {
        id: `${Date.now()}-${currentLog.length}`,
        title,
        detail,
      }

      return [nextEntry, ...currentLog].slice(0, 8)
    })
  }

  useEffect(() => {
    const coachingAudio = createCoachingAudioQueue({
      onCaption: (text) => {
        setCoachingCaption(text || null)
      },
    })
    const mediaCapture = createMediaCaptureSession({
      getVideoElement: () => previewVideoRef.current,
      onVideoPacket: (header, payload) => {
        clientRef.current?.sendMediaPacket(header, payload)
      },
      onAudioPacket: (header, payload) => {
        clientRef.current?.sendMediaPacket(header, payload)
      },
      onStats: () => {},
      onError: (error) => {
        const detail = error instanceof Error ? error.message : 'Unable to capture media.'
        setCaptureState('error')
        setConnectionHint(detail)
        addEventLogEntry('Capture error', detail)
      },
    })

    const streamClient = createStreamClient({
      onOpen: () => {
        setConnectionState('connecting')
        setConnectionHint('Socket open. Waiting for server handshake before starting the session.')
        addEventLogEntry('Socket open', 'Connected to the WebSocket server.')
      },
      onClose: ({ code, reason, wasManualDisconnect }) => {
        const likelyServerMissing = !wasManualDisconnect && code === 1006

        pendingSessionStartRef.current = false
        setConnectionState(likelyServerMissing ? 'failed' : 'disconnected')
        setSessionState('idle')
        setActiveSessionId(null)
        setCaptureState('idle')
        resetOutputPreview()
        coachingAudio.clear()
        void mediaCapture.stop()

        if (wasManualDisconnect) {
          if (restartRequestedRef.current) {
            restartRequestedRef.current = false
            setConnectionHint('Session reset. Upload a new performance video to continue.')
            addEventLogEntry('Session reset', 'Connection closed and uploaded pose vectors were cleared.')
            return
          }

          setConnectionHint(
            uploadStateRef.current === 'complete'
              ? 'Disconnected. Your uploaded pose vectors are still available.'
              : 'Disconnected from the WebSocket server.'
          )
          addEventLogEntry('Socket closed', 'Connection closed by the client.')
          return
        }

        if (likelyServerMissing) {
          setConnectionHint('Server unreachable at ws://localhost:8080. Start it with npm run dev:server.')
          addEventLogEntry(
            'Connection failed',
            'The browser could not reach the WebSocket server at ws://localhost:8080.'
          )
          return
        }

        setConnectionHint(
          reason
            ? `Socket closed: ${reason}`
            : `Socket closed by the server with code ${code}.`
        )
        addEventLogEntry('Socket closed', `Connection closed with code ${code}.`)
      },
      onMessage: (message) => {
        if (message.type === MESSAGE_TYPES.SERVER_READY) {
          addEventLogEntry(
            'Server ready',
            `Protocol v${message.protocolVersion} with formats ${message.supportedFormats.join(', ')}.`
          )

          if (pendingSessionStartRef.current) {
            const startMessage = clientRef.current?.startSession(DEFAULT_SESSION_CONFIG)
            pendingSessionStartRef.current = false
            setSessionState('starting')
            setCaptureState('requesting')
            setConnectionState('connected')
            setConnectionHint('Upload complete. Starting a live session.')
            addEventLogEntry('Session request', `Requested ${startMessage?.sessionId}.`)
            return
          }

          setConnectionState('connected')
          setConnectionHint('Server handshake complete. Ready to start a session.')
          return
        }

        if (message.type === MESSAGE_TYPES.SESSION_ACK) {
          setSessionState(message.sessionActive ? 'active' : 'idle')
          setActiveSessionId(message.sessionActive ? message.sessionId : null)
          setConnectionHint(
            message.sessionActive
              ? `Session ${message.sessionId} is active.`
              : 'Session stopped. Upload results remain available.'
          )
          addEventLogEntry(
            message.sessionActive ? 'Session started' : 'Session stopped',
            `${message.sessionId} acknowledged by the server.`
          )

          if (message.sessionActive) {
            setCaptureState('starting')
            resetOutputPreview()
            coachingAudio.clear()

            void mediaCapture
              .start(message.sessionId, message.config ?? DEFAULT_SESSION_CONFIG)
              .then(() => {
                setCaptureState('capturing')
                addEventLogEntry(
                  'Capture started',
                  'Webcam and microphone are streaming video.frame and audio.chunk packets.'
                )
              })
              .catch((error) => {
                const detail =
                  error instanceof Error ? error.message : 'Unable to start webcam and microphone capture.'
                setCaptureState('error')
                setConnectionHint(detail)
                addEventLogEntry('Capture error', detail)
              })
          } else {
            setCaptureState('idle')
            resetOutputPreview()
            coachingAudio.clear()
            void mediaCapture.stop()
          }

          return
        }

        if (message.type === MESSAGE_TYPES.SERVER_ERROR) {
          setConnectionHint(`Server error: ${message.message}`)
          addEventLogEntry('Server error', message.message)
          return
        }

        addEventLogEntry('Message', JSON.stringify(message))
      },
      onBinaryMessage: ({ header, payload }) => {
        if (header.type === MESSAGE_TYPES.VIDEO_FRAME) {
          const frameUrl = URL.createObjectURL(new Blob([payload], { type: header.format }))

          if (outputFrameUrlRef.current) {
            URL.revokeObjectURL(outputFrameUrlRef.current)
          }

          outputFrameUrlRef.current = frameUrl
          setOutputFrameUrl(frameUrl)
          return
        }

        if (header.type === MESSAGE_TYPES.AUDIO_CHUNK) {
          addEventLogEntry('Audio output stub', 'Received audio output packet, but playback is still disabled.')
          return
        }

        if (header.type === MESSAGE_TYPES.COACHING_AUDIO) {
          if (header.format !== MEDIA_FORMATS.AUDIO_MPEG) {
            addEventLogEntry('Coaching audio', `Unexpected format: ${header.format}`)
            return
          }

          coachingAudio.enqueue(payload, header.message)
          return
        }

        addEventLogEntry('Binary message', JSON.stringify(header))
      },
      onError: () => {
        setConnectionHint('WebSocket error while connecting. Check that the server is running on port 8080.')
        addEventLogEntry(
          'Socket error',
          'The browser reported a WebSocket error. Check that the server is running.'
        )
      },
    })

    clientRef.current = streamClient
    mediaCaptureRef.current = mediaCapture

    return () => {
      void mediaCapture.stop()
      streamClient.disconnect()
      resetOutputPreview()
      coachingAudio.clear()
      mediaCaptureRef.current = null
      clientRef.current = null
    }
  }, [])

  useEffect(() => {
    if (!coachingCaption) {
      return undefined
    }

    const id = window.setTimeout(() => {
      setCoachingCaption(null)
    }, 18000)

    return () => window.clearTimeout(id)
  }, [coachingCaption])

  async function handleUploadVideo() {
    if (!selectedFile) {
      setUploadError('Choose a video file before uploading.')
      return
    }

    setUploadState('uploading')
    setUploadError(null)
    setPoseVectors([])
    setCurrentPose(null)
    setConnectionHint(`Uploading ${selectedFile.name} for pose extraction.`)

    try {
      const response = await fetch(DEFAULT_UPLOAD_URL, {
        method: 'POST',
        headers: {
          'Content-Type': selectedFile.type || 'application/octet-stream',
        },
        body: selectedFile,
      })

      const payload = await response.json()

      if (!response.ok) {
        throw new Error(payload.error || 'Upload failed.')
      }

      setPoseVectors(Array.isArray(payload.vectors) ? payload.vectors : [])
      setCurrentPose(Array.isArray(payload.currentPose) ? payload.currentPose : null)
      setUploadState('complete')
      setConnectionHint('Upload complete. You can start a live session now.')
      addEventLogEntry(
        'Upload complete',
        `Extracted ${Array.isArray(payload.vectors) ? payload.vectors.length : 0} pose vectors from ${selectedFile.name}.`
      )
    } catch (error) {
      const detail = error instanceof Error ? error.message : 'Unable to upload the video.'
      setUploadState('error')
      setUploadError(detail)
      setConnectionHint(detail)
      addEventLogEntry('Upload error', detail)
    }
  }

  function handleStartSession() {
    if (uploadState !== 'complete') {
      setUploadError('Upload and process a video before starting a session.')
      return
    }

    if (sessionState === 'active' || sessionState === 'starting') {
      return
    }

    if (clientRef.current?.getReadyState() === WebSocket.OPEN) {
      try {
        const message = clientRef.current.startSession(DEFAULT_SESSION_CONFIG)
        setSessionState('starting')
        setCaptureState('requesting')
        setConnectionHint('Upload complete. Starting a live session.')
        addEventLogEntry('Session request', `Requested ${message.sessionId}.`)
      } catch (error) {
        const detail = error instanceof Error ? error.message : 'Unable to start session.'
        addEventLogEntry('Client error', detail)
      }
      return
    }

    pendingSessionStartRef.current = true
    setConnectionState('connecting')
    setConnectionHint('Opening the WebSocket connection for a new session.')
    clientRef.current?.connect()
  }

  function handleStopSession() {
    const message = clientRef.current?.stopSession(activeSessionId)

    if (message) {
      setCaptureState('stopping')
      addEventLogEntry('Stop request', `Requested stop for ${message.sessionId}.`)
    }
  }

  function handleRestartSession() {
    restartRequestedRef.current = true
    pendingSessionStartRef.current = false
    if (uploadInputRef.current) {
      uploadInputRef.current.value = ''
    }
    setSelectedFile(null)
    setUploadState('idle')
    setUploadError(null)
    setPoseVectors([])
    setCurrentPose(null)
    setSessionState('idle')
    setActiveSessionId(null)
    setCaptureState('idle')
    resetOutputPreview()
    setCoachingCaption(null)
    setConnectionHint('Resetting the current session and clearing uploaded pose data.')
    clientRef.current?.disconnect()
  }

  const canStartSession = uploadState === 'complete' && !['active', 'starting'].includes(sessionState)
  const displayedVectors = poseVectors.slice(0, 12)

  return (
    <main className="app-shell">
      <section className="viewer-card">
        <div className="viewer-header">
          <div>
            <p className="eyebrow">Upload First</p>
            <h1>Pose Vector Pipeline</h1>
          </div>

          <div className="action-row">
            <button
              type="button"
              onClick={handleUploadVideo}
              disabled={!selectedFile || uploadState === 'uploading'}
            >
              {uploadState === 'uploading' ? 'Uploading…' : 'Upload Video'}
            </button>
            <button
              type="button"
              onClick={handleStartSession}
              disabled={!canStartSession}
            >
              Start Session
            </button>
            <button
              type="button"
              onClick={handleStopSession}
              disabled={sessionState !== 'active'}
            >
              Stop Session
            </button>
            <button
              type="button"
              onClick={handleRestartSession}
            >
              Restart Session
            </button>
          </div>
        </div>

        <p className={`connection-hint connection-hint--${uploadState === 'error' ? 'error' : connectionState}`}>
          {connectionHint}
        </p>

        <div className="upload-panel">
          <label className="upload-input">
            <span>Select performance video</span>
            <input
              ref={uploadInputRef}
              type="file"
              accept="video/*"
              onChange={(event) => {
                const file = event.target.files?.[0] ?? null
                setSelectedFile(file)
                setUploadError(null)
                setUploadState('idle')
              }}
            />
          </label>
          <div className="upload-meta">
            <strong>{selectedFile?.name ?? 'No file selected'}</strong>
            <span>
              {uploadState === 'complete'
                ? `${poseVectors.length} vectors extracted`
                : uploadState === 'uploading'
                  ? 'Processing frames at 12 fps'
                  : 'Upload a video to generate 17-angle vectors'}
            </span>
          </div>
        </div>

        {uploadError ? <p className="upload-error">{uploadError}</p> : null}

        <div className="results-grid">
          <section className="results-card">
            <p className="eyebrow">Current Pose</p>
            <pre className="config-block">
              {currentPose ? JSON.stringify(currentPose, null, 2) : 'No pose extracted yet.'}
            </pre>
          </section>

          <section className="results-card">
            <p className="eyebrow">Vector List</p>
            <pre className="config-block">
              {displayedVectors.length
                ? JSON.stringify(displayedVectors, null, 2)
                : 'Uploaded video vectors will appear here.'}
            </pre>
            {poseVectors.length > displayedVectors.length ? (
              <p className="results-footnote">
                Showing {displayedVectors.length} of {poseVectors.length} extracted vectors.
              </p>
            ) : null}
          </section>
        </div>

        <div className="preview-shell preview-shell--large">
          {outputFrameUrl ? (
            <img src={outputFrameUrl} alt="Processed output frame" className="preview-video" />
          ) : (
            <div className="preview-empty">Live session output will appear here after you start a session.</div>
          )}
          {coachingCaption ? (
            <div className="coaching-caption" role="status" aria-live="polite">
              {coachingCaption}
            </div>
          ) : null}
        </div>

        <video ref={previewVideoRef} className="hidden-capture-video" autoPlay muted playsInline />
      </section>
    </main>
  )
}

export default App
