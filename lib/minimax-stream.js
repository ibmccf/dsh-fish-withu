// MiniMax T2A v2 streaming helpers. With `stream: true` the HTTP API answers
// with SSE (`data: {json}` lines) whose `data.audio` fields are hex PCM chunks.
import http from 'node:http'
import https from 'node:https'

/**
 * POST with Node's http(s) module and resolve as soon as headers arrive.
 * `body` is an async iterable of Buffer chunks; `text()` collects it.
 * The MiniMax SSE stream goes through this instead of global fetch: inside
 * the DSH host process the fetch response body arrived empty for the stream.
 */
export function requestStream(url, { headers = {}, body = '', signal } = {}) {
  return new Promise((resolve, reject) => {
    const target = new URL(url)
    const transport = target.protocol === 'http:' ? http : https
    const payload = typeof body === 'string' ? Buffer.from(body) : body
    const req = transport.request(target, {
      method: 'POST',
      headers: { ...headers, 'content-length': Buffer.byteLength(payload) },
    }, res => {
      res.on('error', reject)
      resolve({
        status: res.statusCode || 0,
        headers: res.headers,
        body: res,
        async text() {
          const parts = []
          for await (const chunk of res) parts.push(chunk)
          return Buffer.concat(parts).toString('utf8')
        },
      })
    })
    req.on('error', reject)
    if (signal) {
      const abort = () => req.destroy(signal.reason instanceof Error ? signal.reason : new Error('aborted'))
      if (signal.aborted) { abort(); return }
      signal.addEventListener('abort', abort, { once: true })
    }
    req.end(payload)
  })
}

/** One parsed JSON payload from an SSE `data:` line, or undefined for anything else. */
export function parseSseDataLine(line) {
  const trimmed = line.replace(/\r$/, '').trim()
  if (!trimmed.startsWith('data:')) return undefined
  const data = trimmed.slice(5).trim()
  if (!data || data === '[DONE]') return undefined
  try { return JSON.parse(data) } catch { return undefined }
}

/** Yield MiniMax JSON payloads as they arrive; network chunks may split a line anywhere. */
export async function* sseJson(chunks) {
  const decoder = new TextDecoder()
  let buffer = ''
  for await (const chunk of chunks) {
    buffer += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true })
    let newline
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, newline)
      buffer = buffer.slice(newline + 1)
      const payload = parseSseDataLine(line)
      if (payload !== undefined) yield payload
    }
  }
  buffer += decoder.decode()
  if (buffer) {
    const payload = parseSseDataLine(buffer)
    if (payload !== undefined) yield payload
  }
}

/** Raw audio bytes from the payload stream; throws on MiniMax's business errors. */
export async function* minimaxAudio(payloads) {
  for await (const payload of payloads) {
    const code = payload?.base_resp?.status_code
    if (code) throw new Error(`MiniMax: ${payload.base_resp.status_msg || code}`)
    const hex = payload?.data?.audio
    if (typeof hex === 'string' && hex) yield Buffer.from(hex, 'hex')
    if (payload?.data?.status === 2) return
  }
}
