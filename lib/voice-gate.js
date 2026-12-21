/* Filler-only transcript filter for speech input, as a pure function the Host can test.
 *
 * A mouse click or a cough in an otherwise silent clip makes some recognisers answer with a
 * lone filler syllable ("嗯", "uh", "mm") instead of nothing. That text is never a message
 * worth sending to a conversation, so the Host drops it before submitting — the page then
 * shows its usual "没听清" instead of the pet sending "嗯" for the user. The client-side
 * click gate (assets/voice-gate.js) keeps most such clips from being uploaded at all; this
 * is the backstop for bursts that merge with speech or repeat like typing. */

const FILLER_ONLY = /^(?:[嗯啊哦呃诶欸唔呀呢嘛]+|um+|uh+|uhhuh|mm+|mhm+|hmm+|huh+|eh+|ah+|oh+)$/

/**
 * True when the transcript is nothing but filler syllables once punctuation and spaces are
 * stripped ("嗯。", "嗯嗯", "Umm"). Real speech that merely starts with a filler
 * ("嗯，帮我看一下") is untouched, and empty text is not filler — callers handle it first.
 */
export function isFillerOnlyTranscript(text) {
  const normalized = String(text ?? '').replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase()
  return normalized.length > 0 && FILLER_ONLY.test(normalized)
}
