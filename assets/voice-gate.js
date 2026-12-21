/* Click-burst gate for hold-to-talk clips, as a pure function the page can test without the DOM.
 *
 * The microphone stream already asks the browser for noise suppression, but that only removes
 * steady noise (fan, room tone); a mouse click is a short loud transient, so it sails through
 * and the recogniser happily turns silence-plus-click into a lone "嗯". Nothing here tries to
 * denoise speech — it only decides, at 10 ms frames, which stretches of a clip count as speech:
 * a segment needs at least ~120 ms of above-floor frames to qualify, and short bursts sitting
 * at least ~250 ms away from any speech at the clip's edges (the press/release click, an
 * idle click before speaking) are zeroed out of the upload. Bursts between two speech
 * stretches are left alone: the recogniser, hearing real speech around them, ignores them,
 * and touching them could eat a quiet syllable. A clip with no qualifying segment at all
 * (silence, clicks only) comes back with speechMs 0 so the caller can skip the upload. */

const FRAME_MS = 10
const MERGE_GAP_MS = 120
const SPEECH_MIN_MS = 120
const EDGE_GAP_MS = 250

/**
 * @param {ArrayLike<number>} samples mono audio at `rate` Hz
 * @returns {{samples: Float32Array, speechMs: number}} a cleaned copy (input never mutated)
 *   and how much speech the clip contains; speechMs 0 means "nothing worth recognising".
 */
export function gateSpeechSamples(samples, rate) {
  const cleaned = Float32Array.from(samples ?? [])
  const frameSize = Math.max(1, Math.round((rate * FRAME_MS) / 1000))
  const frames = Math.floor(cleaned.length / frameSize)
  if (!cleaned.length || frames < 3 || !(rate > 0)) return { samples: cleaned, speechMs: 0 }

  const rms = new Float32Array(frames)
  for (let frame = 0; frame < frames; frame++) {
    const from = frame * frameSize
    const to = Math.min(from + frameSize, cleaned.length)
    let squares = 0
    for (let i = from; i < to; i++) squares += cleaned[i] * cleaned[i]
    rms[frame] = Math.sqrt(squares / Math.max(1, to - from))
  }

  // The clip's own quiet floor: the 20th-percentile frame is room tone in any clip with a
  // pause in it, and a speech valley in a wall-to-wall one — either way 4x it sits below
  // voiced speech without chasing the noise up.
  const sorted = Float32Array.from(rms).sort()
  const floor = sorted[Math.min(frames - 1, Math.floor(frames * 0.2))] || 0
  const threshold = Math.max(floor * 4, 1e-4)

  const mergeGap = Math.round(MERGE_GAP_MS / FRAME_MS)
  const segments = []
  let current = null
  for (let frame = 0; frame < frames; frame++) {
    if (rms[frame] > threshold) {
      if (!current) current = { start: frame, lastActive: frame, activeFrames: 0 }
      current.lastActive = frame
      current.activeFrames++
    } else if (current && frame - current.lastActive > mergeGap) {
      segments.push(current)
      current = null
    }
  }
  if (current) segments.push(current)

  const speech = segments.filter(segment => segment.activeFrames * FRAME_MS >= SPEECH_MIN_MS)
  if (!speech.length) return { samples: cleaned, speechMs: 0 }

  const first = speech[0]
  const last = speech[speech.length - 1]
  const zeroBurst = segment => {
    const from = segment.start * frameSize
    const to = Math.min(cleaned.length, (segment.lastActive + 1) * frameSize)
    cleaned.fill(0, from, to)
  }
  for (const segment of segments) {
    if (segment === first || segment === last) continue
    if (segment.lastActive < first.start && (first.start - segment.lastActive) * FRAME_MS >= EDGE_GAP_MS) zeroBurst(segment)
    else if (segment.start > last.lastActive && (segment.start - last.lastActive) * FRAME_MS >= EDGE_GAP_MS) zeroBurst(segment)
  }

  const speechMs = speech.reduce((total, segment) => total + segment.activeFrames * FRAME_MS, 0)
  return { samples: cleaned, speechMs }
}
