/* The bubble state the desktop pet page reports for the OBS overlay page.
 * Kept pure so the normalisation (and what counts as visible) can be tested. */

/** Longest text an overlay bubble carries; the desktop bubbles are capped well below this. */
export const OVERLAY_BUBBLE_MAX_CHARS = 4000

/**
 * Normalise one report from the desktop page.
 *
 * @param {{kind?: string, text?: unknown, visible?: boolean, wave?: boolean}} body
 * @returns {{kind: 'speech'|'voice', text: string, visible: boolean, wave: boolean}}
 */
export function overlayBubbleFrom(body) {
  const kind = body?.kind === 'voice' ? 'voice' : 'speech'
  const raw = typeof body?.text === 'string' ? body.text.slice(0, OVERLAY_BUBBLE_MAX_CHARS) : ''
  const visible = body?.visible !== false && raw.length > 0
  return { kind, text: visible ? raw : '', visible, wave: body?.wave === true }
}
