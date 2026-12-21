/** Display and cue playback use independent clocks when a bubble is revealed early. */
export function createBubbleReveal({ model, cues, shownAt, started, deferCues = false, hideTrailingPunctuation = false }) {
  // Keep punctuation on the timeline and in the spoken text, but not in the visible fragment.
  const finalText = hideTrailingPunctuation ? model.plain.replace(/[，。；](?=\s*$)/u, '') : model.plain
  const chars = [...finalText]
  const timelineLength = [...model.plain].length
  let cueStart = deferCues ? null : started
  let fired = 0
  let previous = null
  return {
    started,
    finalText,
    done: timelineLength === 0,
    activateCues(now) { if (cueStart === null) cueStart = now },
    frame(now) {
      const count = shownAt(model, now - started)
      this.done = count >= timelineLength
      const visible = chars.slice(0, count).join('')
      const text = visible !== previous ? visible : null
      previous = visible
      const due = []
      if (cueStart !== null) {
        const cueCount = shownAt(model, now - cueStart)
        while (fired < cues.length && cues[fired].at <= cueCount) due.push(cues[fired++])
      }
      return { text, due, pending: !this.done || (cueStart !== null && fired < cues.length) }
    },
  }
}

/**
 * Stretch a reveal model onto real word timestamps ([word, beginMs, endMs] rows, times from
 * the start of the audio) without ever showing a character earlier than the model already
 * planned: each step's `at` becomes max(old at, offsetMs + its word's time), where offsetMs
 * is how far into the reveal the audio actually started. Text prepared before the voice
 * began can therefore only be held longer, never rewound. Returns null when the subtitle
 * words plainly are not this line (fewer than half the characters matched), so the caller
 * keeps the estimated pacing untouched.
 */
export function subtitleSteps(model, words, offsetMs) {
  if (!model?.steps?.length || !Array.isArray(words) || !words.length) return null
  const timed = []
  for (const [word, begin, end] of words) {
    const chars = [...String(word ?? '')]
    const from = Number(begin) || 0
    const span = Math.max(0, (Number(end) || from) - from)
    chars.forEach((char, index) => timed.push({ char, at: from + (span * index) / Math.max(1, chars.length) }))
  }
  if (!timed.length) return null

  const plain = [...model.plain]
  const offset = Number(offsetMs) || 0
  const times = new Array(plain.length).fill(null)
  const punctuation = /[，。！？、；：,.!?;:'"“”‘’（）()【】[\]…—·-]/
  let cursor = 0
  let matched = 0
  let wanted = 0
  const same = (a, b) => a.toLowerCase() === b.toLowerCase()
  for (let index = 0; index < plain.length; index++) {
    const char = plain[index]
    if (/\s/.test(char)) { times[index] = timed[cursor]?.at ?? null; continue }
    wanted++
    while (cursor < timed.length && /\s/.test(timed[cursor].char)) cursor++
    if (cursor >= timed.length) break
    if (same(timed[cursor].char, char)) {
      times[index] = timed[cursor].at; cursor++; matched++
    } else if (punctuation.test(char)) {
      times[index] = timed[cursor].at
    } else if (cursor + 1 < timed.length && same(timed[cursor + 1].char, char)) {
      cursor++; times[index] = timed[cursor].at; cursor++; matched++
    } else {
      times[index] = timed[cursor].at; cursor++
    }
  }
  if (wanted && matched < wanted / 2) return null

  let previous = 0
  const steps = model.steps.map((step, index) => {
    const at = Math.max(step.at, previous, times[index] === null ? 0 : offset + times[index])
    previous = at
    return { at, index: step.index }
  })
  return { steps, duration: Math.max(model.duration || 0, previous) }
}
