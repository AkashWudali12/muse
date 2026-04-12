/** Shared helpers for MIDI / frequency / cents (browser + Node). */

const A4_MIDI = 69
const A4_FREQ = 440

export function midiToFreq(midi) {
  return A4_FREQ * 2 ** ((midi - A4_MIDI) / 12)
}

export function freqToMidi(freq) {
  if (freq <= 0 || !Number.isFinite(freq)) {
    return null
  }
  return A4_MIDI + 12 * Math.log2(freq / A4_FREQ)
}

export function centsBetweenFrequencies(detectedHz, targetHz) {
  if (detectedHz <= 0 || targetHz <= 0 || !Number.isFinite(detectedHz) || !Number.isFinite(targetHz)) {
    return null
  }
  return 1200 * Math.log2(detectedHz / targetHz)
}

export function roundMidi(midi) {
  return Math.round(midi)
}

/**
 * Snap frequency to nearest harmonic of target within octave errors (wrong octave detection).
 */
export function snapFreqToOctaveNearTarget(detectedHz, targetHz) {
  if (detectedHz <= 0 || targetHz <= 0) {
    return detectedHz
  }
  let f = detectedHz
  while (f > 0 && f / targetHz >= 1.45) {
    f /= 2
  }
  while (f > 0 && f / targetHz <= 0.69) {
    f *= 2
  }
  return f
}
