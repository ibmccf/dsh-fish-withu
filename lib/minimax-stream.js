// MiniMax T2A v2 streaming helpers. With `stream: true` the HTTP API answers
// with SSE (`data: {json}` lines) whose `data.audio` fields are hex PCM chunks.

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
