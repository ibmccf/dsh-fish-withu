// Turn model output into short bubble-sized pieces.

const HARD = /[。！？!?；;\n]/u
const SOFT = /[，,、：:…—]/u
const CJK = /[\u2e80-\u9fff\u3000-\u303f\uff00-\uffef]/

// U+200D (ZWJ) is left alone because emoji sequences need it; the rest render as nothing.
const INVISIBLE_TEXT_RE = /[\u00AD\u200B\u200C\u200E\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g

/** Remove zero-width / bidi-control characters so an invisible "sentence" is empty. */
export function stripInvisible(input) {
  return String(input ?? '').replace(INVISIBLE_TEXT_RE, '')
}

const length = text => [...text].length

/** Strip Markdown syntax so a bubble shows plain words. */
export function plainText(input) {
  return stripInvisible(input)
    .replace(/\r\n?/g, '\n')
    .replace(/```[\s\S]*?```/g, block => block.replace(/```\w*\n?/g, '').trim())
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s{0,3}>\s?/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*\d+[.)]\s+/gm, '')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/~~(.*?)~~/g, '$1')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/**
 * True when `index` (a cut position, i.e. the count of characters kept) falls inside a speech
 * marker: a `(… 语气词)` sound or a `<#… #>` pause. Cutting there would hand the speech service half
 * a marker, which it reads out loud or ignores.
 */
function insideMarker(chars, index) {
  let paren = -1
  let angle = -1
  let cue = -1
  for (let i = 0; i < index; i++) {
    const char = chars[i]
    const next = chars[i + 1]
    if (char === '(') paren = i
    else if (char === ')') paren = -1
    else if (char === '<' && next === '#') angle = i
    else if (char === '>' && angle >= 0) angle = -1
    else if (char === '〔') cue = i
    else if (char === '〕') cue = -1
  }
  return paren >= 0 || angle >= 0 || cue >= 0
}

/** A pause marker: `<#0.5#>`. The speech service only honours one between speakable text. */
const PAUSE = /<#[^#>]*#>/g
const LEADING_PAUSE = /^(\s*<#[^#>]*#>)+/
const TRAILING_PAUSE = /(<#[^#>]*#>\s*)+$/

// Everything the speech service reads as a sound marker rather than as words. Both spellings are
// listed: the API takes the English tag, and the Chinese label is what people copy from the Studio UI.
const INTERJECTION_TAGS = ['laughs', 'chuckle', 'coughs', 'clear-throat', 'groans', 'breath', 'pant', 'inhale', 'exhale',
  'gasps', 'sniffs', 'sighs', 'snorts', 'burps', 'lip-smacking', 'humming', 'hissing', 'emm', 'sneezes']
const INTERJECTION_NAMES = ['笑声', '大笑', '轻笑', '咳嗽', '清嗓子', '呻吟', '呼吸', '正常换气', '换气', '喘气', '喘息',
  '吸气', '呼气', '嗅', '叹气', '哼', '打嗝', '咂嘴', '哼歌', '喷嚏', '打喷嚏']
const SPEECH_TAG = new RegExp(`[(（](?:${[...INTERJECTION_TAGS, ...INTERJECTION_NAMES].join('|')})[)）]`, 'g')

/**
 * The same line with the body cues (`〔脸红〕`) removed: what the voice should read. The bubble keeps
 * the cues for the page, which turns them into gestures and does not print them either.
 */
export function stripCues(text) {
  return String(text ?? '').replace(/〔[^〕]*〕/g, '')
}

/**
 * The same line with the sound markers removed: what a bubble should print. Pauses and interjections
 * are instructions for the voice, so showing them would put "(喷嚏)" and "<#0.4#>" on her chest.
 */
export function stripMarkers(text) {
  return String(text ?? '')
    .replace(PAUSE, '')
    .replace(SPEECH_TAG, '')
    .replace(/[ \t]{2,}/g, ' ')
    // A removed tag often leaves the joiner space behind: "哼！ (喷嚏)大半夜" must read "哼！大半夜".
    .replace(/([，。！？；、：])\s+/g, '$1')
    .replace(/\s+([，。！？；、：,.!?;])/g, '$1')
    .trim()
}

function splitLong(unit, limit) {
  const pieces = []
  let rest = unit
  while (length(rest) > limit) {
    const chars = [...rest]
    const floor = Math.floor(limit / 3)
    let cut = -1
    for (let index = Math.min(limit, chars.length) - 1; index >= floor; index--) {
      if (SOFT.test(chars[index])) { cut = index + 1; break }
    }
    if (cut < 0) {
      for (let index = Math.min(limit, chars.length) - 1; index >= floor; index--) {
        if (chars[index] === ' ') { cut = index + 1; break }
      }
    }
    if (cut < 0) cut = limit
    // Step back out of a marker, then look for a softer place before it.
    while (cut > 1 && insideMarker(chars, cut)) cut--
    if (insideMarker(chars, cut)) cut = Math.min(limit, chars.length)
    // A pause left dangling at either end of a bubble is ignored by the speech service, so drop it
    // rather than hand it over as a bubble of its own.
    const head = chars.slice(0, cut).join('').trim().replace(TRAILING_PAUSE, '').trim()
    const tail = chars.slice(cut).join('').replace(LEADING_PAUSE, '')
    if (head) pieces.push(head)
    rest = tail
  }
  if (rest.trim()) pieces.push(rest.trim())
  return pieces
}

/**
 * Split text into bubbles of at most `maxChars` characters.
 * Sentences are kept whole where possible; short neighbours are merged;
 * a paragraph break always ends a bubble.
 */
export function splitText(text, maxChars) {
  const limit = Math.max(4, Math.floor(Number(maxChars)) || 28)
  // A pause needs speakable text on both sides: one at the very start or end of the message does
  // nothing, so it is dropped instead of being shown as an empty first bubble.
  const source = stripInvisible(text).replace(LEADING_PAUSE, '').replace(TRAILING_PAUSE, '')
  const units = []
  for (const paragraph of source.split(/\n{2,}/)) {
    for (const line of paragraph.split('\n')) {
      let buffer = ''
      for (const char of line) {
        buffer += char
        if (HARD.test(char)) { units.push(buffer); buffer = '' }
      }
      if (buffer) units.push(buffer)
    }
    units.push('\n')
  }

  // A pause marker only works between speakable text, so a sentence boundary must not leave one
  // stranded at the head of the next bubble: glue it back onto the sentence before it.
  for (let index = 1; index < units.length; index++) {
    if (units[index] === '\n' || !/^<#/.test(units[index])) continue
    if (units[index - 1] === '\n') continue
    units[index - 1] += units[index]
    units.splice(index, 1)
    index--
  }

  const pieces = []
  for (const unit of units) {
    if (unit === '\n') { pieces.push('\n'); continue }
    const trimmed = unit.trim()
    if (!trimmed) continue
    if (length(trimmed) <= limit) pieces.push(trimmed)
    else pieces.push(...splitLong(trimmed, limit))
  }

  const bubbles = []
  let current = ''
  for (const piece of pieces) {
    if (piece === '\n') {
      if (current) { bubbles.push(current); current = '' }
      continue
    }
    if (!current) { current = piece; continue }
    const joiner = CJK.test(current.at(-1) ?? '') && CJK.test(piece[0] ?? '') ? '' : ' '
    if (length(current) + length(joiner) + length(piece) <= limit) current = `${current}${joiner}${piece}`
    else { bubbles.push(current); current = piece }
  }
  if (current) bubbles.push(current)
  return bubbles
}
