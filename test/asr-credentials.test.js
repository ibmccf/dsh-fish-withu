import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEEPSEEK_ASR_REF, DEEPSEEK_ASR_URL, QWEN_ASR_DEFAULT_MODEL, QWEN_ASR_REF, QWEN_ASR_URL, describeDeepseekAsrKey, resolveDeepseekAsrKey, resolveQwenAsrKey, transcriptFromChatPayload } from '../lib/asr-credentials.js'

const RECORD = 'dsh-fish-withu/asr-http'
const apiKey = key => ({ kind: 'api-key', key })

function mockStore({ resolved, records = [] } = {}) {
  const map = new Map(records)
  return {
    resolve: async ref => {
      assert.equal(ref, DEEPSEEK_ASR_REF)
      return resolved
    },
    describe: async ref => {
      assert.equal(ref, DEEPSEEK_ASR_REF)
      return resolved
        ? { configured: true, source: resolved.source, writable: true }
        : { configured: false, writable: true }
    },
    readRecord: async id => map.get(id),
    describeRecord: async id => ({ configured: map.has(id), writable: true }),
  }
}

test('the preset is DeepSeek official ASR behind DSH DEEPSEEK_API_KEY reference', () => {
  assert.equal(DEEPSEEK_ASR_URL, 'https://api.deepseek.com/v1/tools/asr')
  assert.equal(DEEPSEEK_ASR_REF, 'DEEPSEEK_API_KEY')
})

test('the DSH environment reference wins over a previously saved HTTP key', async () => {
  const store = mockStore({
    resolved: { value: 'dsh-env-key', source: 'file' },
    records: [[RECORD, apiKey('saved-key')]],
  })
  assert.deepEqual(await resolveDeepseekAsrKey(store), { key: 'dsh-env-key', source: 'file' })
  assert.deepEqual(await describeDeepseekAsrKey(store), { configured: true, source: 'file', writable: true })
})

test('a key saved for the HTTP mode is the fallback when the reference is not configured', async () => {
  const store = mockStore({ records: [[RECORD, apiKey('saved-key')]] })
  assert.deepEqual(await resolveDeepseekAsrKey(store), { key: 'saved-key', source: 'saved' })
  assert.deepEqual(await describeDeepseekAsrKey(store), { configured: false, source: null, writable: true })
})

test('describe falls back to resolving when the store has no describe', async () => {
  const store = mockStore({ resolved: { value: 'dsh-env-key', source: 'env' } })
  delete store.describe
  assert.deepEqual(await describeDeepseekAsrKey(store), { configured: true, source: 'env', writable: false })
})

test('a failing resolve falls through to the saved record instead of throwing', async () => {
  const store = mockStore({ records: [[RECORD, apiKey('saved-key')]] })
  store.resolve = async () => { throw new Error('reference unavailable') }
  assert.deepEqual(await resolveDeepseekAsrKey(store), { key: 'saved-key', source: 'saved' })
})

test('the Qwen preset is the gateway chat endpoint with qwen3-asr-flash by default', () => {
  assert.equal(QWEN_ASR_URL, 'https://maas.qianwenaiapi.com/compatible-mode/v1/chat/completions')
  assert.equal(QWEN_ASR_DEFAULT_MODEL, 'qwen3-asr-flash')
  assert.equal(QWEN_ASR_REF, 'DASHSCOPE_API_KEY')
})

function qwenStore({ resolved, records = [] } = {}) {
  const map = new Map(records)
  return {
    resolve: async ref => (ref === QWEN_ASR_REF ? resolved : undefined),
    readRecord: async id => map.get(id),
  }
}

test('Qwen key priority: named env var, then saved record, then DASHSCOPE_API_KEY reference', async () => {
  const saved = [[RECORD, apiKey('saved-key')]]
  const withRef = { resolved: { value: 'ref-key', source: 'file' }, records: saved }
  assert.deepEqual(await resolveQwenAsrKey(qwenStore(withRef), ''), { key: 'saved-key', source: 'saved' })
  assert.deepEqual(await resolveQwenAsrKey(qwenStore({ resolved: { value: 'ref-key', source: 'file' } }), ''), { key: 'ref-key', source: 'file' })

  const previous = process.env.MY_QWEN_KEY
  process.env.MY_QWEN_KEY = 'env-key'
  try {
    assert.deepEqual(await resolveQwenAsrKey(qwenStore(withRef), 'MY_QWEN_KEY'), { key: 'env-key', source: 'env' })
  } finally {
    if (previous === undefined) delete process.env.MY_QWEN_KEY
    else process.env.MY_QWEN_KEY = previous
  }
})

test('Qwen key resolves to undefined when nothing is configured anywhere', async () => {
  const previous = process.env[QWEN_ASR_REF]
  delete process.env[QWEN_ASR_REF]
  try {
    assert.equal(await resolveQwenAsrKey(qwenStore(), ''), undefined)
    assert.equal(await resolveQwenAsrKey(undefined, ''), undefined)
  } finally {
    if (previous !== undefined) process.env[QWEN_ASR_REF] = previous
  }
})

test('chat payload transcripts come from string or content-part message content', () => {
  assert.equal(transcriptFromChatPayload({ choices: [{ message: { content: '你好' } }] }), '你好')
  assert.equal(
    transcriptFromChatPayload({ choices: [{ message: { content: [{ type: 'text', text: '你' }, { type: 'text', text: '好' }] } }] }),
    '你好',
  )
  assert.equal(transcriptFromChatPayload({ choices: [{ message: { content: '' } }] }), '')
  assert.equal(transcriptFromChatPayload(null), '')
  assert.equal(transcriptFromChatPayload({}), '')
})

test('nothing configured anywhere resolves to undefined and reports unconfigured', async () => {
  const store = mockStore()
  const envKey = process.env[DEEPSEEK_ASR_REF]
  delete process.env[DEEPSEEK_ASR_REF]
  try {
    assert.equal(await resolveDeepseekAsrKey(store), undefined)
    assert.deepEqual(await describeDeepseekAsrKey(store), { configured: false, source: null, writable: true })
    assert.equal(await resolveDeepseekAsrKey(undefined), undefined)
  } finally {
    if (envKey !== undefined) process.env[DEEPSEEK_ASR_REF] = envKey
  }
})
