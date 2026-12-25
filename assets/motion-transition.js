/* Smooth parameter crossfade between Live2D motions and preset actions.
 *
 * Works even when `.motion3.json` clips declare `FadeInTime: 0` or when
 * `stopAllMotions()` / `resetPose()` clears the previous pose before playing
 * the next one. Tracks per-parameter `lastWritten` so both continuously
 * animated curves and one-shot reset parameters ease cleanly to their true
 * target without drift or snap-back. */

export const DEFAULT_TRANSITION_SECONDS = 0.25

const EPSILON = 1e-4

/** Cubic ease-out: quick initial response with a soft settle. */
export function easeOutCubic(progress) {
  const p = progress < 0 ? 0 : progress > 1 ? 1 : progress
  return 1 - (1 - p) ** 3
}

/** Create a reusable transition state container (zero allocations per frame). */
export function createMotionTransition() {
  return {
    active: false,
    elapsed: 0,
    duration: DEFAULT_TRANSITION_SECONDS,
    count: 0,
    from: null,
    targets: null,
    lastWritten: null,
    initialized: false,
  }
}

/** Reset transition state (e.g. when the model is unloaded or feature toggled off). */
export function clearMotionTransition(state) {
  if (!state) return
  state.active = false
  state.elapsed = 0
  state.initialized = false
}

/**
 * Snapshot the currently rendered parameter values as the transition start.
 * Calling this mid-transition seamlessly starts the next blend from the
 * currently visible pose.
 */
export function beginMotionTransition(state, values, duration = DEFAULT_TRANSITION_SECONDS) {
  if (!state || !values || !(values.length > 0)) return false
  const count = values.length
  if (!state.from || state.from.length !== count) {
    state.from = new Float32Array(count)
    state.targets = new Float32Array(count)
    state.lastWritten = new Float32Array(count)
    state.count = count
  }
  state.from.set(values)
  state.targets.set(values)
  state.lastWritten.set(values)
  state.elapsed = 0
  state.duration = Number.isFinite(duration) && duration > 0 ? duration : DEFAULT_TRANSITION_SECONDS
  state.initialized = false
  state.active = true
  return true
}

/**
 * Advance the active transition in place on `values` (`core._model.parameters.values`).
 * Returns `true` if any value was modified.
 */
export function stepMotionTransition(state, values, dt, skipMask) {
  if (!state || !state.active || !values || values.length !== state.count) return false
  const step = Number.isFinite(dt) && dt > 0 ? dt : 0
  state.elapsed += step
  const progress = state.duration > 0 ? Math.min(1, state.elapsed / state.duration) : 1
  const weight = easeOutCubic(progress)
  const { from, targets, lastWritten, count } = state
  const useSkip = skipMask && skipMask.length === count
  let changed = false

  if (!state.initialized) {
    // First frame after reset/motion start: capture whatever the new pose wrote as the initial target.
    for (let i = 0; i < count; i++) targets[i] = values[i]
    state.initialized = true
  } else {
    // Subsequent frames: any parameter modified externally since last write gets its live target updated.
    for (let i = 0; i < count; i++) {
      if (useSkip && skipMask[i]) continue
      if (Math.abs(values[i] - lastWritten[i]) > EPSILON) targets[i] = values[i]
    }
  }

  if (progress >= 1) {
    for (let i = 0; i < count; i++) {
      if (useSkip && skipMask[i]) continue
      if (Math.abs(values[i] - targets[i]) > EPSILON) {
        values[i] = targets[i]
        changed = true
      }
      lastWritten[i] = targets[i]
    }
    state.active = false
    state.initialized = false
    return changed
  }

  for (let i = 0; i < count; i++) {
    if (useSkip && skipMask[i]) continue
    const start = from[i]
    const target = targets[i]
    if (Math.abs(target - start) <= EPSILON) {
      lastWritten[i] = values[i]
      continue
    }
    const next = start + (target - start) * weight
    values[i] = next
    lastWritten[i] = next
    changed = true
  }
  return changed
}
