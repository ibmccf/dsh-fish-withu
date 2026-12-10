import assert from 'node:assert/strict'
import test from 'node:test'
import { createRestartRequest } from '../lib/restart.js'

function harness(restart) {
  let queued
  const errors = []
  const controller = createRestartRequest({
    restart, onError: error => errors.push(error),
    schedule: fn => { queued = fn; return 1 },
    cancel: () => { queued = undefined },
  })
  return { controller, errors, run: async () => { const fn = queued; queued = undefined; await fn?.() } }
}

test('restart acknowledges before lifecycle work and coalesces duplicate clicks', async () => {
  let starts = 0
  const { controller, run } = harness(() => { starts++ })
  assert.deepEqual(controller.request(), { ok: true })
  assert.deepEqual(controller.request(), { ok: true, alreadyRequested: true })
  assert.equal(starts, 0)
  await run()
  assert.equal(starts, 1)
})

test('unloading cancels a pending restart; failed restart can be requested again', async () => {
  let calls = 0
  const { controller, errors, run } = harness(() => { calls++; throw new Error('failed') })
  controller.request()
  controller.dispose()
  await run()
  assert.equal(calls, 0)
  controller.request()
  await run()
  assert.equal(errors[0].message, 'failed')
  assert.deepEqual(controller.request(), { ok: true })
})

test('unsupported hosts reject instead of claiming the plugin restarted', () => {
  const { controller } = harness(null)
  assert.throws(() => controller.request(), /does not support/)
})
