import assert from 'node:assert/strict'
import test from 'node:test'
import { normalizeThinkingStyle, thinkingFontSize, thinkingTextShadow } from '../assets/thinking-style.js'

test('missing style falls back to the panel defaults', () => {
  const expected = {
    text: '', permissionText: '', anchor: 0.42, offsetX: 0, offsetY: 0, fontSize: 0,
    fontFamily: '', color: '', outlineWidth: 3, outlineColor: '',
  }
  assert.deepEqual(normalizeThinkingStyle(undefined), expected)
  assert.deepEqual(normalizeThinkingStyle(null), expected)
  assert.deepEqual(normalizeThinkingStyle({ anchor: 'x', offsetX: NaN }), expected)
})

test('style values clamp to their panel ranges', () => {
  const style = normalizeThinkingStyle({
    anchor: 9, offsetX: -9999, offsetY: 9999, fontSize: 500, outlineWidth: 99,
    fontFamily: '  KaiTi ', color: 42, outlineColor: null,
  })
  assert.equal(style.anchor, 1.5)
  assert.equal(style.offsetX, -400)
  assert.equal(style.offsetY, 400)
  assert.equal(style.fontSize, 64)
  assert.equal(style.outlineWidth, 12)
  assert.equal(style.fontFamily, 'KaiTi')
  assert.equal(style.color, '')
  assert.equal(style.outlineColor, '')
})

test('custom thinking text passes through trimmed, non-strings become empty', () => {
  assert.equal(normalizeThinkingStyle({ text: ' 在想… ' }).text, '在想…')
  assert.equal(normalizeThinkingStyle({ text: 42 }).text, '')
  assert.equal(normalizeThinkingStyle({ text: '   ' }).text, '', 'blank keeps the localized default')
  assert.equal(normalizeThinkingStyle({ permissionText: ' !!等你批准!! ' }).permissionText, '!!等你批准!!')
  assert.equal(normalizeThinkingStyle({ permissionText: null }).permissionText, '')
})

test('auto font size scales with the pet box, fixed size passes through', () => {
  assert.equal(thinkingFontSize({ fontSize: 0 }, 480), 24.96)
  assert.equal(thinkingFontSize({ fontSize: 0 }, 120), 11, 'never below the legible floor')
  assert.equal(thinkingFontSize({ fontSize: 0 }, 4000), 44, 'never above the ceiling')
  assert.equal(thinkingFontSize({ fontSize: 18 }, 480), 18)
  assert.equal(thinkingFontSize({ fontSize: 18 }, 120), 18, 'fixed ignores the box')
  assert.equal(thinkingFontSize(undefined, 480), 24.96)
})

test('outline shadow builds a halo, width zero removes it', () => {
  const halo = thinkingTextShadow({ outlineWidth: 3, outlineColor: '' })
  assert.ok(halo.startsWith('0 0 3px var(--bubble), 0 0 3px var(--bubble), '), halo)
  assert.ok(halo.includes('1px 1px 0 var(--bubble)'), halo)
  assert.ok(halo.includes('0 -1px 0 var(--bubble)'), halo)
  assert.equal(thinkingTextShadow({ outlineWidth: 0 }), 'none')
  assert.equal(thinkingTextShadow({ outlineWidth: -2 }), 'none')
  const custom = thinkingTextShadow({ outlineWidth: 6, outlineColor: '#fff' })
  assert.ok(custom.startsWith('0 0 6px #fff'), custom)
  assert.ok(custom.includes('2px 0 0 #fff'), custom)
  // A width the panel cannot produce still stays inside the schema range.
  assert.ok(thinkingTextShadow({ outlineWidth: 99 }).startsWith('0 0 12px '), 'clamped to 12px')
})
