import assert from 'node:assert/strict'
import test from 'node:test'
import { gateSpeechSamples } from '../assets/voice-gate.js'
import { isFillerOnlyTranscript } from '../lib/voice-gate.js'

const RATE = 16000

// A clip of near-silence with stretches painted in: `tone` is speech-like (sustained, mid
// loudness), `click` is a short loud burst like a mouse switch.
function clip(seconds) {
  const samples = new Float32Array(Math.round(seconds * RATE))
  for (let i = 0; i < samples.length; i++) samples[i] = 0.002 * Math.sin(i * 0.11) // room tone
  const paint = (fromSec, toSec, fill) => {
    const from = Math.round(fromSec * RATE)
    const to = Math.min(samples.length, Math.round(toSec * RATE))
    for (let i = from; i < to; i++) samples[i] = fill(i)
  }
  const tone = (fromSec, toSec) => paint(fromSec, toSec, i => 0.25 * Math.sin(i * 2 * Math.PI * 150 / RATE) * (0.7 + 0.3 * Math.sin(i * 0.05)))
  const click = (fromSec, ms = 25) => paint(fromSec, fromSec + ms / 1000, i => (i % 2 ? -0.9 : 0.9))
  return { samples, tone, click }
}

const peakIn = (samples, fromSec, toSec) => {
  let peak = 0
  for (let i = Math.round(fromSec * RATE); i < Math.min(samples.length, Math.round(toSec * RATE)); i++) peak = Math.max(peak, Math.abs(samples[i]))
  return peak
}

test('silence and click-only clips contain no speech worth uploading', () => {
  const silent = clip(2)
  assert.equal(gateSpeechSamples(silent.samples, RATE).speechMs, 0)

  const clicked = clip(2)
  clicked.click(0.8)
  clicked.click(1.4)
  assert.equal(gateSpeechSamples(clicked.samples, RATE).speechMs, 0)
})

test('sustained speech passes the gate untouched', () => {
  const { samples, tone } = clip(2)
  tone(0.5, 1.3)
  const gated = gateSpeechSamples(samples, RATE)
  assert.ok(gated.speechMs >= 120, `speechMs=${gated.speechMs}`)
  assert.deepEqual(gated.samples, samples)
  // The input is never mutated.
  assert.notEqual(gated.samples, samples)
})

test('a short spoken word still counts as speech', () => {
  const { samples, tone } = clip(1.2)
  tone(0.4, 0.58)
  assert.ok(gateSpeechSamples(samples, RATE).speechMs >= 120)
})

test('edge clicks far from speech are cut, interior bursts are left alone', () => {
  const { samples, tone, click } = clip(3)
  click(0.2)          // leading press click, 400 ms before speech
  tone(0.65, 1.25)    // speech
  click(1.45)         // interior burst between speech stretches
  tone(1.85, 2.45)
  click(2.8)          // trailing release click, 350 ms after speech
  const gated = gateSpeechSamples(samples, RATE)
  assert.ok(gated.speechMs >= 240, `speechMs=${gated.speechMs}`)
  assert.equal(peakIn(gated.samples, 0.2, 0.23), 0, 'leading click zeroed')
  assert.equal(peakIn(gated.samples, 2.8, 2.83), 0, 'trailing click zeroed')
  assert.ok(peakIn(gated.samples, 1.45, 1.48) > 0.5, 'interior burst untouched')
  assert.ok(peakIn(gated.samples, 0.65, 1.25) > 0.2, 'speech intact')
  assert.ok(peakIn(samples, 0.2, 0.23) > 0.5, 'input not mutated')
})

test('filler-only transcripts are dropped, real speech is not', () => {
  for (const text of ['嗯', '嗯。', '嗯嗯', '嗯啊', '啊', '哦', '呃', 'uh', 'Umm', 'mm', 'mhm', 'huh?']) {
    assert.equal(isFillerOnlyTranscript(text), true, text)
  }
  for (const text of ['你好', '嗯，帮我看一下', 'hello', '嗯好', '好', '', '   ', null, undefined]) {
    assert.equal(isFillerOnlyTranscript(text), false, String(text))
  }
})
