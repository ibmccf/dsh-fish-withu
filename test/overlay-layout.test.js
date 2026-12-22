import assert from 'node:assert/strict'
import test from 'node:test'
import { OVERLAY_MIN_BOX, OVERLAY_PET_FRACTION, overlayPetBox } from '../assets/overlay-layout.js'

test('the overlay pet box takes a share of the shorter side of the browser source', () => {
  assert.equal(overlayPetBox(800, 800), Math.round(800 * OVERLAY_PET_FRACTION))
  assert.equal(overlayPetBox(1920, 1080), Math.round(1080 * OVERLAY_PET_FRACTION))
  assert.equal(overlayPetBox(400, 900), Math.round(400 * OVERLAY_PET_FRACTION))
  assert.equal(overlayPetBox(500, 500), 430)
})

test('a tiny or missing source size still yields the desktop floor', () => {
  assert.equal(overlayPetBox(50, 50), OVERLAY_MIN_BOX)
  assert.equal(overlayPetBox(0, 0), OVERLAY_MIN_BOX)
  assert.equal(overlayPetBox(undefined, 800), OVERLAY_MIN_BOX)
  assert.equal(overlayPetBox('x', 'y'), OVERLAY_MIN_BOX)
})

test('the result is a whole number of CSS pixels', () => {
  const value = overlayPetBox(601, 601)
  assert.equal(Number.isInteger(value), true)
  assert.ok(value >= OVERLAY_MIN_BOX)
})
