// Loopback HTTP server for the pet page: static assets, Live2D files, a small
// JSON API and a server-sent-event stream. It is bound to 127.0.0.1 and every
// request must carry the per-run token, so other sites cannot drive the pet.
import { createReadStream } from 'node:fs'
import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import { randomBytes } from 'node:crypto'
import { reactions } from './reactions.js'
import path from 'node:path'

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.moc3': 'application/octet-stream',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
}

const MAX_BODY = 512 * 1024
/** One push-to-talk recording: 16 kHz mono PCM16 for a minute is ~1.9 MB, so leave generous headroom. */
const MAX_VOICE_BODY = 16 * 1024 * 1024
/** One TTS clip handed to the native host for playback: a few minutes of WAV at most. */
const MAX_HOST_AUDIO_BODY = 32 * 1024 * 1024

function sendJson(response, status, payload) {
  const body = JSON.stringify(payload)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  response.end(body)
}

function decodePath(relative) {
  try {
    return relative.split('/').filter(part => part.length > 0).map(part => decodeURIComponent(part)).join(path.sep)
  } catch {
    return null
  }
}

function resolveWithin(root, relative) {
  const base = path.resolve(root)
  const target = path.resolve(base, relative)
  if (target !== base && !target.startsWith(base + path.sep)) return null
  return target
}

/** One push-to-talk recording arrives as raw WAV bytes, so it gets its own reader and its own cap. */
function readRaw(request, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    request.on('data', chunk => {
      size += chunk.length
      if (size > limit) { reject(new Error('recording too large')); request.destroy(); return }
      chunks.push(chunk)
    })
    request.on('end', () => resolve(Buffer.concat(chunks)))
    request.on('error', reject)
  })
}

function readJson(request) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    request.on('data', chunk => {
      size += chunk.length
      if (size > MAX_BODY) { reject(new Error('request body too large')); request.destroy(); return }
      chunks.push(chunk)
    })
    request.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8')
      if (!text) { resolve({}); return }
      try { resolve(JSON.parse(text)) } catch { reject(new Error('invalid JSON body')) }
    })
    request.on('error', reject)
  })
}

export async function createPetServer({ assetsDir, token, handlers, log, hostAudioDir }) {
  const clients = new Set()
  const sceneCache = new Map()
  // Staging directory for clips the page hands to the native host (PetHost.exe) to play,
  // so OBS window/application audio capture sees the pet process as the speaker.
  const stagingDir = hostAudioDir || path.join(os.tmpdir(), 'dsh-fish-withu-host-audio')
  let stagingReady = null
  const ensureStaging = () => {
    if (!stagingReady) stagingReady = mkdir(stagingDir, { recursive: true }).then(() => {}).catch(() => { stagingReady = null; throw new Error('host audio unavailable') })
    return stagingReady
  }

  const authorized = (request, url) => {
    const header = request.headers.authorization ?? ''
    if (header.startsWith('Bearer ') && header.slice(7) === token) return true
    if (url.searchParams.get('token') === token) return true
    const cookie = request.headers.cookie ?? ''
    return cookie.split(';').some(part => part.trim() === `pet_token=${token}`)
  }

  const sendFile = async (response, file, cookie) => {
    let info
    try { info = await stat(file) } catch { sendJson(response, 404, { error: 'not found' }); return }
    if (!info.isFile()) { sendJson(response, 404, { error: 'not found' }); return }
    const headers = {
      'content-type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
      'content-length': info.size,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    }
    if (cookie) {
      headers['set-cookie'] = `pet_token=${token}; Path=/pet; HttpOnly; SameSite=Strict`
      headers['referrer-policy'] = 'no-referrer'
    }
    response.writeHead(200, headers)
    const stream = createReadStream(file)
    stream.on('error', () => response.destroy())
    stream.pipe(response)
  }

  const openEvents = (request, response) => {
    response.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    })
    const client = { response, timer: null }
    const write = (event, data) => {
      try { response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`) } catch { /* closed */ }
    }
    write('state', handlers.state())
    client.timer = setInterval(() => { try { response.write(': ping\n\n') } catch { /* closed */ } }, 20000)
    client.timer.unref?.()
    clients.add(client)
    const close = () => { clearInterval(client.timer); clients.delete(client) }
    request.on('close', close)
    response.on('close', close)
  }

  /** Relay an async iterable as a chunked response; a first-chunk failure can still become JSON. */
  const sendStream = async (response, result, cleanup) => {
    const iterator = result.__stream[Symbol.asyncIterator]()
    let first
    try {
      first = await iterator.next()
    } catch (error) {
      cleanup?.()
      throw error
    }
    if (first.done) {
      cleanup?.()
      sendJson(response, 502, { error: 'audio stream produced no audio' })
      return
    }
    response.writeHead(200, {
      'content-type': result.contentType ?? 'application/octet-stream',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      ...(result.headers ?? {}),
    })
    const stop = () => { try { Promise.resolve(iterator.return?.()).catch(() => {}) } catch { /* closed */ } }
    response.once('close', stop)
    try {
      let next = first
      while (!next.done) {
        if (!response.write(next.value)) {
          await new Promise(resolve => {
            const done = () => { response.off('drain', done); response.off('close', done); resolve() }
            response.once('drain', done)
            response.once('close', done)
          })
        }
        if (response.destroyed) break
        next = await iterator.next()
      }
      if (!response.writableEnded) response.end()
    } catch (error) {
      log('warn', `audio stream failed: ${String(error && error.message || error)}`)
      if (!response.destroyed) response.end()
    } finally {
      response.off('close', stop)
      cleanup?.()
    }
  }

  const handle = async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    const host = request.headers.host ?? ''
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)) { sendJson(response, 403, { error: 'forbidden host' }); return }
    if (request.headers['sec-fetch-site'] === 'cross-site') { sendJson(response, 403, { error: 'cross-site request' }); return }
    if (!authorized(request, url)) { sendJson(response, 401, { error: 'unauthorized' }); return }
    const pathname = url.pathname

    if (request.method === 'GET') {
      if (pathname === '/pet/' || pathname === '/pet/index.html' || pathname === '/pet/pet.html') {
        await sendFile(response, path.join(assetsDir, 'pet.html'), true)
        return
      }
      if (pathname === '/pet/live2d/core.js') {
        const file = handlers.live2d.coreFile()
        if (!file) { sendJson(response, 404, { error: 'Cubism Core is not configured' }); return }
        await sendFile(response, file)
        return
      }
      if (pathname.startsWith('/pet/live2d/model/')) {
        const directory = handlers.live2d.modelDir()
        const relative = decodePath(pathname.slice('/pet/live2d/model/'.length))
        const file = directory && relative ? resolveWithin(directory, relative) : null
        if (!file) { sendJson(response, 404, { error: 'model file not found' }); return }
        const profile = typeof handlers.live2d.profile === 'function' ? handlers.live2d.profile() : null
        const profileKey = `${profile?.id ?? 'generic'}:${profile?.stamp ?? 0}`
        const cached = sceneCache.get(file)
        if (cached && cached.key === profileKey) { sendJson(response, 200, cached.scene); return }
        if (file.endsWith('.model3.json')) {
          const modelDir = path.dirname(file)
          const manifest = JSON.parse(await readFile(file, 'utf8'))
          const refs = manifest.FileReferences
          if (refs) {
            const motionDirName = typeof profile?.motions?.dir === 'string' && profile.motions.dir.trim() ? profile.motions.dir.trim() : 'Animation'
            const motionDir = resolveWithin(modelDir, motionDirName)
            const files = motionDir ? await readdir(motionDir, { withFileTypes: true }).catch(() => []) : []
            const clips = files
              .filter(entry => entry.isFile() && /\.motion3\.json$/i.test(entry.name))
              .map(entry => ({ File: `${motionDirName}/${entry.name}` }))
            const idlePatterns = Array.isArray(profile?.motions?.idle) && profile.motions.idle.length
              ? profile.motions.idle.map(name => String(name).toLowerCase())
              : ['idle.motion3.json']
            const isIdleClip = fileRef => {
              const normalized = String(fileRef ?? '').replace(/\\/g, '/').toLowerCase()
              const base = normalized.split('/').pop()
              return idlePatterns.some(pat => normalized === pat || base === pat || normalized.endsWith(`/${pat}`))
            }
            const idle = clips.filter(clip => isIdleClip(clip.File))
            let tap = clips.filter(clip => !idle.includes(clip))
            const declared = refs.Motions ?? {}
            const hasDeclared = Object.keys(declared).length > 0
            const hasReactions = Array.isArray(profile?.motions?.tap?.reactions) && profile.motions.tap.reactions.length > 0
            if (!hasDeclared && hasReactions) {
              const scenes = await reactions(modelDir, new Set(files.map(entry => entry.name)), profile.motions)
              if (scenes.size) {
                tap = []
                for (const [key, scene] of scenes) {
                  const name = `__pet_${key}.motion3.json`
                  sceneCache.set(path.join(modelDir, name), { key: profileKey, scene })
                  tap.push({ File: name })
                }
              }
            }
            const namedIdle = Object.values(declared).flat().find(clip => isIdleClip(clip?.File))
            // Raw clips are also exposed by name so paired hand cues can play straight from their own clips.
            const raw = clips.filter(clip => !idle.includes(clip))
            if (clips.length || namedIdle) refs.Motions = {
              ...(hasDeclared ? declared : (tap.length ? { Tap: tap } : {})),
              ...(namedIdle ? { Idle: [namedIdle] } : idle.length ? { Idle: idle } : {}),
              ...(raw.length ? { Clips: raw } : {}),
            }
          }
          sendJson(response, 200, manifest)
          return
        }
        await sendFile(response, file)
        return
      }
      if (pathname === '/pet/api/state') { sendJson(response, 200, handlers.state()); return }
      if (pathname === '/pet/api/events') { openEvents(request, response); return }
      // Read-only JSON endpoints are also reachable by GET so `api('name')` callers
      // never fall through to the static file handler below and get a 404.
      if (pathname === '/pet/api/overlay-url' && typeof handlers['overlay-url'] === 'function') {
        try { sendJson(response, 200, handlers['overlay-url']({})) } catch (error) { sendJson(response, 500, { error: String(error && error.message || error) }) }
        return
      }
      if (pathname.startsWith('/pet/')) {
        const relative = decodePath(pathname.slice('/pet/'.length))
        const file = relative ? resolveWithin(assetsDir, relative) : null
        if (!file) { sendJson(response, 404, { error: 'not found' }); return }
        await sendFile(response, file)
        return
      }
      sendJson(response, 404, { error: 'not found' })
      return
    }

    if (request.method === 'POST' && pathname.startsWith('/pet/api/')) {
      if (pathname === '/pet/api/voice' || pathname === '/pet/api/wake') {
        // Raw WAV from the page; the handler returns `{ text, submitted, seconds }`.
        // The page aborts this request to cancel an input (tap during recognition), so
        // the disconnect is handed to the handler: recognition stops, and a cancelled
        // transcript is never submitted to the conversation.
        const handler = handlers[pathname.slice('/pet/api/'.length)]
        if (typeof handler !== 'function') { sendJson(response, 404, { error: 'unknown api' }); return }
        const abort = new AbortController()
        const disconnect = () => { if (!response.writableEnded) abort.abort() }
        response.once('close', disconnect)
        try {
          const result = await handler(await readRaw(request, MAX_VOICE_BODY), abort.signal)
          if (abort.signal.aborted) return
          sendJson(response, 200, result)
        } catch (error) {
          if (abort.signal.aborted) return
          sendJson(response, 400, { error: String(error && error.message || error) })
        } finally {
          response.off('close', disconnect)
        }
        return
      }
      if (pathname === '/pet/api/tts-credential' && request.headers.origin !== `http://${host}`) {
        sendJson(response, 403, { error: 'Settings origin required' })
        return
      }
      if (pathname === '/pet/api/host-audio') {
        // Raw WAV bytes from the page; the native host plays them from a temp file so
        // the voice belongs to the PetHost process (OBS window capture, app audio).
        try {
          await ensureStaging()
          const bytes = await readRaw(request, MAX_HOST_AUDIO_BODY)
          if (bytes.length < 44 || bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE') {
            sendJson(response, 400, { error: 'invalid WAV' })
            return
          }
          const file = `host-audio-${randomBytes(8).toString('hex')}.wav`
          const full = path.join(stagingDir, file)
          await writeFile(full, bytes)
          sendJson(response, 200, { file: full })
        } catch (error) {
          sendJson(response, error.message === 'recording too large' ? 413 : 500, { error: String(error && error.message || error) })
        }
        return
      }
      const handler = handlers[pathname.slice('/pet/api/'.length)]
      if (typeof handler !== 'function') { sendJson(response, 404, { error: 'unknown api' }); return }
      let result
      let cleanup = null
      if (pathname === '/pet/api/tts') {
        const abort = new AbortController()
        const disconnect = () => { if (!response.writableEnded) abort.abort() }
        response.once('close', disconnect)
        cleanup = () => response.off('close', disconnect)
        try {
          result = await handler(await readJson(request), abort.signal)
        } catch (error) {
          cleanup()
          if (!abort.signal.aborted) throw error
          return
        }
        if (abort.signal.aborted) { cleanup(); return }
      } else result = await handler(await readJson(request))
      if (result && result.__stream) {
        // The TTS abort listener stays attached while the stream is being relayed.
        await sendStream(response, result, cleanup)
        return
      }
      cleanup?.()
      if (result && result.__binary) {
        response.writeHead(200, {
          'content-type': result.contentType ?? 'application/octet-stream',
          'content-length': result.__binary.length,
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
          ...(result.headers ?? {}),
        })
        response.end(result.__binary)
        return
      }
      sendJson(response, 200, result ?? { ok: true })
      return
    }

    sendJson(response, 405, { error: 'method not allowed' })
  }

  const server = http.createServer((request, response) => {
    handle(request, response).catch(error => {
      const message = String(error && error.message || error)
      log('warn', `request failed: ${message}`)
      if (!response.headersSent) sendJson(response, 500, { error: message })
      else response.end()
    })
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const { port } = server.address()

  return {
    port,
    get connected() { return clients.size > 0 },
    url: `http://127.0.0.1:${port}/pet/`,
    broadcast(event, data) {
      for (const client of clients) {
        try { client.response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`) } catch { clients.delete(client) }
      }
    },
    async close() {
      for (const client of clients) {
        clearInterval(client.timer)
        try { client.response.end() } catch { /* closed */ }
      }
      clients.clear()
      await new Promise(resolve => server.close(() => resolve()))
    },
  }
}
