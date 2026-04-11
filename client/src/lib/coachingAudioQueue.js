/**
 * Sequential MP3 playback for coaching TTS (HTMLAudioElement + Blob URLs).
 */
export function createCoachingAudioQueue({ onCaption } = {}) {
  const queue = []
  let playing = false
  let currentAudio = null
  let playingObjectUrl = null

  function cleanupClip(url) {
    URL.revokeObjectURL(url)
  }

  function playNext() {
    if (playing || queue.length === 0) {
      return
    }

    playing = true
    const { url, message } = queue.shift()
    playingObjectUrl = url

    onCaption?.(message ?? '')

    const audio = new Audio()
    currentAudio = audio
    audio.src = url

    const advance = () => {
      cleanupClip(url)
      if (playingObjectUrl === url) {
        playingObjectUrl = null
      }
      if (currentAudio === audio) {
        currentAudio = null
      }
      playing = false
      playNext()
    }

    audio.addEventListener('ended', advance, { once: true })
    audio.addEventListener(
      'error',
      () => {
        advance()
      },
      { once: true }
    )

    void audio.play().catch(() => {
      advance()
    })
  }

  function enqueue(mp3Bytes, message) {
    const url = URL.createObjectURL(new Blob([mp3Bytes], { type: 'audio/mpeg' }))
    queue.push({ url, message })
    playNext()
  }

  function clear() {
    for (const item of queue) {
      cleanupClip(item.url)
    }
    queue.length = 0

    if (currentAudio) {
      currentAudio.pause()
      currentAudio.src = ''
      currentAudio = null
    }

    if (playingObjectUrl) {
      cleanupClip(playingObjectUrl)
      playingObjectUrl = null
    }

    playing = false
    onCaption?.(null)
  }

  return { enqueue, clear }
}
