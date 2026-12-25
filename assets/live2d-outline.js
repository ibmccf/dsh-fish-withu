/* Solid-colour silhouette outline helper for the Live2D model, minus the DOM.
 *
 * The renderer keeps a fixed logical coordinate space (1200x1200) whose backing
 * buffer scales with `renderer.resolution` and whose CSS box scales with the
 * window. These helpers normalise the saved settings, convert hex colours for
 * WebGL uniforms, map CSS pixel width to logical canvas units (so dynamic
 * resolution never changes the apparent outline thickness), and build the
 * fragment shader source for a premultiplied-alpha PIXI.Filter. */

export const DEFAULT_OUTLINE_COLOR = '#ffffff'
export const DEFAULT_OUTLINE_WIDTH = 2
export const OUTLINE_WIDTH_MIN = 0
export const OUTLINE_WIDTH_MAX = 12

const clamp = (value, min, max) => Math.min(max, Math.max(min, value))

const numberOr = (value, fallback) => {
  const number = Number(value)
  return Number.isFinite(number) ? number : fallback
}

/**
 * Parse a 3- or 6-digit hex colour string into canonical `#rrggbb` and
 * normalised `[r, g, b]` floats (0–1). Invalid input falls back cleanly.
 */
export function parseHexColor(value, fallback = DEFAULT_OUTLINE_COLOR) {
  const normalize = raw => {
    if (typeof raw !== 'string') return null
    const trimmed = raw.trim()
    const match = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(trimmed)
    if (!match) return null
    const digits = match[1].length === 3
      ? match[1].split('').map(ch => ch + ch).join('')
      : match[1]
    return `#${digits.toLowerCase()}`
  }
  const hex = normalize(value) || normalize(fallback) || DEFAULT_OUTLINE_COLOR
  return {
    hex,
    rgb: [
      parseInt(hex.slice(1, 3), 16) / 255,
      parseInt(hex.slice(3, 5), 16) / 255,
      parseInt(hex.slice(5, 7), 16) / 255,
    ],
  }
}

/** Saved Live2D outline settings with every field defaulted and in range. */
export function normalizeOutlineStyle(live2dCfg) {
  const cfg = live2dCfg && typeof live2dCfg === 'object' ? live2dCfg : {}
  const width = clamp(numberOr(cfg.outlineWidth, DEFAULT_OUTLINE_WIDTH), OUTLINE_WIDTH_MIN, OUTLINE_WIDTH_MAX)
  const { hex, rgb } = parseHexColor(cfg.outlineColor, DEFAULT_OUTLINE_COLOR)
  return {
    enabled: cfg.outlineEnabled === true,
    width,
    color: hex,
    rgb,
  }
}

/** True when an outline pass should actually run. */
export function outlineActive(style) {
  return !!style && style.enabled === true && Number(style.width) > 0
}

/**
 * Convert a desired outline thickness in displayed CSS pixels to logical
 * canvas units (`1200x1200`). Dividing by `inputSize.xy` in the shader then
 * keeps the outline the same CSS width regardless of `dynamicResolution`.
 */
export function outlineLogicalWidth(widthCssPx, boxCssPx, canvasLogical = 1200) {
  const width = clamp(numberOr(widthCssPx, 0), OUTLINE_WIDTH_MIN, OUTLINE_WIDTH_MAX)
  if (!(width > 0)) return 0
  const box = Math.max(1, numberOr(boxCssPx, canvasLogical))
  const canvas = Math.max(1, numberOr(canvasLogical, 1200))
  return (width * canvas) / box
}

/**
 * Padding (in logical canvas units) to reserve around the fitted model so a
 * thick outline is not clipped by the canvas edge. Capped to 25% of the box.
 */
export function outlineFitPadding(style, boxCssPx, canvasLogical = 1200) {
  if (!outlineActive(style)) return 0
  const canvas = Math.max(1, numberOr(canvasLogical, 1200))
  const pad = Math.ceil(outlineLogicalWidth(style.width, boxCssPx, canvas)) + 6
  return clamp(pad, 0, Math.round(canvas * 0.25))
}

/**
 * Fragment shader for a pure solid-colour silhouette outline using premultiplied
 * alpha compositing (16 outer + 8 inner circular taps).
 */
export const OUTLINE_FRAGMENT_SHADER = `
precision highp float;
varying vec2 vTextureCoord;
uniform sampler2D uSampler;
uniform vec4 inputSize;
uniform vec4 inputClamp;
uniform vec3 uColor;
uniform float uThickness;

float sampleAlpha(vec2 offset) {
  vec2 uv = clamp(vTextureCoord + offset, inputClamp.xy, inputClamp.zw);
  return texture2D(uSampler, uv).a;
}

void main(void) {
  vec4 src = texture2D(uSampler, vTextureCoord);
  if (uThickness <= 0.0) {
    gl_FragColor = src;
    return;
  }
  vec2 stepUv = vec2(uThickness) * inputSize.zw;
  float maxA = src.a;
  // 32 outer taps at full radius keep sharp hair tips completely smooth.
  for (int i = 0; i < 32; i++) {
    float angle = float(i) * 0.19634954084936207;
    maxA = max(maxA, sampleAlpha(vec2(cos(angle), sin(angle)) * stepUv));
  }
  // 12 inner taps at half radius prevent hollow gaps on thin strands at large widths.
  vec2 innerUv = stepUv * 0.5;
  for (int j = 0; j < 12; j++) {
    float angle = float(j) * 0.5235987755982988;
    maxA = max(maxA, sampleAlpha(vec2(cos(angle), sin(angle)) * innerUv));
  }
  // Composite the original premultiplied sprite over the solid outline colour.
  vec4 outline = vec4(uColor * maxA, maxA);
  gl_FragColor = src + outline * (1.0 - src.a);
}
`
