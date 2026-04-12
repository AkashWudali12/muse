/**
 * Monophonic pitch from a float32 buffer using YIN + hop analysis + median.
 */
import { freqToMidi, snapFreqToOctaveNearTarget } from '../../../shared/pitchMath.js'

const YIN_THRESHOLD = 0.15
const MIN_RMS = 0.008
const HOP = 4096
const HOP_SHIFT = 2048

function yinFundamental(samples, sampleRate, threshold = YIN_THRESHOLD) {
  const bufferSize = samples.length
  if (bufferSize < HOP) {
    return null
  }

  const half = Math.floor(bufferSize / 2)
  const d = new Float32Array(half)

  for (let tau = 0; tau < half; tau += 1) {
    let sum = 0
    for (let j = 0; j < bufferSize - tau; j += 1) {
      const delta = samples[j] - samples[j + tau]
      sum += delta * delta
    }
    d[tau] = sum
  }

  const cmnd = new Float32Array(half)
  cmnd[0] = 1
  let runningSum = 0
  for (let tau = 1; tau < half; tau += 1) {
    runningSum += d[tau]
    cmnd[tau] = runningSum !== 0 ? (d[tau] * tau) / runningSum : 1
  }

  const minPeriod = Math.floor(sampleRate / 2000)
  let tau = Math.max(2, minPeriod)

  for (; tau < half - 1; tau += 1) {
    if (cmnd[tau] < threshold) {
      while (tau + 1 < half && cmnd[tau + 1] < cmnd[tau]) {
        tau += 1
      }
      break
    }
  }

  if (tau >= half - 1 || tau < 2) {
    return null
  }

  let betterTau = tau
  if (tau > 0 && tau < half - 1) {
    const s0 = cmnd[tau - 1]
    const s1 = cmnd[tau]
    const s2 = cmnd[tau + 1]
    const denom = 2 * (2 * s1 - s0 - s2)
    if (Math.abs(denom) > 1e-10) {
      betterTau = tau + (s2 - s0) / denom
    }
  }

  const f0 = sampleRate / betterTau
  if (!Number.isFinite(f0) || f0 < 65 || f0 > 2000) {
    return null
  }

  return f0
}

function median(values) {
  if (values.length === 0) {
    return null
  }
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

function rms(samples) {
  if (samples.length === 0) {
    return 0
  }
  let sum = 0
  for (let i = 0; i < samples.length; i += 1) {
    sum += samples[i] * samples[i]
  }
  return Math.sqrt(sum / samples.length)
}

/**
 * @param {Float32Array} samples - mono float [-1, 1]
 * @param {number} sampleRate
 * @param {number} targetMidi - for octave snapping
 * @param {{ skipStartMs?: number }} [opts]
 */
export function analyzePitch(samples, sampleRate, targetMidi, opts = {}) {
  const skipStartMs = opts.skipStartMs ?? 100
  const skipSamples = Math.min(
    Math.floor((skipStartMs / 1000) * sampleRate),
    Math.max(0, samples.length - HOP - 1)
  )
  const trimmed =
    skipSamples > 0 ? samples.subarray(skipSamples) : samples

  if (trimmed.length < HOP) {
    return {
      ok: false,
      reason: 'unclear',
      rms: rms(samples),
    }
  }

  const energy = rms(trimmed)
  if (energy < MIN_RMS) {
    return {
      ok: false,
      reason: 'unclear',
      rms: energy,
    }
  }

  const estimates = []
  for (let start = 0; start + HOP <= trimmed.length; start += HOP_SHIFT) {
    const slice = trimmed.subarray(start, start + HOP)
    const f0 = yinFundamental(slice, sampleRate)
    if (f0 !== null) {
      estimates.push(f0)
    }
  }

  if (estimates.length === 0) {
    return {
      ok: false,
      reason: 'unclear',
      rms: energy,
    }
  }

  const targetHz =
    typeof targetMidi === 'number' ? 440 * 2 ** ((targetMidi - 69) / 12) : null

  const adjusted = targetHz
    ? estimates.map((f) => snapFreqToOctaveNearTarget(f, targetHz))
    : estimates

  const fMed = median(adjusted)
  if (fMed === null || !Number.isFinite(fMed)) {
    return {
      ok: false,
      reason: 'unclear',
      rms: energy,
    }
  }

  const midi = freqToMidi(fMed)
  if (midi === null) {
    return {
      ok: false,
      reason: 'unclear',
      rms: energy,
    }
  }

  return {
    ok: true,
    frequencyHz: fMed,
    midi,
    rms: energy,
    hopCount: estimates.length,
  }
}
