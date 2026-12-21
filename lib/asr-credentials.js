// The API key for an HTTP speech-recognition endpoint, kept in the DSH credential store instead of
// settings.json: a recognition key is a secret, and the store is where this profile keeps its others.
const RECORD = 'dsh-fish-withu/asr-http'

/** The built-in DSH cloud recognition preset: DeepSeek's official ASR endpoint. */
export const DEEPSEEK_ASR_URL = 'https://api.deepseek.com/v1/tools/asr'

/**
 * The DSH credential reference holding the DeepSeek API key. DSH profiles keep their provider keys
 * behind environment-variable names (see `apiKeyEnv` in the LLM provider config), and the credential
 * service resolves a name to its current value per call — store first, then ambient fallbacks such
 * as the process environment and `.env` files. The built-in recognition mode reads the key from
 * there, so no second copy of the secret has to live in this plugin's own record.
 */
export const DEEPSEEK_ASR_REF = 'DEEPSEEK_API_KEY'

/**
 * The key for the built-in DeepSeek ASR mode: the DSH `DEEPSEEK_API_KEY` reference when one is
 * configured, otherwise a key saved earlier for the HTTP mode, otherwise the process environment.
 * Returns the source layer alongside the key so the settings panel can say where it came from
 * without ever showing the value itself.
 */
export async function resolveDeepseekAsrKey(store) {
  if (store && typeof store.resolve === 'function') {
    try {
      const resolved = await store.resolve(DEEPSEEK_ASR_REF)
      if (resolved?.value) return { key: resolved.value, source: resolved.source ?? 'dsh' }
    } catch {
      // A store that cannot resolve references falls through to the saved record below.
    }
  }
  const saved = await readAsrKey(store)
  if (saved) return { key: saved, source: 'saved' }
  const fromEnv = typeof process !== 'undefined' ? process.env?.[DEEPSEEK_ASR_REF] : undefined
  if (fromEnv) return { key: fromEnv, source: 'env' }
  return undefined
}

/** Presence facts for the built-in mode's key, safe for the settings panel (never the value). */
export async function describeDeepseekAsrKey(store) {
  if (store && typeof store.describe === 'function') {
    try {
      const info = await store.describe(DEEPSEEK_ASR_REF)
      return {
        configured: info?.configured === true,
        source: typeof info?.source === 'string' ? info.source : null,
        writable: info?.writable !== false,
      }
    } catch {
      // Fall through to resolving, which reports the same facts from the other half of the seam.
    }
  }
  const resolved = await resolveDeepseekAsrKey(store)
  return { configured: resolved !== undefined, source: resolved?.source ?? null, writable: false }
}

/** The stored key, or undefined when none was saved. */
export async function readAsrKey(store) {
  if (!store) return undefined
  try {
    const record = await store.readRecord(RECORD)
    return record?.kind === 'api-key' && record.key ? record.key : undefined
  } catch {
    return undefined
  }
}

/**
 * The built-in Qwen ASR preset. Unlike the DeepSeek and OpenAI-compatible endpoints, the Qwen
 * gateway this profile uses does not offer a multipart `/audio/transcriptions` route: recognition
 * goes through the chat-completions shape, with the audio carried as an `input_audio` message
 * (base64 data URI) and the transcript returned in `choices[0].message.content`.
 */
export const QWEN_ASR_URL = 'https://maas.qianwenaiapi.com/compatible-mode/v1/chat/completions'

/** The default Qwen ASR model sent by the built-in mode; the settings panel can override it. */
export const QWEN_ASR_DEFAULT_MODEL = 'qwen3-asr-flash'

/** The DSH credential reference a DashScope-style gateway key is conventionally kept under. */
export const QWEN_ASR_REF = 'DASHSCOPE_API_KEY'

/**
 * The key for the built-in Qwen ASR mode, in priority order: the environment variable named in
 * settings (when one is given), the key saved in this plugin's credential record, then DSH's
 * `DASHSCOPE_API_KEY` reference. Per-operation resolution, never cached, like the DeepSeek mode.
 */
export async function resolveQwenAsrKey(store, envName) {
  const named = String(envName || '').trim()
  if (named) {
    const fromEnv = typeof process !== 'undefined' ? process.env?.[named] : undefined
    if (fromEnv) return { key: fromEnv, source: 'env' }
  }
  const saved = await readAsrKey(store)
  if (saved) return { key: saved, source: 'saved' }
  if (store && typeof store.resolve === 'function') {
    try {
      const resolved = await store.resolve(QWEN_ASR_REF)
      if (resolved?.value) return { key: resolved.value, source: resolved.source ?? 'dsh' }
    } catch {
      // A store that cannot resolve references simply means no reference key is available.
    }
  }
  const fromEnv = typeof process !== 'undefined' ? process.env?.[QWEN_ASR_REF] : undefined
  if (fromEnv) return { key: fromEnv, source: 'env' }
  return undefined
}

/** The transcript text from a Qwen chat-completions ASR response (string or content-part array). */
export function transcriptFromChatPayload(payload) {
  const content = payload?.choices?.[0]?.message?.content
  if (typeof content === 'string') return content.trim()
  if (Array.isArray(content)) {
    return content.map(part => (part && typeof part.text === 'string' ? part.text : '')).join('').trim()
  }
  return ''
}

export async function manageAsrCredential(store, body) {
  if (!store) throw new Error('The credential store is unavailable')
  const action = String(body?.action ?? 'status')
  try {
    if (action === 'set') {
      const secret = typeof body.secret === 'string' ? body.secret.trim() : ''
      if (!secret || secret.length > 4096 || /\s/.test(secret)) throw new Error('Invalid key')
      await store.modifyRecord(RECORD, async () => ({ kind: 'api-key', key: secret }))
    } else if (action === 'remove') {
      await store.deleteRecord(RECORD)
    } else if (action !== 'status') {
      throw new Error('Unknown credential action')
    }
    const { configured, writable } = await store.describeRecord(RECORD)
    return { configured, writable }
  } catch {
    throw new Error('Could not manage the recognition key')
  }
}
