import pinyinPro from './vendor/pinyin-pro.cjs'

const { pinyin } = pinyinPro
const hanPhrase = /^\p{Script=Han}(?:[ \t]*\p{Script=Han})*$/u
const hanRuns = /\p{Script=Han}(?:[ \t]*\p{Script=Han})*/gu
const syllables = text => pinyin(text, { toneType: 'none', type: 'array' })

/** Return the text before/after the wake word without rewriting the user's other words. */
export function matchWakeWord(text, phrase, usePinyin = false) {
  if (!phrase || !text) return null
  const ranges = []
  for (let at = text.indexOf(phrase); at !== -1; at = text.indexOf(phrase, at + phrase.length)) {
    ranges.push([at, at + phrase.length])
  }

  if (usePinyin && hanPhrase.test(phrase)) {
    const expected = syllables(phrase.replace(/[ \t]/g, ''))
    // A single syllable is too common to accept homophones safely. It still matches verbatim.
    if (expected.length >= 2) {
      for (const run of text.matchAll(hanRuns)) {
        const chars = [...run[0].matchAll(/\p{Script=Han}/gu)]
        const heard = syllables(chars.map(char => char[0]).join(''))
        if (heard.length !== chars.length) continue
        for (let at = 0; at <= heard.length - expected.length; at++) {
          if (!expected.every((sound, offset) => sound === heard[at + offset])) continue
          const first = chars[at]
          const last = chars[at + expected.length - 1]
          const start = run.index + first.index
          const end = run.index + last.index + last[0].length
          // Prefer a verbatim occurrence if it overlaps a phonetic match.
          if (!ranges.some(([left, right]) => start < right && end > left)) ranges.push([start, end])
        }
      }
    }
  }

  if (!ranges.length) return null
  ranges.sort(([a], [b]) => a - b)
  let cursor = 0
  let stripped = ''
  let after = ''
  for (const [start, end] of ranges) {
    const part = text.slice(cursor, start)
    stripped += part
    if (cursor > 0) after += part
    cursor = end
  }
  const tail = text.slice(cursor)
  return {
    stripped: (stripped + tail).trim(),
    after: (after + tail).replace(/^[\s\p{P}]+/u, '').trimEnd(),
    // A single occurrence must cover the whole utterance apart from ASR punctuation/spacing.
    standalone: ranges.length === 1 && /^[\s\p{P}]*$/u.test(stripped + tail),
  }
}
