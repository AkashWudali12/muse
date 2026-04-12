import { useCallback, useEffect, useRef, useState } from 'react'
import './App.css'
import {
  DEFAULT_SESSION_CONFIG,
  MEDIA_FORMATS,
  MESSAGE_TYPES,
} from '../../shared/protocol.js'
import { VIOLIN_EXERCISES } from './data/violinExercises.js'
import { createCoachingAudioQueue } from './lib/coachingAudioQueue.js'
import { createMediaCaptureSession } from './lib/mediaCapture.js'
import { analyzePitch } from './lib/pitchDetection.js'
import { gradePitch } from './lib/pitchFeedback.js'
import { createStreamClient } from './lib/streamClient.js'

function App() {
  const clientRef = useRef(null)
  const mediaCaptureRef = useRef(null)
  const previewVideoRef = useRef(null)
  const outputFrameUrlRef = useRef(null)
  const [connectionState, setConnectionState] = useState('disconnected')
  const [sessionState, setSessionState] = useState('idle')
  const [activeSessionId, setActiveSessionId] = useState(null)
  const [, setCaptureState] = useState('idle')
  const [outputFrameUrl, setOutputFrameUrl] = useState(null)
  const [coachingCaption, setCoachingCaption] = useState(null)
  const [, setEventLog] = useState([])
  const [connectionHint, setConnectionHint] = useState('Ready to connect to the WebSocket server.')
  const [exerciseIndex, setExerciseIndex] = useState(0)
  const [notePhase, setNotePhase] = useState('hidden')
  const [countdownValue, setCountdownValue] = useState(3)
  const [pitchResult, setPitchResult] = useState(null)
  const notePhaseRef = useRef('hidden')
  const listenChunksRef = useRef([])
  const listenSampleRateRef = useRef(48000)
  const drillTimersRef = useRef([])

  function resetOutputPreview() {
    if (outputFrameUrlRef.current) {
      URL.revokeObjectURL(outputFrameUrlRef.current)
      outputFrameUrlRef.current = null
    }

    setOutputFrameUrl(null)
  }

  const setNotePhaseSynced = useCallback((phase) => {
    notePhaseRef.current = phase
    setNotePhase(phase)
  }, [])

  function concatFloat32Chunks(chunks) {
    let len = 0
    for (const c of chunks) {
      len += c.length
    }
    const out = new Float32Array(len)
    let offset = 0
    for (const c of chunks) {
      out.set(c, offset)
      offset += c.length
    }
    return out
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
      onAudioAnalysisFrame: (samples, sampleRate) => {
        if (notePhaseRef.current !== 'listening') {
          return
        }
        listenSampleRateRef.current = sampleRate
        listenChunksRef.current.push(new Float32Array(samples))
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
        setConnectionState('connected')
        setConnectionHint('WebSocket connection is open.')
        addEventLogEntry('Socket open', 'Connected to the WebSocket server.')
      },
      onClose: ({ code, reason, wasManualDisconnect }) => {
        const likelyServerMissing = !wasManualDisconnect && code === 1006

        for (const id of drillTimersRef.current) {
          clearTimeout(id)
        }
        drillTimersRef.current = []

        setConnectionState(likelyServerMissing ? 'failed' : 'disconnected')
        setSessionState('idle')
        setActiveSessionId(null)
        setCaptureState('idle')
        notePhaseRef.current = 'hidden'
        setNotePhase('hidden')
        setPitchResult(null)
        listenChunksRef.current = []
        mediaCapture.setAudioAnalysisActive(false)
        resetOutputPreview()
        coachingAudio.clear()
        void mediaCapture.stop()

        if (wasManualDisconnect) {
          setConnectionHint('Disconnected from the WebSocket server.')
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
          setConnectionHint('Server handshake complete. Ready to start a session.')
          addEventLogEntry(
            'Server ready',
            `Protocol v${message.protocolVersion} with formats ${message.supportedFormats.join(', ')}.`
          )
          return
        }

        if (message.type === MESSAGE_TYPES.SESSION_ACK) {
          setSessionState(message.sessionActive ? 'active' : 'idle')
          setActiveSessionId(message.sessionActive ? message.sessionId : null)
          setConnectionHint(
            message.sessionActive
              ? `Session ${message.sessionId} is active.`
              : 'Session stopped. Connection remains open.'
          )
          addEventLogEntry(
            message.sessionActive ? 'Session started' : 'Session stopped',
            `${message.sessionId} acknowledged by the server.`
          )

          if (message.sessionActive) {
            setCaptureState('starting')
            resetOutputPreview()
            coachingAudio.clear()
            notePhaseRef.current = 'ready'
            setNotePhase('ready')
            setPitchResult(null)
            setExerciseIndex(0)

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
            notePhaseRef.current = 'hidden'
            setNotePhase('hidden')
            setPitchResult(null)
            listenChunksRef.current = []
            mediaCapture.setAudioAnalysisActive(false)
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
      for (const id of drillTimersRef.current) {
        clearTimeout(id)
      }
      drillTimersRef.current = []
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

  function handleConnect() {
    setConnectionState('connecting')
    setConnectionHint('Attempting to connect to ws://localhost:8080...')
    clientRef.current?.connect()
  }

  function handleDisconnect() {
    clientRef.current?.disconnect()
  }

  function handleStartSession() {
    try {
      const message = clientRef.current?.startSession(DEFAULT_SESSION_CONFIG)
      if (message) {
        setSessionState('starting')
        setCaptureState('requesting')
        addEventLogEntry('Session request', `Requested ${message.sessionId}.`)
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : 'Unable to start session.'
      addEventLogEntry('Client error', detail)
    }
  }

  function handleStopSession() {
    const message = clientRef.current?.stopSession(activeSessionId)

    if (message) {
      setCaptureState('stopping')
      addEventLogEntry('Stop request', `Requested stop for ${message.sessionId}.`)
    }
  }

  function clearDrillTimers() {
    for (const id of drillTimersRef.current) {
      clearTimeout(id)
    }
    drillTimersRef.current = []
  }

  function handleStartNoteCheck() {
    const cap = mediaCaptureRef.current
    const ex = VIOLIN_EXERCISES[exerciseIndex]
    if (!cap || !ex || notePhase !== 'ready' || sessionState !== 'active') {
      return
    }

    clearDrillTimers()
    setPitchResult(null)
    setCountdownValue(3)
    setNotePhaseSynced('countdown')

    drillTimersRef.current.push(
      window.setTimeout(() => setCountdownValue(2), 1000),
      window.setTimeout(() => setCountdownValue(1), 2000),
      window.setTimeout(() => {
        listenChunksRef.current = []
        listenSampleRateRef.current = 48000
        setNotePhaseSynced('listening')
        cap.setAudioAnalysisActive(true)

        const listenMs = ex.listenMs
        const targetMidi = ex.targetMidi

        drillTimersRef.current.push(
          window.setTimeout(() => {
            cap.setAudioAnalysisActive(false)
            setNotePhaseSynced('result')
            const buf = concatFloat32Chunks(listenChunksRef.current)
            listenChunksRef.current = []
            const detection = analyzePitch(buf, listenSampleRateRef.current, targetMidi, {
              skipStartMs: 100,
            })
            setPitchResult(gradePitch(targetMidi, detection))
          }, listenMs)
        )
      }, 3000)
    )
  }

  function handleRetryNoteCheck() {
    clearDrillTimers()
    setPitchResult(null)
    setNotePhaseSynced('ready')
  }

  function handleNextExercise() {
    clearDrillTimers()
    setPitchResult(null)
    setExerciseIndex((i) => (i + 1) % VIOLIN_EXERCISES.length)
    setNotePhaseSynced('ready')
  }

  return (
    <main className="app-shell">
      <section className="viewer-card">
        <div className="viewer-header">
          <div>
            <p className="eyebrow">Live</p>
            <h1>Processed Output</h1>
          </div>

          <div className="action-row">
            <button
              type="button"
              onClick={handleConnect}
              disabled={!['disconnected', 'failed'].includes(connectionState)}
            >
              Connect
            </button>
            <button
              type="button"
              onClick={handleStartSession}
              disabled={connectionState !== 'connected' || sessionState !== 'idle'}
            >
              Start
            </button>
            <button
              type="button"
              onClick={handleStopSession}
              disabled={sessionState !== 'active'}
            >
              Stop
            </button>
            <button type="button" onClick={handleDisconnect} disabled={connectionState === 'disconnected'}>
              Disconnect
            </button>
          </div>
        </div>

        <p className={`connection-hint connection-hint--${connectionState}`}>
          {connectionHint}
        </p>

        {sessionState === 'active' && notePhase !== 'hidden' ? (
          <section className="note-drill" aria-label="Open string note check">
            <div className="note-drill__header">
              <p className="eyebrow">Note check</p>
              <h2>Open string drill</h2>
              <p className="note-drill__prompt">{VIOLIN_EXERCISES[exerciseIndex]?.prompt}</p>
            </div>

            <div
              className={`note-drill__target ${
                notePhase === 'listening' || notePhase === 'countdown' ? 'note-drill__target--pulse' : ''
              }`}
            >
              <span className="note-drill__string">{VIOLIN_EXERCISES[exerciseIndex]?.stringHint}</span>
              <span className="note-drill__note-name">{VIOLIN_EXERCISES[exerciseIndex]?.label}</span>
            </div>

            {notePhase === 'ready' ? (
              <div className="note-drill__actions">
                <button type="button" className="note-drill__primary" onClick={handleStartNoteCheck}>
                  Start note check
                </button>
              </div>
            ) : null}

            {notePhase === 'countdown' ? (
              <div className="note-drill__countdown" role="status" aria-live="assertive">
                <span className="note-drill__countdown-num">{countdownValue}</span>
                <span className="note-drill__countdown-label">Get ready…</span>
              </div>
            ) : null}

            {notePhase === 'listening' ? (
              <div className="note-drill__listening" role="status">
                <span className="note-drill__pulse-dot" aria-hidden />
                Listening — play a steady long tone.
              </div>
            ) : null}

            {notePhase === 'result' && pitchResult ? (
              <div
                className={`note-drill__result note-drill__result--${pitchResult.grade}`}
                role="status"
              >
                <p className="note-drill__result-title">
                  {pitchResult.grade === 'correct'
                    ? 'Great'
                    : pitchResult.grade === 'close'
                      ? 'Almost'
                      : pitchResult.grade === 'unclear'
                        ? 'Try again'
                        : pitchResult.grade === 'wrong_note'
                          ? 'Different note'
                          : pitchResult.grade === 'sharp'
                            ? 'Sharp'
                            : pitchResult.grade === 'flat'
                              ? 'Flat'
                              : 'Result'}
                </p>
                <p className="note-drill__result-detail">{pitchResult.message}</p>
                {pitchResult.cents !== null ? (
                  <p className="note-drill__cents">
                    {pitchResult.cents > 0 ? '+' : ''}
                    {Math.round(pitchResult.cents)} cents vs target
                  </p>
                ) : null}
                <div className="note-drill__actions">
                  <button type="button" onClick={handleRetryNoteCheck}>
                    Try again
                  </button>
                  <button type="button" className="note-drill__primary" onClick={handleNextExercise}>
                    Next exercise
                  </button>
                </div>
              </div>
            ) : null}
          </section>
        ) : null}

        <div className="preview-shell preview-shell--large">
          {outputFrameUrl ? (
            <img src={outputFrameUrl} alt="Processed output frame" className="preview-video" />
          ) : (
            <div className="preview-empty">Processed video output will appear here.</div>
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
