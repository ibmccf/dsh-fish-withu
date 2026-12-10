/** Display and cue playback use independent clocks when a bubble is revealed early. */
export function createBubbleReveal({ model, cues, shownAt, started, deferCues = false, hideTrailingPunctuation = false }) {
  // Keep punctuation on the timeline and in the spoken text, but not in the visible fragment.
  const finalText = hideTrailingPunctuation ? model.plain.replace(/[，。](?=\s*$)/u, '') : model.plain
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
