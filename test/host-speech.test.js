import assert from 'node:assert/strict'
import test from 'node:test'
import { speechEndMatches, speechStartMatches, uploadHostAudio, wavFromSamples, wavHeader } from '../assets/host-speech.js'

test('wavHeader writes a standard 44-byte PCM RIFF header', () => {
  const header = Buffer.from(wavHeader(4, 32000, 1))
  assert.equal(header.length, 44)
  assert.equal(header.toString('ascii', 0, 4), 'RIFF')
  assert.equal(header.readUInt32LE(4), 40)
  assert.equal(header.toString('ascii', 8, 12), 'WAVE')
  assert.equal(header.readUInt32LE(24), 32000)
  assert.equal(header.readUInt32LE(28), 64000)
  assert.equal(header.readUInt16LE(34), 16)
  assert.equal(header.toString('ascii', 36, 40), 'data')
  assert.equal(header.readUInt32LE(40), 4)
})

test('wavFromSamples mono-mixes, gains and encodes 16-bit PCM at the clip rate', async () => {
  const clip = [[0, 0.5, -0.5, 1], [0, 0.5, -0.5, 1]]
  clip.rate = 22050
  const blob = wavFromSamples(clip, 2)
  assert.equal(blob.type, 'audio/wav')
  const bytes = Buffer.from(await blob.arrayBuffer())
  assert.equal(bytes.length, 44 + 8)
  assert.equal(bytes.readUInt32LE(24), 22050)
  const out = []
  for (let i = 0; i < 4; i++) out.push(bytes.readInt16LE(44 + i * 2) / 32767)
  assert.deepEqual(out.map(v => Math.round(v * 1000) / 1000), [0, 1, -1, 1])
})

test('wavFromSamples applies the same soft clip the Web Audio shaper uses', async () => {
  const clip = [[0.25, -0.25]]
  clip.rate = 8000
  const bytes = Buffer.from(await wavFromSamples(clip, 1).arrayBuffer())
  // tanh(0.25 * 1.6) / tanh(1.6) ≈ 0.412 — the clip shape is intentional, not unity gain.
  assert.equal(Math.round(bytes.readInt16LE(44) / 32767 * 1000) / 1000, 0.412)
  assert.equal(Math.round(bytes.readInt16LE(46) / 32767 * 1000) / 1000, -0.412)
})

test('speech start/end matchers accept only the matching id', () => {
  assert.equal(speechStartMatches({ t: 'speech-start', id: 'a' }, 'a'), true)
  assert.equal(speechStartMatches({ t: 'speech-start', id: 'b' }, 'a'), false)
  assert.equal(speechEndMatches('{"t":"speech-end","id":"a"}', 'a'), true)
  assert.equal(speechEndMatches('{broken', 'a'), false)
  assert.equal(speechEndMatches({ t: 'speech-end', id: 'a', ok: false }, 'a'), true)
})

test('uploadHostAudio posts the WAV and resolves with the hosted file id', async () => {
  const blob = new Blob(['RIFF....'], { type: 'audio/wav' })
  let seen
  const file = await uploadHostAudio(blob, {
    token: 'tok ',
    fetchImpl: async (url, init) => {
      seen = { url, init }
      return { ok: true, status: 200, text: async () => JSON.stringify({ file: 'take.wav' }) }
    },
  })
  assert.equal(file, 'take.wav')
  assert.equal(seen.url, 'api/host-audio?token=tok%20')
  assert.equal(seen.init.method, 'POST')
  assert.equal(seen.init.headers['content-type'], 'audio/wav')
  assert.equal(seen.init.body, blob)
})

test('uploadHostAudio surfaces server errors instead of returning a bogus file', async () => {
  await assert.rejects(
    uploadHostAudio(new Blob(['x']), {
      fetchImpl: async () => ({ ok: false, status: 500, text: async () => JSON.stringify({ error: 'host audio unavailable' }) }),
    }),
    /host audio unavailable/,
  )
})
