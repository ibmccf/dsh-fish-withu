/* The "思考中...." wave's appearance, minus the DOM: clamp the saved style, size the
 * auto font, and build the halo (描边) shadow. pet.js applies the results inline; the
 * CSS defaults in pet.css cover the moments before a config arrives. */

const clamp = (value, min, max) => Math.min(max, Math.max(min, value))

const numberOr = (value, fallback) => {
  const number = Number(value)
  return Number.isFinite(number) ? number : fallback
}

const textOrEmpty = value => (typeof value === 'string' ? value.trim() : '')

/** Saved thinking style with every field answered and in range. */
export function normalizeThinkingStyle(value) {
  const style = value && typeof value === 'object' ? value : {}
  return {
    // Empty keeps the localized default; the page owns that fallback so a custom
    // string is used in every language.
    text: textOrEmpty(style.text),
    permissionText: textOrEmpty(style.permissionText),
    anchor: clamp(numberOr(style.anchor, 0.42), -0.5, 1.5),
    offsetX: clamp(numberOr(style.offsetX, 0), -400, 400),
    offsetY: clamp(numberOr(style.offsetY, 0), -400, 400),
    // 0 means "scale with the pet box"; anything above is a fixed pixel size.
    fontSize: clamp(numberOr(style.fontSize, 0), 0, 64),
    fontFamily: textOrEmpty(style.fontFamily),
    color: textOrEmpty(style.color),
    outlineWidth: clamp(numberOr(style.outlineWidth, 3), 0, 12),
    outlineColor: textOrEmpty(style.outlineColor),
  }
}

/** Fixed size when set, otherwise the pet-box-relative auto size. */
export function thinkingFontSize(style, wrapWidth) {
  const fixed = numberOr(style?.fontSize, 0)
  if (fixed > 0) return clamp(fixed, 1, 64)
  return Math.round(clamp((Number(wrapWidth) || 0) * 0.052, 11, 44) * 100) / 100
}

/**
 * The halo that keeps the wave readable over the model: a soft blur plus a tight
 * ring at a third of its width. Width 0 is no outline at all, and an empty colour
 * follows the bubble colour so it tracks the theme.
 */
export function thinkingTextShadow(style) {
  const width = clamp(numberOr(style?.outlineWidth, 3), 0, 12)
  if (!(width > 0)) return 'none'
  const color = textOrEmpty(style?.outlineColor) || 'var(--bubble)'
  const o = Math.max(1, width / 3)
  const r = n => Math.round(n * 10) / 10
  const ring = [
    `${r(o)}px ${r(o)}px`, `-${r(o)}px ${r(o)}px`, `${r(o)}px -${r(o)}px`, `-${r(o)}px -${r(o)}px`,
    `${r(o)}px 0`, `-${r(o)}px 0`, `0 ${r(o)}px`, `0 -${r(o)}px`,
  ].map(offset => `${offset} 0 ${color}`)
  return [`0 0 ${r(width)}px ${color}`, `0 0 ${r(width)}px ${color}`, ...ring].join(', ')
}
