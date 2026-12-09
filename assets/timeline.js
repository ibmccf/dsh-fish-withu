/* Bubble timeline: when each character of a line appears, and how long the line takes in total.
 *
 * Kept apart from pet.js so the pacing can be read (and reasoned about) on its own. A line becomes a
 * list of steps; `at` is the moment, in milliseconds from the start of the line, that character
 * number `index` becomes visible. Punctuation adds a pause on top of the normal per-character dwell,
 * spaces go by quicker, and 〔cues〕 are not printed at all — they are reserved for the body
 * vocabulary, which will later hold the words after them until the gesture has played.
 */
(function () {
  'use strict'
  const STOP = '，。！？、；：,.!?;:'
  const DOTS = '…⋯'
  const CUE = /〔[^〕]*〕/g

  /**
   * @param text - the line as the model wrote it (cues included).
   * @param options - `charMs` per character, plus optional punctuation/ellipsis pauses.
   * @returns `{ plain, steps, duration }` — `plain` is what the bubble shows.
   */
  function build(text, options) {
    const settings = options || {}
    const charMs = Number(settings.charMs) > 0 ? Number(settings.charMs) : 110
    const pauseMs = Number(settings.pauseMs) >= 0 ? Number(settings.pauseMs) : 120
    const dotsMs = Number(settings.dotsMs) >= 0 ? Number(settings.dotsMs) : 250
    const plain = String(text == null ? '' : text).replace(CUE, '')
    const steps = []
    let at = 0
    let index = 0
    for (const char of plain) {
      index += 1
      if (DOTS.includes(char)) at += charMs + dotsMs
      else if (STOP.includes(char)) at += charMs + pauseMs
      else if (char === ' ' || char === '\n') at += charMs * 0.4
      else at += charMs
      steps.push({ at, index })
    }
    return { plain, steps, duration: plain.length ? at : 0 }
  }

  /** The same line stretched so its last character lands on `seconds`. */
  function scale(model, seconds) {
    const target = Number(seconds) * 1000
    if (!(target > 0) || !model || !model.duration) return model
    const factor = target / model.duration
    return { plain: model.plain, duration: target, steps: model.steps.map(step => ({ at: step.at * factor, index: step.index })) }
  }

  /** How many characters should be visible `elapsed` milliseconds into the line. */
  function shownAt(model, elapsed) {
    if (!model || !model.steps) return 0
    let shown = 0
    for (const step of model.steps) {
      if (step.at > elapsed) break
      shown = step.index
    }
    return shown
  }

  window.PetTimeline = { build, scale, shownAt }
})()
