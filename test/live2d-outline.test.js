import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_OUTLINE_COLOR,
  DEFAULT_OUTLINE_WIDTH,
  OUTLINE_FRAGMENT_SHADER,
  normalizeOutlineStyle,
  outlineActive,
  outlineFitPadding,
  outlineLogicalWidth,
  parseHexColor,
} from '../assets/live2d-outline.js'

test('parseHexColor accepts 3- and 6-digit hex strings and falls back on invalid input', () => {
  assert.deepEqual(parseHexColor('#fff'), { hex: '#ffffff', rgb: [1, 1, 1] })
  assert.deepEqual(parseHexColor('000000'), { hex: '#000000', rgb: [0, 0, 0] })
  const pink = parseHexColor('  #FF0080 ')
  assert.equal(pink.hex, '#ff0080')
  assert.equal(pink.rgb[0], 1)
  assert.equal(pink.rgb[1], 0)
  assert.ok(Math.abs(pink.rgb[2] - 128 / 255) < 1e-6)
  assert.equal(parseHexColor('not-a-color').hex, DEFAULT_OUTLINE_COLOR)
  assert.equal(parseHexColor('', '#123456').hex, '#123456')
})

test('normalizeOutlineStyle defaults off and clamps width to 0..12', () => {
  const def = normalizeOutlineStyle()
  assert.equal(def.enabled, false)
  assert.equal(def.width, DEFAULT_OUTLINE_WIDTH)
  assert.equal(def.color, DEFAULT_OUTLINE_COLOR)

  const clamped = normalizeOutlineStyle({ outlineEnabled: true, outlineWidth: 99, outlineColor: '#f00' })
  assert.equal(clamped.enabled, true)
  assert.equal(clamped.width, 12)
  assert.equal(clamped.color, '#ff0000')
  assert.deepEqual(clamped.rgb, [1, 0, 0])

  const neg = normalizeOutlineStyle({ outlineEnabled: true, outlineWidth: -3 })
  assert.equal(neg.width, 0)
  assert.equal(outlineActive(neg), false)
  assert.equal(outlineActive(clamped), true)
})

test('outlineLogicalWidth maps CSS pixels to logical canvas units independent of DPR', () => {
  assert.equal(outlineLogicalWidth(0, 264, 1200), 0)
  const logical = outlineLogicalWidth(3, 300, 1200)
  assert.equal(logical, 12)
  assert.equal(outlineLogicalWidth(3, 600, 1200), 6)
})

test('outlineFitPadding reserves room only when active and caps at 25%', () => {
  assert.equal(outlineFitPadding({ enabled: false, width: 8 }, 264, 1200), 0)
  assert.equal(outlineFitPadding({ enabled: true, width: 0 }, 264, 1200), 0)
  assert.equal(outlineFitPadding({ enabled: true, width: 3 }, 300, 1200), 18)
  assert.equal(outlineFitPadding({ enabled: true, width: 12 }, 30, 1200), 300)
})

test('OUTLINE_FRAGMENT_SHADER declares required uniforms and premultiplied composite', () => {
  assert.match(OUTLINE_FRAGMENT_SHADER, /uniform vec3 uColor;/)
  assert.match(OUTLINE_FRAGMENT_SHADER, /uniform float uThickness;/)
  assert.match(OUTLINE_FRAGMENT_SHADER, /inputClamp/)
  assert.match(OUTLINE_FRAGMENT_SHADER, /src \+ outline \* \(1\.0 - src\.a\)/)
})
