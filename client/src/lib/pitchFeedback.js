import {
  centsBetweenFrequencies,
  midiToFreq,
  roundMidi,
} from '../../../shared/pitchMath.js'

const CORRECT_CENTS = 25
const CLOSE_CENTS = 50

/**
 * @param {number} targetMidi
 * @param {{ ok: boolean, frequencyHz?: number, midi?: number, reason?: string, rms?: number }} detection
 */
export function gradePitch(targetMidi, detection) {
  if (!detection.ok || detection.midi === undefined || detection.frequencyHz === undefined) {
    return {
      grade: 'unclear',
      cents: null,
      detectedMidi: null,
      targetMidi,
      message: shortMessage('unclear', { targetMidi }),
    }
  }

  const targetHz = midiToFreq(targetMidi)
  const cents = centsBetweenFrequencies(detection.frequencyHz, targetHz)
  if (cents === null) {
    return {
      grade: 'unclear',
      cents: null,
      detectedMidi: null,
      targetMidi,
      message: shortMessage('unclear', { targetMidi }),
    }
  }

  const detectedMidiRounded = roundMidi(detection.midi)
  const wrongNote = detectedMidiRounded !== targetMidi && Math.abs(cents) > CLOSE_CENTS

  if (wrongNote) {
    return {
      grade: 'wrong_note',
      cents,
      detectedMidi: detectedMidiRounded,
      targetMidi,
      message: shortMessage('wrong_note', {
        targetMidi,
        detectedMidi: detectedMidiRounded,
        cents,
      }),
    }
  }

  const abs = Math.abs(cents)
  if (abs <= CORRECT_CENTS) {
    return {
      grade: 'correct',
      cents,
      detectedMidi: detectedMidiRounded,
      targetMidi,
      message: shortMessage('correct', { cents }),
    }
  }

  if (abs <= CLOSE_CENTS) {
    return {
      grade: 'close',
      cents,
      detectedMidi: detectedMidiRounded,
      targetMidi,
      message: shortMessage('close', { cents }),
    }
  }

  return {
    grade: cents > 0 ? 'sharp' : 'flat',
    cents,
    detectedMidi: detectedMidiRounded,
    targetMidi,
    message: shortMessage(cents > 0 ? 'sharp' : 'flat', { cents }),
  }
}

function midiName(m) {
  const names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
  const name = names[((m % 12) + 12) % 12]
  const oct = Math.floor(m / 12) - 1
  return `${name}${oct}`
}

function shortMessage(kind, ctx) {
  switch (kind) {
    case 'correct':
      return `In tune — nice. (within ${Math.round(Math.abs(ctx.cents))} cents)`
    case 'close': {
      const dir = ctx.cents > 0 ? 'sharp' : 'flat'
      return `Close — slightly ${dir} (~${Math.round(Math.abs(ctx.cents))} cents). Adjust finger or string slightly.`
    }
    case 'sharp':
      return `Sharp by about ${Math.round(Math.abs(ctx.cents))} cents — relax finger toward the nut or ease bow pressure slightly.`
    case 'flat':
      return `Flat by about ${Math.round(Math.abs(ctx.cents))} cents — slide finger slightly toward the bridge or add a bit more bow speed.`
    case 'wrong_note':
      return `Heard ${midiName(ctx.detectedMidi)} — aim for ${midiName(ctx.targetMidi)}.`
    case 'unclear':
    default:
      return 'No clear pitch — try a longer, steadier bow on the open string.'
  }
}
