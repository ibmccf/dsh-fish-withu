export const WAKE_WINDOW_MS = 2600
export const WAKE_OVERLAP_MS = 1000
export const WAKE_QUIET_MS = 650

/** Energy-based utterance boundaries for standalone mode. Never emit a slice of a long utterance. */
export function createWakeUtterance(rate) {
  const boundary = Math.ceil(rate * WAKE_QUIET_MS / 1000)
  const minVoice = Math.ceil(rate * 0.1)
  const maxSpeech = rate * 8
  const frameSize = Math.max(1, Math.round(rate * 0.02))
  const pad = Math.ceil(rate * 0.14 / frameSize) * frameSize
  const threshold = 0.009
  let state, quiet, parts, length, voiced, lead, pending, filled

  function reset() {
    state = 'waiting' // Require real quiet before starting, including after a microphone gap.
    quiet = length = voiced = filled = 0
    parts = []
    lead = []
    pending = new Float32Array(frameSize)
  }
  reset()

  function consume(frame) {
    let power = 0
    for (const sample of frame) power += sample * sample
    const hasVoice = power >= frame.length * threshold ** 2
    quiet = hasVoice ? 0 : quiet + frame.length

    if (state === 'waiting') {
      if (quiet >= boundary) state = 'ready'
      return null
    }
    if (state === 'ready') {
      if (!hasVoice) {
        lead.push(frame)
        if (lead.length * frameSize > pad) lead.shift()
        return null
      }
      parts = lead
      length = lead.length * frameSize
      lead = []
      state = 'speech'
    }
    parts.push(frame)
    length += frame.length
    if (hasVoice) voiced += frame.length
    if (quiet >= boundary) {
      const count = length - quiet + pad
      const samples = voiced >= minVoice ? new Float32Array(count) : null
      if (samples) {
        for (let at = 0; at < count; at += frameSize) samples.set(parts[at / frameSize], at)
      }
      state = 'ready'
      lead = parts.slice(-pad / frameSize)
      parts = []
      length = voiced = 0
      return samples
    }
    if (length - quiet > maxSpeech) reset()
    return null
  }

  return {
    reset,
    push(input, onUtterance) {
      for (let at = 0; at < input.length;) {
        const count = Math.min(input.length - at, frameSize - filled)
        pending.set(input.subarray(at, at + count), filled)
        filled += count
        at += count
        if (filled !== frameSize) continue
        const frame = pending
        pending = new Float32Array(frameSize)
        filled = 0
        const samples = consume(frame)
        if (samples) onUtterance(samples)
      }
    },
  }
}

/** Keep overlap only between search windows, not while collecting a command. */
export function wakeWindow(fresh, previousTail, rate, searching) {
  if (!searching) return { samples: fresh, tail: null }

  const count = Math.round(rate * WAKE_OVERLAP_MS / 1000)
  const tail = fresh.slice(Math.max(0, fresh.length - count))
  if (!previousTail?.length) return { samples: fresh, tail }

  const samples = new Float32Array(previousTail.length + fresh.length)
  samples.set(previousTail)
  samples.set(fresh, previousTail.length)
  return { samples, tail }
}
