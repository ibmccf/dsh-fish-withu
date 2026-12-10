import assert from 'node:assert/strict'
import { test } from 'node:test'
import { matchWakeWord } from '../lib/wake-word.js'
import { createWakeUtterance, WAKE_OVERLAP_MS, WAKE_WINDOW_MS, wakeWindow } from '../assets/wake-audio.js'

const word = '大肥鱼'

test('literal matching remains the default for Mandarin and other wake words', () => {
  assert.equal(matchWakeWord('大飞鱼，告诉我几点', word), null)
  for (const pinyin of [false, true]) {
    assert.equal(matchWakeWord('大肥鱼，告诉我几点', word, pinyin)?.after, '告诉我几点')
    assert.equal(matchWakeWord('Hey Fish, what time is it?', 'Hey Fish', pinyin)?.after, 'what time is it?')
  }
})

test('pinyin accepts matching syllables without tones, not similar syllables', () => {
  assert.equal(matchWakeWord('大飞鱼，告诉我几点', word, true)?.after, '告诉我几点')
  assert.equal(matchWakeWord('大飛魚，告诉我几点', word, true)?.after, '告诉我几点')
  assert.equal(matchWakeWord('大等鱼，告诉我几点', word, true), null)
  assert.equal(matchWakeWord('与你一起 请说话', '鱼你一起', true)?.after, '请说话')
})

test('phonetic matches stay within a Chinese run and do not enable single-syllable homophones', () => {
  assert.equal(matchWakeWord('大 飞 鱼，告诉我几点', word, true)?.after, '告诉我几点')
  assert.equal(matchWakeWord('大，飞鱼。', word, true), null)
  assert.equal(matchWakeWord('大A飞鱼。', word, true), null)
  assert.equal(matchWakeWord('飞', '肥', true), null)
  assert.equal(matchWakeWord('肥，告诉我几点', '肥', true)?.after, '告诉我几点')
})

test('wake words alone do not create a command and pre-wake fragments are excluded', () => {
  assert.equal(matchWakeWord('大肥鱼，大飞鱼。', word, true)?.after, '')
  assert.equal(matchWakeWord('上一段末尾，大飞鱼：几点了？', word, true)?.after, '几点了？')
  assert.equal(matchWakeWord('大飞鱼几点了？', word, true)?.stripped, '几点了？')
  assert.equal(matchWakeWord('请问，大飞鱼，你好', word, true)?.stripped, '请问，，你好')
})

test('standalone matching requires one complete occurrence with no surrounding speech', () => {
  assert.equal(matchWakeWord('「大肥鱼！」', word)?.standalone, true)
  assert.equal(matchWakeWord('大飞鱼。', word, true)?.standalone, true)
  assert.equal(matchWakeWord('大飞鱼。', word, false), null)
  assert.equal(matchWakeWord('大等鱼。', word, true), null)
  for (const text of ['我提到了大肥鱼', '大肥鱼，现在几点了', '大肥鱼！大肥鱼！', '啊，大飞鱼', '大飞鱼的语音']) {
    assert.equal(matchWakeWord(text, word, true)?.standalone, false, text)
  }
})

const sampleRate = 16000
const audio = (ms, value = 0) => new Float32Array(ms * sampleRate / 1000).fill(value)

function utterances() {
  const detector = createWakeUtterance(sampleRate)
  const heard = []
  return { detector, heard, feed: (ms, value) => detector.push(audio(ms, value), chunk => heard.push(chunk)) }
}

test('standalone segmentation waits for real quiet on both sides across callback boundaries', () => {
  const { feed, heard } = utterances()
  feed(400, 0.05) // Listening starts mid-sentence.
  feed(640)
  assert.equal(heard.length, 0)
  feed(100)
  feed(237, 0.05)
  feed(304, 0.05)
  feed(580)
  assert.equal(heard.length, 0)
  feed(120)
  assert.equal(heard.length, 1)
  assert.equal(heard[0].some(sample => sample > 0.04), true)
  feed(1800)
  assert.equal(heard.length, 1)
})

test('a brief pause and a 2.6 s window boundary do not isolate the name from a sentence', () => {
  const { feed, heard } = utterances()
  feed(800)
  feed(2600, 0.03)
  feed(360)
  feed(360, 0.05)
  assert.equal(heard.length, 0)
  feed(700)
  assert.equal(heard.length, 1)
  assert.equal(heard[0].some(sample => sample > 0.02 && sample < 0.04), true)
  assert.equal(heard[0].some(sample => sample > 0.04), true)
})

test('overlong speech and microphone gaps cannot produce a trailing false wake', () => {
  const { detector, feed, heard } = utterances()
  feed(800)
  feed(8200, 0.03)
  feed(500, 0.05)
  feed(700)
  assert.equal(heard.length, 0)
  feed(500, 0.05)
  detector.reset()
  feed(500, 0.05)
  feed(700)
  assert.equal(heard.length, 0)
  feed(500, 0.05)
  feed(700)
  assert.equal(heard.length, 1)
})

test('the adjacent search window contains a wake word split across two batches', () => {
  const rate = 16000
  const batch = rate * WAKE_WINDOW_MS / 1000
  const overlap = rate * WAKE_OVERLAP_MS / 1000
  const left = new Float32Array(batch)
  left.set([1, 2], batch - 2)
  const right = new Float32Array(batch)
  right.set([3, 4, 5])
  const first = wakeWindow(left, null, rate, true)
  const second = wakeWindow(right, first.tail, rate, true)
  assert.equal(first.samples, left)
  assert.equal(first.tail.length, overlap)
  assert.equal(second.samples.length, batch + overlap)
  assert.deepEqual([...second.samples.subarray(overlap - 2, overlap + 3)], [1, 2, 3, 4, 5])
  assert.deepEqual([...second.tail], [...right.subarray(batch - overlap)])
})

test('the command collection window never replays search audio', () => {
  const fresh = Float32Array.of(3, 4, 5)
  const previousTail = Float32Array.of(1, 2)
  assert.deepEqual(wakeWindow(fresh, previousTail, 16000, false), { samples: fresh, tail: null })
})
