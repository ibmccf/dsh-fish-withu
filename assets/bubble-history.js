/* The speech-bubble history list, minus the DOM: keep one entry per message (the line before
 * it was split into bubbles), cap each entry's text, stamp it with when it appeared, and keep
 * only the most recent entries. Entries are kept oldest first, the way the list shows them.
 * pet.js owns the in-memory list (this session only) and draws it; these helpers stay pure so
 * they can be tested. */

/** Most characters one history entry shows; longer bubble text is cut with an ellipsis. */
export const BUBBLE_HISTORY_MAX_CHARS = 1000

/** Most entries kept per session; the oldest are dropped past this. */
export const BUBBLE_HISTORY_MAX_ENTRIES = 1000

/**
 * Text capped at `maxChars` characters (counted by code point, so an emoji is one
 * character), the last of them an ellipsis when anything was cut.
 */
export function truncateHistoryText(text, maxChars = BUBBLE_HISTORY_MAX_CHARS) {
  if (typeof text !== 'string') return ''
  const limit = Math.max(1, Math.floor(Number(maxChars)) || BUBBLE_HISTORY_MAX_CHARS)
  const chars = [...text]
  if (chars.length <= limit) return text
  return `${chars.slice(0, limit - 1).join('')}…`
}

/**
 * Append one entry `{ at, text }` to `history` (oldest first) and return it, or null
 * when the text is empty once trimmed. Entries past `maxEntries` drop the oldest.
 */
export function pushBubbleHistory(history, text, at = Date.now(), maxEntries = BUBBLE_HISTORY_MAX_ENTRIES) {
  const shown = truncateHistoryText(text)
  if (!shown.trim()) return null
  const entry = { at: Number.isFinite(Number(at)) ? Number(at) : Date.now(), text: shown }
  history.push(entry)
  const cap = Math.max(1, Math.floor(Number(maxEntries)) || BUBBLE_HISTORY_MAX_ENTRIES)
  if (history.length > cap) history.splice(0, history.length - cap)
  return entry
}

const pad = value => String(value).padStart(2, '0')

/**
 * The text one speech batch adds to the history: the message as it was written, before it was
 * split into bubble segments. A sender that does not split (a local line, the listening cue)
 * carries no whole-message text, so its only chunk is the message.
 */
export function messageHistoryText(batch, chunks) {
  const message = typeof batch?.text === 'string' ? batch.text : ''
  if (message.trim()) return message
  const first = Array.isArray(chunks) ? chunks[0] : null
  return first && typeof first.text === 'string' ? first.text : ''
}

/** Local `YYYY-MM-DD HH:mm:ss` stamp for one entry; '' when the time is not a date. */
export function formatHistoryTime(at) {
  const date = new Date(at)
  if (Number.isNaN(date.getTime())) return ''
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}
