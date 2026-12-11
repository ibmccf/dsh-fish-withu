import assert from 'node:assert/strict'
import test from 'node:test'
import { dropSpeechBatch, isBubbleLeadWindow, nextSpeechSegment, prepareSpeechBatch } from '../assets/bubble-queue.js'

const first = { text: 'A' }
const next = { text: 'B' }
const newest = { text: 'C', emotion: 'happy' }

test('protected interruption requests append behind the current bubble and earlier queued chunks', () => {
  const options = { preventInterrupt: true, busy: true }
  const waiting = [next]
  const batch = prepareSpeechBatch({ interrupt: true, chunks: [newest] }, options)
  if (batch.replace) waiting.length = 0
  waiting.push(...batch.chunks)
  assert.deepEqual([first, ...waiting], [first, next, newest])
  assert.equal(prepareSpeechBatch({ interrupt: true, chunks: [first] }, { ...options, busy: false }).replace, false)
})

test('disabling protection keeps explicit replacement and normal FIFO behavior', () => {
  const options = { preventInterrupt: false, busy: true }
  assert.equal(prepareSpeechBatch({ interrupt: true, chunks: [next] }, options).replace, true)
  assert.equal(prepareSpeechBatch({ chunks: [next] }, options).replace, false)
  assert.equal(prepareSpeechBatch({ interrupt: true, chunks: [null, { text: '' }] }, options).replace, false)
})

test('a time-sensitive listening cue is not replayed after a protected bubble', () => {
  const cue = { interrupt: true, listeningCue: true, chunks: [{ text: 'Listening' }] }
  assert.deepEqual(prepareSpeechBatch(cue, { preventInterrupt: true, busy: true }), { chunks: [], replace: false })
  assert.deepEqual(prepareSpeechBatch(cue, { preventInterrupt: true, busy: false }), { chunks: cue.chunks, replace: false })
  assert.equal(prepareSpeechBatch(cue, { preventInterrupt: false, busy: true }).replace, true)
})

test('skipping a message drops only its own segments', () => {
  const batch = {}
  const other = {}
  const waiting = [
    { batch, text: 'its second part' },
    { batch: {}, text: 'an older message' },
    { batch: other, text: 'a later message' },
    { batch, text: 'its last part' },
  ]
  assert.deepEqual(dropSpeechBatch(waiting, batch).map(chunk => chunk.text), ['an older message', 'a later message'])
  assert.deepEqual(waiting.map(chunk => chunk.text), ['its second part', 'an older message', 'a later message', 'its last part'])
  assert.deepEqual(dropSpeechBatch([], batch), [])
})

test('early visual handoff stays inside the same message', () => {
  const batch = {}
  const current = { batch, text: 'first' }
  const continuation = { batch, text: 'second' }
  assert.equal(nextSpeechSegment(current, continuation), continuation)
  assert.equal(nextSpeechSegment(current, { batch: {}, text: 'new message' }), null)
  assert.equal(nextSpeechSegment(current, undefined), null)
})

test('preview only in the requested audio window, after the old text is readable', () => {
  assert.equal(isBubbleLeadWindow(0.5, 2.5, 1.99, true), false)
  assert.equal(isBubbleLeadWindow(0.5, 2.5, 2, true), true)
  assert.equal(isBubbleLeadWindow(0.5, 2.5, 2.5, true), false)
  assert.equal(isBubbleLeadWindow(0, 2.5, 2.4, true), false)
  assert.equal(isBubbleLeadWindow(2, 0.7, 0.1, false), false)
  assert.equal(isBubbleLeadWindow(0.5, NaN, 2, true), false)
  assert.equal(isBubbleLeadWindow(0.5, Infinity, 2, true), false)
})
