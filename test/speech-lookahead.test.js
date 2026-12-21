import assert from 'node:assert/strict'
import test from 'node:test'
import { createSpeechLookahead } from '../assets/speech-lookahead.js'
import { createBubbleReveal } from '../assets/bubble-reveal.js'

const chunk = { text: 'next' }

test('next audio starts preparing before handoff and is consumed without synthesizing twice', async () => {
  const calls = []
  const queue = createSpeechLookahead(async part => { calls.push(part); return 'clip' })
  queue.prime(chunk, 'voice')
  await Promise.resolve()
  assert.deepEqual(calls, [chunk])
  assert.equal(await queue.take(chunk, 'voice'), 'clip')
  assert.equal(await queue.take(chunk, 'voice'), null)
  assert.deepEqual(calls, [chunk])
})

test('clear, voice changes and abandoned playback cancel stale work', async () => {
  const calls = []
  const queue = createSpeechLookahead((_part, signal) => {
    calls.push(signal)
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
  })
  queue.prime(chunk, 'old voice')
  await Promise.resolve()
  assert.equal(await queue.take(chunk, 'new voice'), null)
  assert.equal(calls[0].aborted, true)
  queue.prime(chunk, 'voice')
  await Promise.resolve()
  const current = new AbortController()
  const requested = queue.take(chunk, 'voice', current.signal)
  current.abort()
  assert.equal(await requested, null)
  assert.equal(calls[1].aborted, true)
  queue.prime(chunk, 'voice')
  await Promise.resolve()
  queue.cancel()
  assert.equal(calls[2].aborted, true)
  assert.equal(await queue.take(chunk, 'voice'), null)
})

test('failed preparation quietly falls back to ordinary synthesis', async () => {
  const queue = createSpeechLookahead(async () => { throw new Error('offline') })
  queue.prime(chunk, 'voice')
  assert.equal(await queue.take(chunk, 'voice'), null)
})

test('early bubbles type out complete characters and continue after playback handoff', () => {
  const firstCue = { at: 0 }, secondCue = { at: 2 }
  const bubble = createBubbleReveal({
    model: { plain: '🐟甲乙' }, cues: [firstCue, secondCue], deferCues: true,
    started: 0, shownAt: (_model, elapsed) => Math.min(3, Math.floor(elapsed / 100)),
  })
  assert.deepEqual(bubble.frame(0), { text: '', due: [], pending: true })
  assert.deepEqual(bubble.frame(100), { text: '🐟', due: [], pending: true })
  assert.deepEqual(bubble.frame(200), { text: '🐟甲', due: [], pending: true })
  bubble.activateCues(250)
  assert.deepEqual(bubble.frame(250), { text: null, due: [firstCue], pending: true })
  assert.deepEqual(bubble.frame(300), { text: '🐟甲乙', due: [], pending: true })
  assert.deepEqual(bubble.frame(450), { text: null, due: [secondCue], pending: false })
})

test('split bubbles hide only their last Chinese comma, period or semicolon without changing timing', () => {
  const reveal = (plain, hideTrailingPunctuation = true) => createBubbleReveal({
    model: { plain }, cues: [], started: 0, hideTrailingPunctuation,
    shownAt: (_model, elapsed) => Math.min([...plain].length, Math.floor(elapsed / 100)),
  })
  const bubble = reveal('甲，乙。')
  assert.equal(bubble.frame(200).text, '甲，')
  assert.deepEqual(bubble.frame(300), { text: '甲，乙', due: [], pending: true })
  assert.deepEqual(bubble.frame(400), { text: null, due: [], pending: false })
  assert.equal(bubble.finalText, '甲，乙')
  assert.equal(reveal('甲，').finalText, '甲')
  assert.equal(reveal('甲。。').finalText, '甲。')
  assert.equal(reveal('甲。』').finalText, '甲。』')
  assert.equal(reveal('甲！').finalText, '甲！')
  assert.equal(reveal('甲；').finalText, '甲')
  assert.equal(reveal('甲；；').finalText, '甲；')
  assert.equal(reveal('甲。', false).finalText, '甲。')
})
