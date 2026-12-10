import assert from 'node:assert/strict'
import { test } from 'node:test'
import { manageTtsCredential, readTtsKey } from '../lib/tts-credentials.js'

const current = 'dsh-fish-withu/tts-minimax'
const legacy = 'dsh-desktop-pet/tts-minimax'
const azure = 'dsh-desktop-pet/tts-azure'
const apiKey = key => ({ kind: 'api-key', key })
const body = (action, fields) => ({ provider: 'minimax', action, ...fields })

function mockStore(entries = []) {
  const records = new Map(entries)
  return {
    readRecord: async id => records.get(id),
    describeRecord: async id => ({ configured: records.has(id), writable: true }),
    modifyRecord: async (id, update) => records.set(id, await update(records.get(id))),
    deleteRecord: async id => { records.delete(id) },
  }
}

const saved = { configured: true, source: 'current', writable: true }
const notSet = { configured: false, source: null, writable: true }

test('legacy-only keys are shown as saved, without returning or migrating the key', async () => {
  const store = mockStore([[legacy, apiKey('old-test-key')]])
  assert.equal(await readTtsKey(store, 'minimax'), 'old-test-key')
  assert.deepEqual(await manageTtsCredential(store, body('status')), { ...saved, source: 'legacy' })
  assert.equal(await store.readRecord(current), undefined)
})

test('saving takes precedence over legacy and deletion does not re-enable the old key', async () => {
  const store = mockStore([[legacy, apiKey('old-test-key')], [azure, apiKey('unrelated-test-key')]])
  assert.deepEqual(await manageTtsCredential(store, body('set', { secret: ' new-test-key ' })), saved)
  assert.equal(await readTtsKey(store, 'minimax'), 'new-test-key')
  assert.deepEqual(await manageTtsCredential(store, body('remove')), notSet)
  assert.equal(await readTtsKey(store, 'minimax'), undefined)
  assert.equal(await readTtsKey(store, 'azure'), 'unrelated-test-key')
})

test('a failed legacy deletion leaves the current key in use', async () => {
  const store = mockStore([[legacy, apiKey('old-test-key')], [current, apiKey('new-test-key')]])
  const deleteRecord = store.deleteRecord
  store.deleteRecord = async id => {
    if (id === legacy) throw new Error('Simulated storage failure')
    await deleteRecord(id)
  }
  await assert.rejects(manageTtsCredential(store, body('remove')), /Could not manage/)
  assert.equal(await readTtsKey(store, 'minimax'), 'new-test-key')
  assert.deepEqual(await manageTtsCredential(store, body('status')), saved)
})

test('legacy-only keys can be removed', async () => {
  const store = mockStore([[legacy, apiKey('old-test-key')]])
  assert.deepEqual(await manageTtsCredential(store, body('remove')), notSet)
  assert.equal(await store.readRecord(legacy), undefined)
})

test('an unavailable store fails the status check rather than reporting no key', async () => {
  await assert.rejects(manageTtsCredential(undefined, body('status')), /store is unavailable/)
})

test('a record without an API key does not appear saved', async () => {
  const store = mockStore([[current, { kind: 'api-key', env: {} }]])
  assert.deepEqual(await manageTtsCredential(store, body('status')), notSet)
  assert.equal(await readTtsKey(store, 'minimax'), undefined)
})
