/* Playback through the native host process (PetHost.exe) instead of the page.
 *
 * WebView2 plays page audio in its own renderer process, so OBS Window Capture
 * (which records the PetHost window's process audio) never sees it. Handing the
 * decoded clip to PetHost.exe as WAV bytes makes the pet's own window/process
 * the speaker: OBS window audio, application-audio capture and desktop audio
 * all pick the voice up, and the mouth still follows the clip's own envelope.
 *
 * The page decodes and loudness-scales the clip exactly as before, then uploads
 * it once; the host replies with `speech-start` when sound actually begins, so
 * the mouth ticker can start from the real playback clock instead of a guess.
 * Everything here is DOM-free so it can be unit tested without a WebView. */

const textEncoder = new TextEncoder()

/** RIFF/WAVE header for 16-bit PCM; `bytes` is the sample payload. */
export function wavHeader(bytes, rate, channels = 1) {
  const header = new Uint8Array(44)
  const view = new DataView(header.buffer)
  const text = (offset, value) => { for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i)) }
  text(0, 'RIFF'); view.setUint32(4, 36 + bytes, true); text(8, 'WAVE')
  text(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, channels, true)
  view.setUint32(24, rate, true); view.setUint32(28, rate * channels * 2, true)
  view.setUint16(32, channels * 2, true); view.setUint16(34, 16, true)
  text(36, 'data'); view.setUint32(40, bytes, true)
  return header
}

/** Clamp a value, mirroring the page's own numeric clamp. */
function clampNumber(value, min, max) {
  const number = Number(value)
  if (!Number.isFinite(number)) return min
  return Math.min(max, Math.max(min, number))
}

/**
 * Scale decoded PCM samples by `gain` with soft clipping, the same curve the
 * Web Audio shaper uses. Returns a fresh Float32Array; samples are clamped to
 * [-1, 1] after scaling, so a boost can never produce a NaN or runaway level.
 */
export function scaleSamples(samples, gain, clipAmount = 1.6) {
  const amount = clampNumber(clipAmount, 0.01, 8)
  const factor = clampNumber(gain, 0, 12)
  const out = new Float32Array(samples.length)
  for (let i = 0; i < samples.length; i++) {
    const value = Math.tanh(samples[i] * factor * amount) / Math.tanh(amount)
    out[i] = Math.min(1, Math.max(-1, value))
  }
  return out
}

/**
 * Build a WAV blob from decoded, already loudness-scaled samples: mono-mix the
 * channels, soft-clip at `gain`, and encode as 16-bit PCM at the clip's rate.
 */
export function wavFromSamples(samples, gain) {
  const channels = samples
  let count = 0
  for (const channel of channels) count = Math.max(count, channel?.length || 0)
  const mono = new Float32Array(count)
  for (const channel of channels) {
    if (!channel?.length) continue
    for (let i = 0; i < count; i++) mono[i] += channel[i] || 0
  }
  if (channels.length > 1) for (let i = 0; i < count; i++) mono[i] /= channels.length
  const scaled = scaleSamples(mono, gain)
  const pcm = new Uint8Array(scaled.length * 2)
  const view = new DataView(pcm.buffer)
  for (let i = 0; i < scaled.length; i++) {
    const value = Math.max(-1, Math.min(1, scaled[i]))
    view.setInt16(i * 2, Math.round(value * 32767), true)
  }
  const rate = samples.rate || 44100
  return new Blob([wavHeader(pcm.length, rate, 1), pcm], { type: 'audio/wav' })
}

/** Upload one WAV clip to the plugin so the native host can play it; resolves with its file id. */
export async function uploadHostAudio(blob, { token = '', fetchImpl = globalThis.fetch, signal } = {}) {
  const response = await fetchImpl(`api/host-audio?token=${encodeURIComponent(token)}`, {
    method: 'POST',
    headers: { 'content-type': 'audio/wav' },
    body: blob,
    credentials: 'same-origin',
    signal,
  })
  const text = await response.text().catch(() => '')
  let data = null
  try { data = text ? JSON.parse(text) : null } catch { data = null }
  if (!response.ok) throw new Error((data && data.error) || `HTTP ${response.status}`)
  if (!data?.file) throw new Error('host audio upload failed')
  return data.file
}

/** Parse one host -> page message; returns true only for the matching `speech-end`. */
export function speechEndMatches(data, id) {
  if (typeof data === 'string') {
    try { data = JSON.parse(data) } catch { return false }
  }
  return !!data && typeof data === 'object' && data.t === 'speech-end' && data.id === id
}

/** Parse one host -> page message; returns true only for the matching `speech-start`. */
export function speechStartMatches(data, id) {
  if (typeof data === 'string') {
    try { data = JSON.parse(data) } catch { return false }
  }
  return !!data && typeof data === 'object' && data.t === 'speech-start' && data.id === id
}
