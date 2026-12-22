import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createPetServer } from '../lib/server.js'

test('a TTS stream is relayed as chunked audio with its headers', async () => {
  async function* audio() {
    yield Buffer.from([1, 2, 3, 4])
    await new Promise(resolve => setTimeout(resolve, 15))
    yield Buffer.from([5, 6])
  }
  const server = await createPetServer({
    assetsDir: process.cwd(),
    token: 't',
    handlers: { tts: async () => ({ __stream: audio(), contentType: 'audio/pcm', headers: { 'x-audio-sample-rate': '32000' } }) },
    log: () => {},
  })
  try {
    const response = await fetch(`${server.url}api/tts?token=t`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'hi' }),
    })
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('content-type'), 'audio/pcm')
    assert.equal(response.headers.get('x-audio-sample-rate'), '32000')
    assert.equal(response.headers.get('content-length'), null)
    const bytes = Buffer.from(await response.arrayBuffer())
    assert.deepEqual([...bytes], [1, 2, 3, 4, 5, 6])
  } finally {
    await server.close()
  }
})

test('an upstream failure before the first chunk is reported as a JSON error', async () => {
  async function* broken() { throw new Error('MiniMax: boom') }
  const server = await createPetServer({
    assetsDir: process.cwd(),
    token: 't',
    handlers: { tts: async () => ({ __stream: broken(), contentType: 'audio/pcm', headers: {} }) },
    log: () => {},
  })
  try {
    const response = await fetch(`${server.url}api/tts?token=t`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    assert.equal(response.status, 500)
    assert.equal((await response.json()).error, 'MiniMax: boom')
  } finally {
    await server.close()
  }
})

test('closing the page connection aborts the upstream TTS request', async () => {
  let upstream
  const server = await createPetServer({
    assetsDir: process.cwd(),
    token: 't',
    handlers: {
      tts: async (body, signal) => {
        upstream = signal
        return {
          contentType: 'audio/pcm',
          headers: {},
          __stream: (async function* () {
            yield Buffer.from([7])
            await new Promise(resolve => setTimeout(resolve, 300))
          })(),
        }
      },
    },
    log: () => {},
  })
  try {
    const controller = new AbortController()
    const response = await fetch(`${server.url}api/tts?token=t`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
      signal: controller.signal,
    })
    const reader = response.body.getReader()
    const first = await reader.read()
    assert.deepEqual([...first.value], [7])
    controller.abort()
    await new Promise(resolve => setTimeout(resolve, 100))
    assert.equal(upstream.aborted, true)
  } finally {
    await server.close()
  }
})

test('overlay-url is reachable by both GET and POST with the token', async () => {
  const server = await createPetServer({
    assetsDir: process.cwd(),
    token: 't',
    handlers: {
      state: () => ({}),
      'overlay-url': () => ({ url: 'http://127.0.0.1:1234/pet/?view=overlay&token=t' }),
    },
    log: () => {},
  })
  try {
    const getRes = await fetch(`${server.url}api/overlay-url?token=t`)
    assert.equal(getRes.status, 200)
    assert.equal((await getRes.json()).url, 'http://127.0.0.1:1234/pet/?view=overlay&token=t')

    const postRes = await fetch(`${server.url}api/overlay-url?token=t`, { method: 'POST', body: '{}' })
    assert.equal(postRes.status, 200)
    assert.equal((await postRes.json()).url, 'http://127.0.0.1:1234/pet/?view=overlay&token=t')

    const anon = await fetch(`${server.url}api/overlay-url`)
    assert.equal(anon.status, 401)
  } finally {
    await server.close()
  }
})

test('host-audio accepts a WAV upload and rejects non-WAV bodies and anonymous calls', async () => {
  const { mkdtemp } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'fish-withu-host-audio-'))
  const server = await createPetServer({
    assetsDir: process.cwd(),
    token: 't',
    handlers: { state: () => ({}) },
    log: () => {},
    hostAudioDir: dir,
  })
  try {
    const wav = Buffer.alloc(48)
    wav.write('RIFF', 0, 'ascii')
    wav.write('WAVE', 8, 'ascii')
    const ok = await fetch(`${server.url}api/host-audio?token=t`, { method: 'POST', headers: { 'content-type': 'audio/wav' }, body: wav })
    assert.equal(ok.status, 200)
    const file = (await ok.json()).file
    assert.ok(file.endsWith('.wav'))
    const { stat } = await import('node:fs/promises')
    assert.equal((await stat(file)).size, wav.length)

    const bad = await fetch(`${server.url}api/host-audio?token=t`, { method: 'POST', headers: { 'content-type': 'audio/wav' }, body: Buffer.from('not a wav file at all........') })
    assert.equal(bad.status, 400)

    const anon = await fetch(`${server.url}api/host-audio`, { method: 'POST', headers: { 'content-type': 'audio/wav' }, body: wav })
    assert.equal(anon.status, 401)
  } finally {
    await server.close()
  }
})
