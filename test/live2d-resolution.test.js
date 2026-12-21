import assert from 'node:assert/strict'
import test from 'node:test'
import {
  LIVE2D_CANVAS, applyTextureFiltering, dynamicResolutionEnabled, resolveBufferStep,
  steppedBufferSize, targetBufferSize,
} from '../assets/live2d-resolution.js'

test('target buffer covers the displayed box at device pixels, capped at the canvas', () => {
  assert.equal(targetBufferSize(480, 1), 480)
  assert.equal(targetBufferSize(480, 2), 960)
  assert.equal(targetBufferSize(480, 4), 1200, 'never above the logical canvas')
  assert.equal(targetBufferSize(120, 1), 120)
  assert.equal(targetBufferSize(0, 2), 1, 'degenerate box still yields a usable buffer')
  assert.equal(targetBufferSize('x', NaN), 1)
})

test('stepped buffer snaps to the halving ladder without undershooting', () => {
  // 480 css @1x -> 480; ladder 1200 -> 600 -> 300: 600 is the first step >= 480.
  assert.equal(steppedBufferSize(480, 1), 600)
  assert.equal(steppedBufferSize(480, 2), 1200, '960 needs the full canvas')
  assert.equal(steppedBufferSize(240, 1), 300)
  assert.equal(steppedBufferSize(240, 2), 600)
  assert.equal(steppedBufferSize(120, 1), 150)
  assert.equal(steppedBufferSize(1200, 1), 1200)
  // Any stepped size still covers at least 1 device pixel per CSS pixel.
  for (const box of [90, 120, 200, 333, 480, 777, 1200]) {
    for (const dpr of [1, 1.25, 1.5, 2, 3]) {
      assert.ok(steppedBufferSize(box, dpr) >= Math.ceil(box), `${box}@${dpr}`)
      assert.ok(steppedBufferSize(box, dpr) <= LIVE2D_CANVAS, `${box}@${dpr}`)
    }
  }
})

test('growing is immediate, shrinking waits out the hold', () => {
  const start = { size: 1200, pendingSince: null }
  const grown = resolveBufferStep(start, 1200, 1000, 600)
  assert.equal(grown.changed, false)

  const pending = resolveBufferStep(start, 600, 1000, 600)
  assert.deepEqual(pending, { size: 1200, pendingSince: 1000, changed: false })

  const still = resolveBufferStep(pending, 600, 1400, 600)
  assert.deepEqual(still, { size: 1200, pendingSince: 1000, changed: false })

  const fired = resolveBufferStep(still, 600, 1600, 600)
  assert.deepEqual(fired, { size: 600, pendingSince: null, changed: true })

  const back = resolveBufferStep(fired, 1200, 1700, 600)
  assert.deepEqual(back, { size: 1200, pendingSince: null, changed: true }, 'grow never waits')
})

test('a brief dip resets the shrink timer', () => {
  let step = { size: 1200, pendingSince: null }
  step = resolveBufferStep(step, 600, 1000, 600)
  assert.equal(step.pendingSince, 1000)
  // Box recovers mid-hold: timer resets, buffer stays.
  step = resolveBufferStep(step, 1200, 1200, 600)
  assert.equal(step.pendingSince, null)
  assert.equal(step.size, 1200)
  // A later dip starts a fresh hold instead of inheriting the old one.
  step = resolveBufferStep(step, 600, 2000, 600)
  assert.deepEqual(step, { size: 1200, pendingSince: 2000, changed: false })
})

test('zero hold shrinks immediately', () => {
  assert.deepEqual(resolveBufferStep({ size: 1200, pendingSince: null }, 300, 5000, 0),
    { size: 300, pendingSince: null, changed: true })
})

test('dynamic resolution follows the setting and renderer presence', () => {
  assert.equal(dynamicResolutionEnabled({ live2d: {} }, {}), true)
  assert.equal(dynamicResolutionEnabled({ live2d: { dynamicResolution: true } }, {}), true)
  assert.equal(dynamicResolutionEnabled({ live2d: { dynamicResolution: false } }, {}), false)
  assert.equal(dynamicResolutionEnabled({ live2d: { dynamicResolution: true } }, null), false)
  assert.equal(dynamicResolutionEnabled(undefined, {}), true)
})

test('texture filtering enables mipmaps and trilinear filtering, idempotently', () => {
  const texture = { minFilter: 'LINEAR', generateMipmaps: false, dirty: false }
  assert.equal(applyTextureFiltering([texture]), 1)
  assert.equal(texture.minFilter, 'LINEAR_MIPMAP_LINEAR')
  assert.equal(texture.generateMipmaps, true)
  assert.equal(texture.dirty, true)
  assert.equal(applyTextureFiltering([texture]), 0, 'already adjusted counts zero')

  const ready = { minFilter: 'LINEAR_MIPMAP_LINEAR', generateMipmaps: true }
  assert.equal(applyTextureFiltering([ready]), 0)

  // Foreign shapes are skipped, not crashed on.
  assert.equal(applyTextureFiltering([null, undefined, 42, 'x']), 0)
  assert.equal(applyTextureFiltering(undefined), 0)
  assert.equal(applyTextureFiltering([]), 0)
})
