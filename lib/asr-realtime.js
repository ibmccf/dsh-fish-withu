// Qwen3-ASR-Flash-Realtime session over the DashScope WebSocket API.
//
// Manual mode (turn_detection: null): the caller appends 16 kHz mono PCM16
// chunks as they are captured, then commits + finishes on release. Partial
// results arrive as `text` (confirmed prefix) + `stash` (tentative suffix).
import { SimpleWebSocket } from './ws-client.js'

export const QWEN_REALTIME_MODEL = 'qwen3-asr-flash-realtime'
export const QWEN_REALTIME_URL = `wss://dashscope.aliyuncs.com/api-ws/v1/realtime?model=${QWEN_REALTIME_MODEL}`

const LANGUAGES = new Set([
  'zh', 'yue', 'en', 'ja', 'de', 'ko', 'ru', 'fr', 'pt', 'ar', 'it', 'es', 'hi', 'id',
  'th', 'tr', 'uk', 'vi', 'cs', 'da', 'fil', 'fi', 'is', 'ms', 'no', 'pl', 'sv',
])

/**
 * Open one realtime transcription session.
 * Returns { ready, append(base64), finish() -> Promise<string>, cancel() }.
 */
export function createQwenRealtimeAsr({ apiKey, language = 'zh', url = QWEN_REALTIME_URL, onPartial, onCompleted, onError, WebSocketImpl = SimpleWebSocket } = {}) {
  if (!apiKey) throw new Error('No DashScope API key is configured')
  let ws = null
  let seq = 0
  let finalText = ''
  let readySettled = false
  let resolveReady, rejectReady, resolveFinished, rejectFinished
  const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject })
  const finished = new Promise((resolve, reject) => { resolveFinished = resolve; rejectFinished = reject })
  // The caller may cancel before awaiting; keep these from surfacing as unhandled rejections.
  ready.catch(() => {})
  finished.catch(() => {})

  const eventId = () => `pet_${++seq}_${Date.now().toString(36)}`
  const send = payload => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(payload)) }
  const failReady = error => {
    if (readySettled) return
    readySettled = true
    rejectReady(error)
  }

  ws = new WebSocketImpl(url, { headers: { Authorization: `Bearer ${apiKey}` } })
  ws.on('open', () => {
    const transcription = LANGUAGES.has(language) ? { language } : {}
    send({
      event_id: eventId(),
      type: 'session.update',
      session: {
        input_audio_format: 'pcm',
        sample_rate: 16000,
        input_audio_transcription: transcription,
        turn_detection: null,
      },
    })
  })
  ws.on('message', data => {
    let event
    try { event = JSON.parse(data.toString()) } catch { return }
    switch (event.type) {
      case 'session.updated':
        if (!readySettled) { readySettled = true; resolveReady(true) }
        break
      case 'conversation.item.input_audio_transcription.text':
        onPartial?.(String(event.text || '') + String(event.stash || ''))
        break
      case 'conversation.item.input_audio_transcription.completed':
        finalText = String(event.transcript || '')
        onCompleted?.(finalText)
        break
      case 'session.finished':
        resolveFinished(finalText)
        break
      case 'conversation.item.input_audio_transcription.failed': {
        const error = new Error(event.error?.message || 'realtime transcription failed')
        rejectFinished(error)
        onError?.(error)
        break
      }
      case 'error': {
        const error = new Error(event.error?.message || 'realtime ASR error')
        failReady(error)
        rejectFinished(error)
        onError?.(error)
        break
      }
      default:
        break
    }
  })
  ws.on('error', error => { failReady(error); rejectFinished(error); onError?.(error) })
  ws.on('close', (code, reason) => {
    failReady(new Error(`realtime ASR closed (${code}${reason ? `: ${reason}` : ''})`))
    resolveFinished(finalText)
  })

  return {
    ready,
    append(base64) {
      if (typeof base64 === 'string' && base64) {
        send({ event_id: eventId(), type: 'input_audio_buffer.append', audio: base64 })
      }
    },
    finish() {
      send({ event_id: eventId(), type: 'input_audio_buffer.commit' })
      send({ event_id: eventId(), type: 'session.finish' })
      return finished
    },
    cancel() {
      try { ws.close() } catch { /* already closed */ }
    },
  }
}
