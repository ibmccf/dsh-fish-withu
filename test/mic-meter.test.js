import assert from 'node:assert/strict'
import test from 'node:test'
import { createMicMeter, microphoneLevel } from '../assets/mic-meter.js'

function fixture() {
  let stopped = 0
  let closed = 0
  const track = Object.assign(new EventTarget(), { stop: () => { stopped++ } })
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] }
  const statuses = []
  const frames = new Map()
  let next = 0
  const options = {
    open: async () => stream,
    createContext: () => ({
      resume: async () => {}, close: async () => { closed++ },
      createAnalyser: () => ({ fftSize: 8, getFloatTimeDomainData: samples => samples.fill(0.1) }),
      createMediaStreamSource: () => ({ connect() {} }),
    }),
    update: (...args) => statuses.push(args),
    requestFrame: fn => { frames.set(++next, fn); return next },
    cancelFrame: id => frames.delete(id),
  }
  return { options, stream, track, frames, statuses, get stopped() { return stopped }, get closed() { return closed } }
}

test('microphone level maps silence to zero and gets louder with the signal', () => {
  assert.equal(microphoneLevel([0, 0]), 0)
  assert.equal(microphoneLevel([1, -1]), 1)
  assert.ok(microphoneLevel([0.1, -0.1]) > microphoneLevel([0.01, -0.01]))
})

test('meter releases resources on stop, device loss and startup failure', async () => {
  const f = fixture()
  const meter = createMicMeter(f.options)
  await meter.start()
  assert.equal(f.statuses.at(-1)[0], 'running')
  assert.ok(f.statuses.at(-1)[1] > 0)
  assert.equal(f.frames.size, 1)
  f.track.dispatchEvent(new Event('ended'))
  assert.deepEqual(f.statuses.at(-1), ['error', 0])
  assert.equal(f.stopped, 1)
  assert.equal(f.closed, 1)
  assert.equal(f.frames.size, 0)
  const denied = createMicMeter({ ...f.options, open: async () => { throw new Error('denied') } })
  await denied.start()
  assert.equal(denied.active, false)
  assert.deepEqual(f.statuses.at(-1), ['error', 0])
})

test('cancelling while permission is pending stops a late stream', async () => {
  const f = fixture()
  let allow
  const meter = createMicMeter({ ...f.options, open: () => new Promise(resolve => { allow = resolve }) })
  const start = meter.start()
  meter.stop()
  allow(f.stream)
  await start
  assert.equal(f.stopped, 1)
  assert.equal(f.closed, 0)
  assert.deepEqual(f.statuses.at(-1), ['idle', 0])
})
