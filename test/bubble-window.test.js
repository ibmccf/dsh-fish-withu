import assert from 'node:assert/strict'
import test from 'node:test'
import {
  BUBBLE_HEADROOM_FRACTION,
  bubbleHeadroom,
  clampBubbleTop,
  headroomScaleMax,
  inWindowBubblePlacement,
  speechTailLeft,
  windowSizeForBox,
} from '../assets/bubble-window.js'

test('headroom is 30% of the model box, bounded', () => {
  assert.equal(BUBBLE_HEADROOM_FRACTION, 0.3)
  assert.equal(bubbleHeadroom(480), 144)
  assert.equal(bubbleHeadroom(120), 48)
  assert.equal(bubbleHeadroom(2000), 320)
})

test('window height grows by the strip only in in-window mode', () => {
  assert.deepEqual(windowSizeForBox(480, false), { w: 480, h: 480 })
  assert.deepEqual(windowSizeForBox(480, true), { w: 480, h: 624 })
})

test('the scale ceiling reserves room for the strip', () => {
  assert.equal(headroomScaleMax(800, false), 800)
  assert.equal(headroomScaleMax(1040, true), 800)
  assert.equal(headroomScaleMax(0, true), 0)
})

test('speech placement sits above the model anchor and may cover it when long', () => {
  const box = { left: 10, top: 144, width: 460, height: 460 }
  const short = inWindowBubblePlacement({ box, anchor: 0, width: 200, height: 60 })
  assert.deepEqual(short, { left: 140, top: 80, above: true })
  const long = inWindowBubblePlacement({ box, anchor: 0, width: 200, height: 300 })
  assert.equal(long.top, -160)
  assert.equal(clampBubbleTop(long.top, 300, 604), 0)
})

test('voice placement is centred on the chest anchor', () => {
  const box = { left: 10, top: 144, width: 460, height: 460 }
  const placed = inWindowBubblePlacement({ box, anchor: 0.64, offsetX: 10, width: 180, height: 50 })
  assert.equal(placed.above, false)
  assert.equal(placed.left, 160)
  assert.equal(Math.round(placed.top), 413)
})

test('clampBubbleTop keeps the bubble inside short windows', () => {
  assert.equal(clampBubbleTop(-20, 50, 400), 0)
  assert.equal(clampBubbleTop(390, 50, 400), 350)
  assert.equal(clampBubbleTop(600, 700, 400), 0)
})

test('speech tail is centred on the model but never leaves the card bottom', () => {
  assert.equal(speechTailLeft({ cardLeft: 100, cardWidth: 200, modelCentre: 240 }), 234)
  // Model far to the left: tail stays inset inside the card.
  assert.equal(speechTailLeft({ cardLeft: 100, cardWidth: 200, modelCentre: 0 }), 108)
  // Model far to the right: same clamp on the other side.
  assert.equal(speechTailLeft({ cardLeft: 100, cardWidth: 200, modelCentre: 900 }), 280)
})
