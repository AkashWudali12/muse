import { MEDIA_FORMATS, MESSAGE_TYPES } from '../../../shared/protocol.js'

function getTimestamp() {
  return Math.round(performance.timeOrigin + performance.now())
}

function resetStats() {
  return {
    videoFramesSent: 0,
    audioChunksSent: 0,
  }
}

function floatToPcm16(floatSamples) {
  const pcmSamples = new Int16Array(floatSamples.length)

  for (let index = 0; index < floatSamples.length; index += 1) {
    const sample = Math.max(-1, Math.min(1, floatSamples[index]))
    pcmSamples[index] = sample < 0 ? sample * 0x8000 : sample * 0x7fff
  }

  return new Uint8Array(pcmSamples.buffer)
}

export function createMediaCaptureSession({
  getVideoElement,
  onVideoPacket,
  onAudioPacket,
  /** When set and analysis is active, receives float32 mono chunks for pitch detection. */
  onAudioAnalysisFrame,
  onStats,
  onError,
} = {}) {
  let mediaStream = null
  let audioContext = null
  let audioSource = null
  let audioWorkletNode = null
  let muteGain = null
  let frameTimerId = null
  let frameCanvas = null
  let videoSequence = 0
  let audioSequence = 0
  let activeSessionId = null
  let currentConfig = null
  let isEncodingFrame = false
  let stats = resetStats()
  let internalVideoElement = null
  let audioAnalysisActive = false

  function getCaptureVideoElement() {
    const previewElement = getVideoElement?.()

    if (previewElement) {
      return previewElement
    }

    if (!internalVideoElement) {
      internalVideoElement = document.createElement('video')
      internalVideoElement.muted = true
      internalVideoElement.playsInline = true
    }

    return internalVideoElement
  }

  async function waitForVideoReadiness(videoElement) {
    if (!videoElement) {
      return
    }

    if (videoElement.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
      return
    }

    await new Promise((resolve) => {
      const handleReady = () => {
        videoElement.removeEventListener('loadeddata', handleReady)
        videoElement.removeEventListener('canplay', handleReady)
        resolve()
      }

      videoElement.addEventListener('loadeddata', handleReady, { once: true })
      videoElement.addEventListener('canplay', handleReady, { once: true })
    })
  }

  function emitStats() {
    onStats?.({ ...stats })
  }

  async function captureVideoFrame() {
    const videoElement = getCaptureVideoElement()

    if (
      !mediaStream ||
      !videoElement ||
      !currentConfig?.video?.enabled ||
      !activeSessionId ||
      isEncodingFrame ||
      videoElement.readyState < HTMLMediaElement.HAVE_CURRENT_DATA
    ) {
      return
    }

    const width = currentConfig.video.width
    const height = currentConfig.video.height

    if (!frameCanvas) {
      frameCanvas = document.createElement('canvas')
    }

    frameCanvas.width = width
    frameCanvas.height = height

    const context = frameCanvas.getContext('2d', { alpha: false })

    if (!context) {
      onError?.(new Error('Unable to create a 2D canvas context for video capture.'))
      return
    }

    isEncodingFrame = true

    try {
      context.drawImage(videoElement, 0, 0, width, height)

      const blob = await new Promise((resolve) => {
        frameCanvas.toBlob(resolve, MEDIA_FORMATS.VIDEO_FRAME, 0.82)
      })

      if (!blob || !activeSessionId) {
        return
      }

      const payload = new Uint8Array(await blob.arrayBuffer())

      onVideoPacket?.(
        {
          type: MESSAGE_TYPES.VIDEO_FRAME,
          sessionId: activeSessionId,
          seq: videoSequence,
          ts: getTimestamp(),
          format: MEDIA_FORMATS.VIDEO_FRAME,
          width,
          height,
        },
        payload
      )

      videoSequence += 1
      stats.videoFramesSent += 1
      emitStats()
    } catch (error) {
      onError?.(error)
    } finally {
      isEncodingFrame = false
    }
  }

  async function startAudioPipeline() {
    if (!currentConfig?.audio?.enabled || !mediaStream) {
      return
    }

    audioContext = new AudioContext({
      sampleRate: currentConfig.audio.sampleRate,
    })

    await audioContext.audioWorklet.addModule(
      new URL('../worklets/pcmRecorder.worklet.js', import.meta.url)
    )

    audioSource = audioContext.createMediaStreamSource(mediaStream)
    audioWorkletNode = new AudioWorkletNode(audioContext, 'pcm-recorder')
    muteGain = audioContext.createGain()
    muteGain.gain.value = 0

    audioWorkletNode.port.onmessage = (event) => {
      if (!activeSessionId) {
        return
      }

      try {
        const floatSamples = event.data?.samples

        if (!(floatSamples instanceof Float32Array) || floatSamples.length === 0) {
          return
        }

        if (audioAnalysisActive && onAudioAnalysisFrame) {
          onAudioAnalysisFrame(new Float32Array(floatSamples), audioContext.sampleRate)
        }

        const payload = floatToPcm16(floatSamples)

        onAudioPacket?.(
          {
            type: MESSAGE_TYPES.AUDIO_CHUNK,
            sessionId: activeSessionId,
            seq: audioSequence,
            ts: getTimestamp(),
            format: MEDIA_FORMATS.AUDIO_PCM16,
            sampleRate: audioContext.sampleRate,
            channels: 1,
            framesPerChunk: floatSamples.length,
          },
          payload
        )

        audioSequence += 1
        stats.audioChunksSent += 1
        emitStats()
      } catch (error) {
        onError?.(error)
      }
    }

    audioSource.connect(audioWorkletNode)
    audioWorkletNode.connect(muteGain)
    muteGain.connect(audioContext.destination)
    await audioContext.resume()
  }

  function startVideoPipeline() {
    if (!currentConfig?.video?.enabled) {
      return
    }

    const frameInterval = Math.max(50, Math.round(1000 / currentConfig.video.fps))
    frameTimerId = window.setInterval(() => {
      void captureVideoFrame()
    }, frameInterval)
  }

  async function start(sessionId, config) {
    if (mediaStream) {
      return mediaStream
    }

    currentConfig = config
    activeSessionId = sessionId
    stats = resetStats()
    videoSequence = 0
    audioSequence = 0
    emitStats()

    mediaStream = await navigator.mediaDevices.getUserMedia({
      video: config.video.enabled
        ? {
            width: { ideal: config.video.width },
            height: { ideal: config.video.height },
            frameRate: { ideal: config.video.fps },
          }
        : false,
      audio: config.audio.enabled
        ? {
            channelCount: { ideal: config.audio.channels },
            sampleRate: { ideal: config.audio.sampleRate },
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
          }
        : false,
    })

    const videoElement = getCaptureVideoElement()

    if (videoElement) {
      videoElement.srcObject = mediaStream
      videoElement.muted = true
      videoElement.playsInline = true
      await videoElement.play()
      await waitForVideoReadiness(videoElement)
    }

    startVideoPipeline()
    await startAudioPipeline()

    return mediaStream
  }

  async function stop() {
    activeSessionId = null

    if (frameTimerId) {
      window.clearInterval(frameTimerId)
      frameTimerId = null
    }

    if (audioWorkletNode) {
      audioWorkletNode.port.onmessage = null
      audioWorkletNode.disconnect()
      audioWorkletNode = null
    }

    if (audioSource) {
      audioSource.disconnect()
      audioSource = null
    }

    if (muteGain) {
      muteGain.disconnect()
      muteGain = null
    }

    if (audioContext) {
      await audioContext.close().catch(() => {})
      audioContext = null
    }

    if (mediaStream) {
      mediaStream.getTracks().forEach((track) => track.stop())
      mediaStream = null
    }

    const videoElement = getCaptureVideoElement()

    if (videoElement) {
      videoElement.pause()
      videoElement.srcObject = null
    }

    currentConfig = null
    videoSequence = 0
    audioSequence = 0
    isEncodingFrame = false
    stats = resetStats()
    emitStats()
  }

  function setAudioAnalysisActive(active) {
    audioAnalysisActive = Boolean(active)
  }

  return {
    start,
    stop,
    setAudioAnalysisActive,
  }
}
