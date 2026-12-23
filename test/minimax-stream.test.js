import assert from 'node:assert/strict'
import { test } from 'node:test'
import { minimaxAudio, parseSseDataLine, sseJson } from '../lib/minimax-stream.js'

const encoder = new TextEncoder()
async function* chunksOf(text, cuts) {
  let start = 0
  for (const end of [...cuts, text.length]) {
    if (end > start) yield encoder.encode(text.slice(start, end))
    start = end
  }
}

test('SSE payloads survive a network split in the middle of a line', async () => {
  const wire = [
    { data: { audio: '6869', status: 1 }, base_resp: { status_code: 0 } },
    { data: { audio: '6a6b', status: 2 }, base_resp: { status_code: 0 } },
  ].map(event => `data: ${JSON.stringify(event)}\n\n`).join('')
  const seen = []
  for await (const payload of sseJson(chunksOf(wire, [3, 17, 40]))) seen.push(payload)
  assert.equal(seen.length, 2)
  assert.equal(seen[0].data.audio, '6869')
  assert.equal(seen[1].data.audio, '6a6b')
})

test('CRLF, comments, blank lines and [DONE] are tolerated', () => {
  assert.deepEqual(parseSseDataLine('data: {"a":1}\r'), { a: 1 })
  assert.equal(parseSseDataLine(': ping'), undefined)
  assert.equal(parseSseDataLine('event: chunk'), undefined)
  assert.equal(parseSseDataLine('data: [DONE]'), undefined)
  assert.equal(parseSseDataLine('data: not json'), undefined)
})

test('a final chunk without the aggregated audio is not replayed', async () => {
  async function* payloads() {
    yield { data: { audio: '6869', status: 1 }, base_resp: { status_code: 0 } }
    yield { data: { audio: '21', status: 1 }, base_resp: { status_code: 0 } }
    yield { data: { audio: '', status: 2 }, base_resp: { status_code: 0 } }
    yield { data: { audio: '6475706c6963617465', status: 2 }, base_resp: { status_code: 0 } }
  }
  const parts = []
  for await (const part of minimaxAudio(payloads())) parts.push(part)
  assert.equal(Buffer.concat(parts).toString(), 'hi!')
})

test('a MiniMax business error stops the stream with its message', async () => {
  async function* payloads() {
    yield { data: { audio: '6869', status: 1 }, base_resp: { status_code: 0 } }
    yield { data: {}, base_resp: { status_code: 1004, status_msg: 'authentication failed' } }
  }
  const parts = []
  await assert.rejects(async () => {
    for await (const part of minimaxAudio(payloads())) parts.push(part)
  }, /MiniMax: authentication failed/)
  assert.equal(Buffer.concat(parts).toString(), 'hi')
})

test('requestStream delivers an SSE body chunk by chunk from a local server', async () => {
  const { createServer } = await import('node:http')
  const { requestStream } = await import('../lib/minimax-stream.js')
  const wire = [
    { data: { audio: '6869', status: 1 }, base_resp: { status_code: 0 } },
    { data: { audio: '6a6b', status: 2 }, base_resp: { status_code: 0 } },
  ].map(event => `data: ${JSON.stringify(event)}\n\n`).join('')
  const server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
    res.write(wire.slice(0, 20))
    setTimeout(() => res.end(wire.slice(20)), 10)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const port = server.address().port
    const response = await requestStream(`http://127.0.0.1:${port}/stream`, {
      headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
      body: '{}',
    })
    assert.equal(response.status, 200)
    assert.match(String(response.headers['content-type']), /text\/event-stream/)
    const chunks = []
    for await (const chunk of minimaxAudio(sseJson(response.body))) chunks.push(Buffer.from(chunk))
    assert.deepEqual(chunks.map(c => c.toString('hex')), ['6869', '6a6b'])
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
})
