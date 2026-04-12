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

const SONG_OPTIONS = [
  { id: 'ttls', label: 'Twinkle Twinkle Little Star' },
  { id: 'ode-to-joy', label: 'Ode to Joy' },
  { id: 'mary-had-a-little-lamb', label: 'Mary Had a Little Lamb' },
]

const DEFAULT_GROUND_TRUTH_URL = `${DEFAULT_SERVER_URL.replace(/^ws/, 'http')}/api/ground-truth`

function App() {
  const clientRef = useRef(null)
  const mediaCaptureRef = useRef(null)
  const previewVideoRef = useRef(null)
  const outputFrameUrlRef = useRef(null)
  const pendingSessionStartRef = useRef(false)
  const selectionStateRef = useRef('idle')
  const restartRequestedRef = useRef(false)

  const [connectionState, setConnectionState] = useState('disconnected')
  const [sessionState, setSessionState] = useState('idle')
  const [activeSessionId, setActiveSessionId] = useState(null)
  const [, setCaptureState] = useState('idle')
  const [outputFrameUrl, setOutputFrameUrl] = useState(null)
  const [coachingCaption, setCoachingCaption] = useState(null)
  const [, setEventLog] = useState([])
  const [connectionHint, setConnectionHint] = useState(
    'Select a song to load the ground-truth pose vectors before starting a live session.'
  )
  const [selectedSongId, setSelectedSongId] = useState('')
  const [selectionState, setSelectionState] = useState('idle')
  const [selectionError, setSelectionError] = useState(null)
  const [poseVectors, setPoseVectors] = useState([])
  const [currentPose, setCurrentPose] = useState(null)

  useEffect(() => {
    selectionStateRef.current = selectionState
  }, [selectionState])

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
            setConnectionHint('Session reset. Select a song to load ground-truth pose vectors again.')
            addEventLogEntry('Session reset', 'Connection closed and ground-truth vectors were cleared.')
            return
          }

          setConnectionHint(
            selectionStateRef.current === 'complete'
              ? 'Disconnected. The selected ground-truth vectors are still available.'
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
            setConnectionHint('Song loaded. Starting a live session.')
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
              : 'Session stopped. Ground-truth vectors remain available.'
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

  async function handleSongSelection(songId) {
    setSelectedSongId(songId)
    setSelectionError(null)
    setPoseVectors([])
    setCurrentPose(null)

    if (!songId) {
      setSelectionState('idle')
      setConnectionHint('Select a song to load the ground-truth pose vectors before starting a live session.')
      return
    }

    setSelectionState('loading')
    const selectedSong = SONG_OPTIONS.find((song) => song.id === songId)
    setConnectionHint(`Loading ground-truth vectors for ${selectedSong?.label ?? 'the selected song'}.`)

    try {
      const response = await fetch(`${DEFAULT_GROUND_TRUTH_URL}?song=${encodeURIComponent(songId)}`)
      const payload = await response.json()

      if (!response.ok) {
        throw new Error(payload.error || 'Unable to load ground truth.')
      }

      setPoseVectors(Array.isArray(payload.vectors) ? payload.vectors : [])
      setCurrentPose(Array.isArray(payload.currentPose) ? payload.currentPose : null)
      setSelectionState('complete')
      setConnectionHint(`${selectedSong?.label ?? 'Song'} loaded. You can start a live session now.`)
      addEventLogEntry(
        'Song loaded',
        `Loaded ${Array.isArray(payload.vectors) ? payload.vectors.length : 0} ground-truth vectors for ${selectedSong?.label ?? songId}.`
      )
    } catch (error) {
      const detail = error instanceof Error ? error.message : 'Unable to load the selected song.'
      setSelectionState('error')
      setSelectionError(detail)
      setConnectionHint(detail)
      addEventLogEntry('Song load error', detail)
    }
  }

  function handleStartSession() {
    if (selectionState !== 'complete') {
      setSelectionError('Select a song and load its ground-truth vectors before starting a session.')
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
        setConnectionHint('Song loaded. Starting a live session.')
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
    setSelectedSongId('')
    setSelectionState('idle')
    setSelectionError(null)
    setPoseVectors([])
    setCurrentPose(null)
    setSessionState('idle')
    setActiveSessionId(null)
    setCaptureState('idle')
    resetOutputPreview()
    setCoachingCaption(null)
    setConnectionHint('Resetting the current session and clearing ground-truth pose data.')
    clientRef.current?.disconnect()
  }

  const canStartSession = selectionState === 'complete' && !['active', 'starting'].includes(sessionState)
  const displayedVectors = poseVectors.slice(0, 12)

  return (
    <main className="app-shell">
      <section className="viewer-card">
        <div className="viewer-header">
          <div>
            <p className="eyebrow">Select First</p>
            <h1>Pose Vector Pipeline</h1>
          </div>

          <div className="action-row">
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

        <p className={`connection-hint connection-hint--${selectionState === 'error' ? 'error' : connectionState}`}>
          {connectionHint}
        </p>

        <div className="upload-panel">
          <label className="upload-input">
            <span>Select a song</span>
            <select
              value={selectedSongId}
              onChange={(event) => {
                void handleSongSelection(event.target.value)
              }}
            >
              <option value="">Choose a song</option>
              {SONG_OPTIONS.map((song) => (
                <option key={song.id} value={song.id}>
                  {song.label}
                </option>
              ))}
            </select>
          </label>
          <div className="upload-meta">
            <strong>
              {SONG_OPTIONS.find((song) => song.id === selectedSongId)?.label ?? 'No song selected'}
            </strong>
            <span>
              {selectionState === 'complete'
                ? `${poseVectors.length} vectors loaded from groundtruth.json`
                : selectionState === 'loading'
                  ? 'Loading ground-truth vectors'
                  : 'Select a song to load the reference pose sequence'}
            </span>
          </div>
        </div>

        {selectionError ? <p className="upload-error">{selectionError}</p> : null}

        <div className="results-grid">
          <section className="results-card">
            <p className="eyebrow">Current Pose</p>
            <pre className="config-block">
              {currentPose ? JSON.stringify(currentPose, null, 2) : 'No pose loaded yet.'}
            </pre>
          </section>

          <section className="results-card">
            <p className="eyebrow">Vector List</p>
            <pre className="config-block">
              {displayedVectors.length
                ? JSON.stringify(displayedVectors, null, 2)
                : 'Ground-truth vectors will appear here after song selection.'}
            </pre>
            {poseVectors.length > displayedVectors.length ? (
              <p className="results-footnote">
                Showing {displayedVectors.length} of {poseVectors.length} loaded vectors.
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
