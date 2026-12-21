import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createPcm16Decoder, encodePcmWav } from '../assets/pcm-stream.js'

test('PCM16 decoder keeps samples aligned across odd network chunks', () => {
  const decoder = createPcm16Decoder()
  // 0, -32768, 32767 as little-endian 16-bit samples.
  const wire = new Uint8Array([0x00, 0x00, 0x00, 0x80, 0xff, 0x7f])
  const out = []
  let offset = 0
  for (const size of [1, 3, 1, 1]) {
    const chunk = wire.subarray(offset, offset + size)
    offset += size
    const samples = decoder.push(chunk)
    for (const sample of samples) out.push(sample)
  }
  assert.equal(decoder.pending, false)
  assert.equal(out.length, 3)
  assert.equal(out[0], 0)
  assert.equal(out[1], -1)
  assert.ok(Math.abs(out[2] - 32767 / 32768) < 1e-7)
})

test('the decoder holds a lone byte until the next chunk arrives', () => {
  const decoder = createPcm16Decoder()
  assert.equal(decoder.push(new Uint8Array([0x00])).length, 0)
  assert.equal(decoder.pending, true)
  const samples = decoder.push(new Uint8Array([0x40]))
  assert.equal(decoder.pending, false)
  assert.deepEqual([...samples], [0x4000 / 32768])
})

test('the WAV fallback carries a valid mono 16-bit header', async () => {
  const pcm = new Uint8Array([0x00, 0x00, 0x00, 0x80])
  const buffer = await encodePcmWav(pcm, 32000).arrayBuffer()
  const view = new DataView(buffer)
  const text = (offset, length) => String.fromCharCode(...new Uint8Array(buffer, offset, length))
  assert.equal(text(0, 4), 'RIFF')
  assert.equal(text(8, 4), 'WAVE')
  assert.equal(view.getUint32(24, true), 32000)
  assert.equal(view.getUint16(22, true), 1)
  assert.equal(view.getUint16(34, true), 16)
  assert.equal(view.getUint32(40, true), 4)
  assert.equal(buffer.byteLength, 48)
})
