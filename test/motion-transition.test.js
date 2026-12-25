import test from 'node:test'
import assert from 'node:assert/strict'
import {
  beginMotionTransition,
  clearMotionTransition,
  createMotionTransition,
  easeOutCubic,
  stepMotionTransition,
} from '../assets/motion-transition.js'

test('easeOutCubic starts at 0, ends at 1, and accelerates early', () => {
  assert.equal(easeOutCubic(0), 0)
  assert.equal(easeOutCubic(1), 1)
  assert.equal(easeOutCubic(-1), 0)
  assert.equal(easeOutCubic(2), 1)
  assert.ok(easeOutCubic(0.5) > 0.8)
})

test('stepMotionTransition eases static reset parameters cleanly back to target', () => {
  const state = createMotionTransition()
  const values = new Float32Array([1, 0])
  assert.equal(beginMotionTransition(state, values, 0.2), true)
  // Simulate resetPose snapping parameter 0 back to default 0
  values[0] = 0
  values[1] = 0
  // Halfway through transition
  assert.equal(stepMotionTransition(state, values, 0.1), true)
  assert.ok(values[0] > 0 && values[0] < 0.25, `expected eased mid value, got ${values[0]}`)
  // Next frame: nothing rewrote values[0], target stays 0 (no stall)
  stepMotionTransition(state, values, 0.05)
  assert.ok(values[0] > 0 && values[0] < 0.1)
  // Complete
  stepMotionTransition(state, values, 0.1)
  assert.equal(state.active, false)
  assert.equal(values[0], 0)
})

test('stepMotionTransition tracks live animated curve targets', () => {
  const state = createMotionTransition()
  const values = new Float32Array([0])
  beginMotionTransition(state, values, 0.2)
  // New motion moves target from 1.0 -> 2.0 on the second frame
  values[0] = 1
  stepMotionTransition(state, values, 0.05)
  const first = values[0]
  assert.ok(first > 0 && first < 1)
  values[0] = 2
  stepMotionTransition(state, values, 0.05)
  assert.ok(values[0] > first && values[0] < 2)
  stepMotionTransition(state, values, 0.2)
  assert.equal(values[0], 2)
  assert.equal(state.active, false)
})

test('beginMotionTransition mid-blend continues smoothly from visible pose', () => {
  const state = createMotionTransition()
  const values = new Float32Array([1])
  beginMotionTransition(state, values, 0.2)
  values[0] = 0
  stepMotionTransition(state, values, 0.05)
  const mid = values[0]
  // Interrupt and start a new transition toward 2
  beginMotionTransition(state, values, 0.2)
  values[0] = 2
  stepMotionTransition(state, values, 0.001)
  assert.ok(Math.abs(values[0] - mid) < 0.05)
  clearMotionTransition(state)
  assert.equal(state.active, false)
})

test('stepMotionTransition leaves skipMask physics parameters untouched', () => {
  const state = createMotionTransition()
  const values = new Float32Array([1, 0.25])
  const skip = new Uint8Array([0, 1])
  beginMotionTransition(state, values, 0.2)
  values[0] = 0
  values[1] = 0.75
  stepMotionTransition(state, values, 0.05, skip)
  assert.ok(values[0] > 0 && values[0] < 1)
  assert.equal(values[1], 0.75)
  stepMotionTransition(state, values, 0.2, skip)
  assert.equal(values[0], 0)
  assert.equal(values[1], 0.75)
})
