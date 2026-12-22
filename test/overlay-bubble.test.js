import assert from 'node:assert/strict'
import test from 'node:test'
import { OVERLAY_BUBBLE_MAX_CHARS, overlayBubbleFrom } from '../lib/overlay-bubble.js'

test('a visible speech bubble keeps its text and kind', () => {
  assert.deepEqual(overlayBubbleFrom({ kind: 'speech', text: '你好呀', visible: true, wave: false }),
    { kind: 'speech', text: '你好呀', visible: true, wave: false })
})

test('a voice bubble keeps the wave flag and kind', () => {
  assert.deepEqual(overlayBubbleFrom({ kind: 'voice', text: '在听…', visible: true, wave: true }),
    { kind: 'voice', text: '在听…', visible: true, wave: true })
})

test('hiding or empty text clears the text and marks it not visible', () => {
  assert.deepEqual(overlayBubbleFrom({ kind: 'speech', text: '你好', visible: false }),
    { kind: 'speech', text: '', visible: false, wave: false })
  assert.deepEqual(overlayBubbleFrom({ kind: 'voice', text: '', visible: true }),
    { kind: 'voice', text: '', visible: false, wave: false })
  assert.deepEqual(overlayBubbleFrom({ kind: 'voice', text: null, visible: true }),
    { kind: 'voice', text: '', visible: false, wave: false })
})

test('missing or foreign shapes default to a hidden speech bubble', () => {
  assert.deepEqual(overlayBubbleFrom(undefined), { kind: 'speech', text: '', visible: false, wave: false })
  assert.deepEqual(overlayBubbleFrom({ kind: 'other', text: 42 }),
    { kind: 'speech', text: '', visible: false, wave: false })
})

test('text is capped so one report cannot grow without bound', () => {
  const long = '鱼'.repeat(OVERLAY_BUBBLE_MAX_CHARS + 50)
  const result = overlayBubbleFrom({ kind: 'speech', text: long, visible: true })
  assert.equal(result.text.length, OVERLAY_BUBBLE_MAX_CHARS)
  assert.equal(result.visible, true)
})
