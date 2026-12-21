/* Dynamic render resolution for the Live2D canvas, minus the DOM.
 *
 * The pet canvas lives in a fixed 1200x1200 logical space and the CSS box
 * scales it down when the pet is small, so the drawing buffer used to stay
 * oversized while the visible pixels shrank: wasted fill, and the model's
 * texture sampling judged against a buffer that never matched the screen.
 * This picks the drawing-buffer size from the *displayed* box (CSS pixels x
 * devicePixelRatio) with step-wise control:
 *
 *   - levels are powers of two of the displayed size, so a resize snaps the
 *     buffer to the nearest comfortable size instead of every frame;
 *   - shrinking requires the candidate to stay below the current level for
 *     a while (debounce), growing is immediate (sharper is never a mistake);
 *   - the level never drops below ~1 device pixel per CSS pixel of the box,
 *     so a small pet still renders at native sharpness on a hi-DPI screen,
 *     and never above the logical canvas it is trying to match.
 *
 * Logs and state stay in the page; these helpers stay pure so they can be
 * tested without a WebView. */

/** Logical canvas extent the renderer works in (matches CANVAS in pet.js). */
export const LIVE2D_CANVAS = 1200

const clamp = (value, min, max) => Math.min(max, Math.max(min, value))

const numberOr = (value, fallback) => {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? number : fallback
}

/**
 * Target drawing-buffer size (square) for a displayed pet box.
 *
 * @param {number} boxCss displayed box width in CSS pixels (the box is square)
 * @param {number} dpr devicePixelRatio at display time
 * @param {number} canvas logical canvas size being matched
 * @returns {number} buffer edge in device pixels, between the visible size
 *   (at least 1 device pixel per CSS pixel) and the full logical canvas
 */
export function targetBufferSize(boxCss, dpr, canvas = LIVE2D_CANVAS) {
  const css = clamp(numberOr(boxCss, 0), 0, canvas)
  const ratio = clamp(numberOr(dpr, 1), 1, 4)
  // Never below 1 device pixel per CSS pixel, never above the logical canvas.
  return clamp(Math.ceil(css * ratio), clamp(Math.ceil(css), 1, canvas), canvas)
}

/**
 * The stepped buffer size to hold for a given target: the smallest power-of-two
 * multiple of the displayed box that still covers it, capped at the canvas.
 * Snapping to steps keeps a slow resize from re-allocating the buffer on
 * every CSS pixel while never undershooting the screen.
 */
export function steppedBufferSize(boxCss, dpr, canvas = LIVE2D_CANVAS) {
  const css = clamp(numberOr(boxCss, 0), 0, canvas)
  const ratio = clamp(numberOr(dpr, 1), 1, 4)
  const target = targetBufferSize(css, ratio, canvas)
  // css * ratio may fall between steps (e.g. 480 css @2x = 960 -> 1200 canvas).
  // Halving the logical canvas gives the step ladder: 1200, 600, 300, 150, ...
  let size = canvas
  while (size / 2 >= target && size / 2 >= Math.ceil(css)) size /= 2
  // Keep at least one device pixel per CSS pixel even between steps.
  return Math.max(size, Math.min(canvas, Math.ceil(css)))
}

/**
 * Decide whether to move from `current` to `target` now.
 *
 * Growing is immediate (a sharper buffer is never wrong); shrinking waits
 * until the smaller target has been observed continuously for `holdMs`, and
 * only fires when it is a full step below the current level. A target equal
 * to (or above) the current level resets the timer, so a brief dip during a
 * resize drag never shrinks the buffer.
 *
 * @param {object} state `{ size, pendingSince }` carried between calls
 * @param {number} target stepped size for the current box
 * @param {number} now timestamp in ms (performance.now)
 * @param {number} holdMs shrink hold time; 0 shrinks immediately
 * @returns {{size: number, pendingSince: number|null, changed: boolean}}
 */
export function resolveBufferStep(state, target, now, holdMs = 600) {
  const current = numberOr(state?.size, LIVE2D_CANVAS)
  const wanted = numberOr(target, current)
  const since = Number.isFinite(state?.pendingSince) ? state.pendingSince : null
  if (wanted >= current) return { size: wanted, pendingSince: null, changed: wanted !== current }
  if (!(holdMs > 0)) return { size: wanted, pendingSince: null, changed: true }
  const started = since ?? now
  if (now - started >= holdMs) return { size: wanted, pendingSince: null, changed: true }
  return { size: current, pendingSince: started, changed: false }
}

/**
 * True when the feature should act: enabled in settings and a WebGL renderer
 * is present. Anything else (feature off, no app yet) keeps the fixed buffer.
 */
export function dynamicResolutionEnabled(cfg, app) {
  return cfg?.live2d?.dynamicResolution !== false && !!app
}

/** Trilinear filtering for a texture: mips on, LINEAR_MIPMAP_LINEAR minification. */
export const TEXTURE_MIN_FILTER = 'LINEAR_MIPMAP_LINEAR'

/**
 * Apply the sampling fix to every texture already loaded for the model.
 * Returns how many textures were adjusted. Safe to call on foreign shapes:
 * anything without a writable `minFilter` is skipped.
 */
export function applyTextureFiltering(textures) {
  let adjusted = 0
  for (const texture of textures ?? []) {
    try {
      if (!texture || typeof texture !== 'object') continue
      let touched = false
      if (texture.minFilter !== TEXTURE_MIN_FILTER) { texture.minFilter = TEXTURE_MIN_FILTER; touched = true }
      if (texture.generateMipmaps !== true) { texture.generateMipmaps = true; touched = true }
      if (texture.dirty !== undefined) texture.dirty = true
      if (touched) adjusted++
    } catch { /* a read-only texture keeps its own sampling */ }
  }
  return adjusted
}
