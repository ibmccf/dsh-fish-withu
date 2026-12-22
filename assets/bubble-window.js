/* Window geometry for drawing bubbles inside the pet window itself.
 *
 * The native desktop bubbles live in separate top-level windows, so an OBS
 * Window Capture of the pet window cannot see them. With `bubble.inWindow`
 * the page reserves a strip above the model (30% of the model box) and draws
 * the bubbles in-page: speech anchored in that strip, the voice transcript
 * on the chest. Pure arithmetic so it can be unit tested without a WebView. */

/** Reserved strip above the model, as a share of the model box height. */
export const BUBBLE_HEADROOM_FRACTION = 0.3

/** Smallest reserved strip (CSS px) so a long line still has somewhere to go. */
export const BUBBLE_HEADROOM_MIN = 48

/** Tallest reserved strip (CSS px) so a huge pet does not reserve half the screen. */
export const BUBBLE_HEADROOM_MAX = 320

/** Reserved strip height for a model box of `box` CSS pixels. */
export function bubbleHeadroom(box) {
  const size = Number(box) || 0
  return Math.round(Math.min(BUBBLE_HEADROOM_MAX, Math.max(BUBBLE_HEADROOM_MIN, size * BUBBLE_HEADROOM_FRACTION)))
}

/**
 * Window size for a model box: width stays the box, height adds the strip.
 * Kept square when headroom is off so the existing layout is untouched.
 */
export function windowSizeForBox(box, inWindow) {
  const size = Math.round(Number(box) || 0)
  return { w: size, h: inWindow ? size + bubbleHeadroom(size) : size }
}

/**
 * Largest model-box scale that still fits the work area once the strip is
 * reserved. `largestBox` is the box the current scale ceiling allows.
 */
export function headroomScaleMax(largestBox, inWindow) {
  const box = Number(largestBox) || 0
  if (!inWindow || !box) return box
  return Math.floor(box / (1 + BUBBLE_HEADROOM_FRACTION))
}

/**
 * CSS placement for one in-window bubble given its measured model box (CSS px
 * relative to the window) and the user's anchor/offset settings.
 * `above` bubbles (anchor <= 0.02) grow upward from the anchor point; others
 * are centred on the anchor — the voice bubble sits on the chest.
 */
export function inWindowBubblePlacement({ box, anchor, offsetX = 0, offsetY = 0, width, height }) {
  const w = Number(width) || 0
  const h = Number(height) || 0
  const cx = (Number(box?.left) || 0) + (Number(box?.width) || 0) / 2 + (Number(offsetX) || 0)
  const cy = (Number(box?.top) || 0) + (Number(box?.height) || 0) * (Number(anchor) || 0) + (Number(offsetY) || 0)
  const above = (Number(anchor) || 0) <= 0.02
  return {
    left: cx - w / 2,
    top: above ? cy - h - 4 : cy - h / 2,
    above,
  }
}

/** Clamp a bubble's top so it never leaves the window; a bubble taller than
 * the window is pinned to the top edge (it scrolls internally). */
export function clampBubbleTop(top, height, windowHeight) {
  const win = Number(windowHeight) || 0
  const h = Number(height) || 0
  if (!win) return Number(top) || 0
  return Math.min(Math.max(0, Number(top) || 0), Math.max(0, win - h))
}

/**
 * Left edge (window coordinates) for the speech bubble's downward tail.
 * The tail is centred under the card, preferring the model centre but never
 * leaving the card's bottom edge. Returns the polygon's left edge.
 */
export function speechTailLeft({ cardLeft, cardWidth, modelCentre, tailWidth = 12, inset = 14 }) {
  const left = Number(cardLeft) || 0
  const width = Number(cardWidth) || 0
  const minCentre = left + Math.min(inset, width / 2)
  const maxCentre = left + width - Math.min(inset, width / 2)
  const centre = Math.min(Math.max(Number(modelCentre) || 0, minCentre), Math.max(minCentre, maxCentre))
  return Math.round(centre - (Number(tailWidth) || 0) / 2)
}
