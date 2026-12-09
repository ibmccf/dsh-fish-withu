// Turn model output into short bubble-sized pieces.

const HARD = /[。！？!?；;\n]/u
const SOFT = /[，,、：:…—]/u
const CJK = /[\u2e80-\u9fff\u3000-\u303f\uff00-\uffef]/

const length = text => [...text].length

/** Strip Markdown syntax so a bubble shows plain words. */
export function plainText(input) {
  return String(input ?? '')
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
  for (let i = 0; i < index; i++) {
    const char = chars[i]
    const next = chars[i + 1]
    if (char === '(') paren = i
    else if (char === ')') paren = -1
    else if (char === '<' && next === '#') angle = i
    else if (char === '>' && angle >= 0) angle = -1
  }
  return paren >= 0 || angle >= 0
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
    const head = chars.slice(0, cut).join('').trim()
    if (head) pieces.push(head)
    rest = chars.slice(cut).join('')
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
  const limit = Math.max(4, Math.floor(Number(maxChars)) || 26)
  const units = []
  for (const paragraph of String(text ?? '').split(/\n{2,}/)) {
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
