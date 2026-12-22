import assert from 'node:assert/strict'
import test from 'node:test'
import {
  LIVE2D_CANVAS, applyTextureFiltering, bufferResolution, dynamicResolutionEnabled, fullBufferSize,
  normalizeDpr, resolveBufferStep, steppedBufferSize, targetBufferSize,
} from '../assets/live2d-resolution.js'

test('device pixel ratio is clamped to a usable range', () => {
  assert.equal(normalizeDpr(undefined), 1)
  assert.equal(normalizeDpr(0), 1)
  assert.equal(normalizeDpr(-2), 1)
  assert.equal(normalizeDpr('1.75'), 1.75)
  assert.equal(normalizeDpr(1.25), 1.25)
  assert.equal(normalizeDpr(99), 4)
})

test('the full buffer is the logical canvas at device resolution', () => {
  assert.equal(fullBufferSize(1), 1200)
  assert.equal(fullBufferSize(1.75), 2100)
  assert.equal(fullBufferSize(4), 4800)
  assert.equal(fullBufferSize(2, 480), 960)
})

test('target buffer gives the displayed box one device pixel per CSS pixel', () => {
  assert.equal(targetBufferSize(480, 1), 480)
  assert.equal(targetBufferSize(480, 2), 960)
  assert.equal(targetBufferSize(480, 4), 1920, 'high DPR box may exceed the 1200 logical canvas')
  assert.equal(targetBufferSize(120, 1), 120)
  assert.equal(targetBufferSize(0, 2), 1, 'degenerate box still yields a usable buffer')
  assert.equal(targetBufferSize('x', NaN), 1)
  assert.equal(targetBufferSize(2000, 2), 2400, 'never above the full buffer')
  assert.equal(targetBufferSize(1200, 1.75), 2100)
})

test('stepped buffer halves from the full size, never below the target', () => {
  assert.equal(steppedBufferSize(480, 1), 600)
  assert.equal(steppedBufferSize(480, 2), 1200)
  assert.equal(steppedBufferSize(240, 1), 300)
  assert.equal(steppedBufferSize(240, 2), 600)
  assert.equal(steppedBufferSize(120, 1), 150)
  assert.equal(steppedBufferSize(1200, 1), 1200)
  assert.equal(steppedBufferSize(1200, 2), 2400, 'a large box keeps the old fixed quality')
  // The real running pet: 264 CSS px on a 1.75x display.
  assert.equal(steppedBufferSize(264, 1.75), 525)

  for (const box of [90, 120, 200, 264, 333, 480, 777, 1200]) {
    for (const dpr of [1, 1.25, 1.5, 1.75, 2, 3]) {
      const stepped = steppedBufferSize(box, dpr)
      assert.ok(stepped >= targetBufferSize(box, dpr), `${box}@${dpr} covers the box`)
      assert.ok(stepped <= fullBufferSize(dpr), `${box}@${dpr} stays within the full buffer`)
    }
  }
})

test('buffer resolution scales the drawing buffer without touching the logical canvas', () => {
  assert.equal(bufferResolution(600), 0.5)
  assert.equal(bufferResolution(2100), 1.75)
  assert.equal(bufferResolution(525), 525 / LIVE2D_CANVAS)
  assert.equal(Math.round(LIVE2D_CANVAS * bufferResolution(525)), 525)
  assert.equal(bufferResolution(0), 1 / LIVE2D_CANVAS)
  assert.equal(bufferResolution(300, 240), 1.25)
})

test('growing is immediate, shrinking waits out the hold', () => {
  const start = { size: 2100, pendingSince: null }
  const grown = resolveBufferStep(start, 2100, 1000, 600)
  assert.equal(grown.changed, false)

  const pending = resolveBufferStep(start, 525, 1000, 600)
  assert.deepEqual(pending, { size: 2100, pendingSince: 1000, changed: false })

  const still = resolveBufferStep(pending, 525, 1400, 600)
  assert.deepEqual(still, { size: 2100, pendingSince: 1000, changed: false })

  const fired = resolveBufferStep(still, 525, 1600, 600)
  assert.deepEqual(fired, { size: 525, pendingSince: null, changed: true })

  const back = resolveBufferStep(fired, 2100, 1700, 600)
  assert.deepEqual(back, { size: 2100, pendingSince: null, changed: true }, 'grow never waits')
})

test('a brief dip resets the shrink timer', () => {
  let step = { size: 2100, pendingSince: null }
  step = resolveBufferStep(step, 525, 1000, 600)
  assert.equal(step.pendingSince, 1000)
  // Box recovers mid-hold: timer resets, buffer stays.
  step = resolveBufferStep(step, 2100, 1200, 600)
  assert.equal(step.pendingSince, null)
  assert.equal(step.size, 2100)
  // A later dip starts a fresh hold instead of inheriting the old one.
  step = resolveBufferStep(step, 525, 2000, 600)
  assert.deepEqual(step, { size: 2100, pendingSince: 2000, changed: false })
})

test('zero hold shrinks immediately', () => {
  assert.deepEqual(resolveBufferStep({ size: 2100, pendingSince: null }, 525, 5000, 0),
    { size: 525, pendingSince: null, changed: true })
})

test('dynamic resolution follows the setting and renderer presence', () => {
  assert.equal(dynamicResolutionEnabled({ live2d: {} }, {}), true)
  assert.equal(dynamicResolutionEnabled({ live2d: { dynamicResolution: true } }, {}), true)
  assert.equal(dynamicResolutionEnabled({ live2d: { dynamicResolution: false } }, {}), false)
  assert.equal(dynamicResolutionEnabled({ live2d: { dynamicResolution: true } }, null), false)
  assert.equal(dynamicResolutionEnabled(undefined, {}), true)
})

test('texture filtering uses PIXI 6 base-texture fields and is idempotent', () => {
  const texture = { scaleMode: 1, mipmap: 1 } // PIXI defaults: LINEAR scale, POW2 mipmaps
  assert.equal(applyTextureFiltering([texture], { linearScaleMode: 1, mipmapOn: 2 }), 1)
  assert.equal(texture.mipmap, 2, 'MIPMAP_MODES.ON, also for non-power-of-two textures')
  assert.equal(texture.scaleMode, 1)
  assert.equal(applyTextureFiltering([texture], { linearScaleMode: 1, mipmapOn: 2 }), 0, 'already adjusted counts zero')

  const nearest = { scaleMode: 0, mipmap: 0 }
  assert.equal(applyTextureFiltering([nearest]), 1)
  assert.equal(nearest.scaleMode, 1)
  assert.equal(nearest.mipmap, 2)

  // Foreign/read-only shapes are skipped, not crashed on.
  assert.equal(applyTextureFiltering([null, undefined, 42, 'x']), 0)
  assert.equal(applyTextureFiltering([Object.freeze({ scaleMode: 0, mipmap: 0 })]), 0)
  assert.equal(applyTextureFiltering(undefined), 0)
  assert.equal(applyTextureFiltering([]), 0)
})
