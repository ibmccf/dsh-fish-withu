/* OBS browser-source overlay layout, minus the DOM.
 *
 * The overlay page fills whatever size OBS gives its browser source. The pet box is a square
 * anchored to the bottom centre; it takes most of the shorter side, leaving the top for the
 * speech bubble. Pure so the arithmetic can be tested without a WebView. */

/** Share of the browser source's shorter side the pet box takes. */
export const OVERLAY_PET_FRACTION = 0.86

/** Same floor the desktop pet box has (BOX_MIN in pet.js). */
export const OVERLAY_MIN_BOX = 120

/**
 * Pet box edge, in CSS pixels, for a browser source of `width` x `height`.
 * Never below the desktop floor, even for a tiny source.
 */
export function overlayPetBox(width, height, min = OVERLAY_MIN_BOX) {
  const w = Number(width) || 0
  const h = Number(height) || 0
  const side = Math.min(w > 0 ? w : 0, h > 0 ? h : 0)
  return Math.max(min, Math.round(side * OVERLAY_PET_FRACTION))
}
