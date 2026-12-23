import assert from 'node:assert/strict'
import test from 'node:test'
import { createQwenRealtimeAsr } from '../lib/asr-realtime.js'

class FakeWS {
  static instances = []
  constructor(url, options) {
    this.url = url
    this.options = options
    this.readyState = 1
    this.sent = []
    this.handlers = {}
    FakeWS.instances.push(this)
  }
  on(name, fn) { (this.handlers[name] ||= []).push(fn) }
  emit(name, ...args) { for (const fn of this.handlers[name] || []) fn(...args) }
  send(data) { this.sent.push(JSON.parse(data)) }
  close() { this.readyState = 3; this.emit('close', 1000, '') }
}

test('realtime ASR session updates the session, streams audio and returns the final transcript', async () => {
  const partials = []
  const session = createQwenRealtimeAsr({ apiKey: 'k', language: 'zh', WebSocketImpl: FakeWS, onPartial: text => partials.push(text) })
  const ws = FakeWS.instances.at(-1)
  assert.match(ws.url, /qwen3-asr-flash-realtime/)
  assert.equal(ws.options.headers.Authorization, 'Bearer k')
  ws.emit('open')
  const update = ws.sent[0]
  assert.equal(update.type, 'session.update')
  assert.equal(update.session.input_audio_format, 'pcm')
  assert.equal(update.session.sample_rate, 16000)
  assert.equal(update.session.turn_detection, null)
  assert.deepEqual(update.session.input_audio_transcription, { language: 'zh' })
  ws.emit('message', Buffer.from(JSON.stringify({ type: 'session.updated' })))
  await session.ready
  session.append('AAAA')
  assert.equal(ws.sent.at(-1).type, 'input_audio_buffer.append')
  assert.equal(ws.sent.at(-1).audio, 'AAAA')
  ws.emit('message', Buffer.from(JSON.stringify({ type: 'conversation.item.input_audio_transcription.text', text: '你好', stash: '世界' })))
  assert.deepEqual(partials, ['你好世界'])
  const done = session.finish()
  assert.deepEqual(ws.sent.slice(-2).map(m => m.type), ['input_audio_buffer.commit', 'session.finish'])
  ws.emit('message', Buffer.from(JSON.stringify({ type: 'conversation.item.input_audio_transcription.completed', transcript: '你好世界' })))
  ws.emit('message', Buffer.from(JSON.stringify({ type: 'session.finished' })))
  assert.equal(await done, '你好世界')
})

test('an unsupported language is omitted so the model auto-detects', async () => {
  const session = createQwenRealtimeAsr({ apiKey: 'k', language: 'auto', WebSocketImpl: FakeWS })
  const ws = FakeWS.instances.at(-1)
  ws.emit('open')
  assert.deepEqual(ws.sent[0].session.input_audio_transcription, {})
  session.cancel()
})

test('a server error rejects ready with the server message', async () => {
  const session = createQwenRealtimeAsr({ apiKey: 'k', WebSocketImpl: FakeWS })
  const ws = FakeWS.instances.at(-1)
  ws.emit('open')
  ws.emit('message', Buffer.from(JSON.stringify({ type: 'error', error: { message: 'bad key' } })))
  await assert.rejects(session.ready, /bad key/)
})
