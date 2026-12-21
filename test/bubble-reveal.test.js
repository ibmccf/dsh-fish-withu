import assert from 'node:assert/strict'
import test from 'node:test'
import { createBubbleReveal, subtitleSteps } from '../assets/bubble-reveal.js'

const model = (plain, charMs = 100) => {
  const steps = [...plain].map((_, index) => ({ at: (index + 1) * charMs, index: index + 1 }))
  return { plain, steps, duration: steps.length * charMs }
}

test('subtitle timings stretch the reveal onto the audio, offset by the speech start', () => {
  const base = model('你好世界')
  const applied = subtitleSteps(base, [['你好', 1000, 1400], ['世界', 1400, 1800]], 500)
  assert.deepEqual(applied.steps.map(step => step.at), [1500, 1700, 1900, 2100])
  assert.equal(applied.duration, 2100)
  // The estimated model is left alone; the caller swaps the applied steps in.
  assert.deepEqual(base.steps.map(step => step.at), [100, 200, 300, 400])
})

test('subtitle timings never move a character earlier than planned', () => {
  const applied = subtitleSteps(model('你好世界'), [['你好世界', 0, 120]], 0)
  assert.deepEqual(applied.steps.map(step => step.at), [100, 200, 300, 400])
  assert.equal(applied.duration, 400)
})

test('punctuation the subtitles omit still lands on the next word', () => {
  const applied = subtitleSteps(model('你好，世界', 100), [['你好', 1000, 1400], ['世界', 1400, 1800]], 0)
  assert.ok(applied)
  const ats = applied.steps.map(step => step.at)
  assert.deepEqual(ats, [...ats].sort((a, b) => a - b), 'steps stay monotone')
  assert.equal(ats.at(-1), 1600)
})

test('words that are not this line are not applied', () => {
  assert.equal(subtitleSteps(model('你好世界'), [['完全无关', 0, 100]], 0), null)
  assert.equal(subtitleSteps(model('你好世界'), [], 0), null)
  assert.equal(subtitleSteps(model('你好世界'), null, 0), null)
  assert.equal(subtitleSteps(null, [['你好', 0, 100]], 0), null)
})

test('a reveal fed the applied steps shows the stretched text', () => {
  const line = model('你好世界')
  const applied = subtitleSteps(line, [['你好', 1000, 1400], ['世界', 1400, 1800]], 500)
  line.steps = applied.steps
  line.duration = applied.duration
  const shownAt = (m, elapsed) => m.steps.reduce((count, step) => (step.at <= elapsed ? step.index : count), 0)
  const reveal = createBubbleReveal({ model: line, cues: [], shownAt, started: 0 })
  assert.equal(reveal.frame(1499).text, '')
  assert.equal(reveal.frame(1500).text, '你')
  assert.equal(reveal.frame(1900).text, '你好世')
  assert.equal(reveal.frame(2100).text, '你好世界')
})
