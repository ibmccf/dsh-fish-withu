// The API key for an HTTP speech-recognition endpoint, kept in the DSH credential store instead of
// settings.json: a recognition key is a secret, and the store is where this profile keeps its others.
const RECORD = 'dsh-fish-withu/asr-http'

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
