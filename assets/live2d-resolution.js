/* Dynamic render resolution for the Live2D canvas, minus the DOM.
 *
 * The pet canvas keeps a fixed 1200x1200 logical coordinate space. Its
 * drawing buffer is `logical size * renderer.resolution`, which used to stay
 * at 1200 * devicePixelRatio no matter how small the pet was displayed, so
 * the WebView ended up downscaling a huge buffer to the CSS box (and the
 * model's texture sampling was judged against a buffer that never matched
 * the screen). This picks the buffer from the *displayed* box:
 *
 *   - the full buffer stays available: 1200 * devicePixelRatio, matching the
 *     old fixed behaviour when the pet is at its largest;
 *   - a smaller pet gets a power-of-two step of that full buffer (still >=
 *     one device pixel per displayed CSS pixel), so the buffer only shrinks
 *     as far as the screen needs;
 *   - shrinking requires the smaller target to hold for a while (debounce);
 *     growing is immediate;
 *   - resolution travels through renderer.resolution, never by resizing the
 *     logical screen, so all model/scene coordinates stay untouched.
 *
 * Logs and state stay in the page; these helpers stay pure so they can be
 * tested without a WebView. */

/** Logical canvas extent the renderer works in (matches CANVAS in pet.js). */
export const LIVE2D_CANVAS = 1200

/** Sanity ceiling for devicePixelRatio; WebView can report silly values. */
export const MAX_DEVICE_PIXEL_RATIO = 4

const clamp = (value, min, max) => Math.min(max, Math.max(min, value))

const numberOr = (value, fallback) => {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? number : fallback
}

/** A usable devicePixelRatio: positive, capped, 1 when missing or invalid. */
export function normalizeDpr(value) {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? clamp(number, 1, MAX_DEVICE_PIXEL_RATIO) : 1
}

/** The original fixed buffer: the logical canvas at full device resolution. */
export function fullBufferSize(dpr, canvas = LIVE2D_CANVAS) {
  return Math.max(1, Math.round(canvas * normalizeDpr(dpr)))
}

/**
 * Smallest buffer that still gives the displayed box one device pixel per CSS
 * pixel. `boxCss` is the pet box in CSS pixels (square). Capped at the full
 * logical canvas resolution, so a huge pet keeps the old fixed quality.
 */
export function targetBufferSize(boxCss, dpr, canvas = LIVE2D_CANVAS) {
  const ratio = normalizeDpr(dpr)
  const css = clamp(numberOr(boxCss, 0), 0, canvas)
  return clamp(Math.ceil(css * ratio), 1, fullBufferSize(ratio, canvas))
}

/**
 * Stepped buffer size for a displayed box: start at the full buffer and halve
 * (rounded to whole pixels) while the next half still covers `targetBufferSize`.
 * The result is never below the target and never above the full buffer; it only
 * moves on a step boundary, so a drag does not re-allocate the buffer per frame.
 */
export function steppedBufferSize(boxCss, dpr, canvas = LIVE2D_CANVAS) {
  const needed = targetBufferSize(boxCss, dpr, canvas)
  let size = fullBufferSize(dpr, canvas)
  while (size > needed) {
    const half = Math.round(size / 2)
    if (half < needed || half >= size) break
    size = half
  }
  return size
}

/**
 * Renderer resolution for a wanted drawing-buffer edge: `bufferPx / canvas`.
 * PIXI keeps the screen in logical units and multiplies it by this value to
 * size the renderer view, so the logical 1200x1200 world never changes.
 */
export function bufferResolution(bufferPx, canvas = LIVE2D_CANVAS) {
  const logical = Math.max(1, numberOr(canvas, LIVE2D_CANVAS))
  const wanted = Number(bufferPx)
  const buffer = Math.max(1, Math.round(Number.isFinite(wanted) && wanted >= 0 ? wanted : logical))
  return buffer / logical
}

/**
 * Decide whether to move from `state.size` to `target` now.
 *
 * Growing is immediate (a sharper buffer is never wrong); shrinking waits
 * until the smaller target has been observed continuously for `holdMs` and
 * only fires when at least one step down is reached. A target at or above the
 * current size resets the timer, so a brief dip during a resize drag never
 * shrinks the buffer.
 *
 * @param {object} state `{ size, pendingSince }` carried between calls; size is
 *   the current drawing-buffer edge in device pixels
 * @param {number} target stepped size for the current box
 * @param {number} now timestamp in ms (performance.now)
 * @param {number} holdMs shrink hold time; 0 shrinks immediately
 * @returns {{size: number, pendingSince: number|null, changed: boolean}}
 */
export function resolveBufferStep(state, target, now, holdMs = 600) {
  const current = numberOr(state?.size, target)
  const wanted = numberOr(target, current)
  const since = Number.isFinite(state?.pendingSince) ? state.pendingSince : null
  if (wanted >= current) return { size: wanted, pendingSince: null, changed: wanted !== current }
  if (!(holdMs > 0)) return { size: wanted, pendingSince: null, changed: true }
  const started = since ?? now
  if (now - started >= holdMs) return { size: wanted, pendingSince: null, changed: true }
  return { size: current, pendingSince: started, changed: false }
}

/**
 * True when the feature should act: enabled in settings and a renderer exists.
 * Anything else (feature off, no app yet) restores/keeps the full buffer.
 */
export function dynamicResolutionEnabled(cfg, app) {
  return cfg?.live2d?.dynamicResolution !== false && !!app
}

/**
 * Put every loaded texture on explicit mipmapped linear filtering.
 *
 * PIXI 6 has no `minFilter`/`generateMipmaps` on a texture; it stores the
 * sampling choices on the BaseTexture as `mipmap` (MIPMAP_MODES) and
 * `scaleMode` (SCALE_MODES). Changing those bumps the internal dirty style id,
 * so the renderer re-applies the GL sampler (and builds mipmaps) on its next
 * bind. Returns how many BaseTextures were changed. Foreign shapes are skipped.
 *
 * @param {Array<object>} textures BaseTexture-like objects
 * @param {{linearScaleMode?: number, mipmapOn?: number}} modes the runtime enums
 */
export function applyTextureFiltering(textures, modes = {}) {
  const linearScaleMode = modes.linearScaleMode ?? 1
  const mipmapOn = modes.mipmapOn ?? 2
  let adjusted = 0
  for (const texture of textures ?? []) {
    try {
      if (!texture || typeof texture !== 'object') continue
      let touched = false
      if (texture.scaleMode !== linearScaleMode) { texture.scaleMode = linearScaleMode; touched = true }
      if (texture.mipmap !== mipmapOn) { texture.mipmap = mipmapOn; touched = true }
      if (touched) adjusted++
    } catch { /* a read-only texture keeps its own sampling */ }
  }
  return adjusted
}
