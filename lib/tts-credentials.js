const providers = new Set(['minimax', 'azure'])

function recordIds(provider) {
  // The old package name is still a fallback for installs upgraded in place.
  return [`dsh-fish-withu/tts-${provider}`, `dsh-desktop-pet/tts-${provider}`]
}

async function resolveTtsKey(store, provider) {
  const [current, legacy] = recordIds(provider)
  let record = await store.readRecord(current)
  const source = record == null ? 'legacy' : 'current'
  if (source === 'legacy') record = await store.readRecord(legacy)
  if (record?.kind === 'api-key' && record.key) return { key: record.key, source }
}

export async function readTtsKey(store, provider) {
  return (await resolveTtsKey(store, provider))?.key
}

export async function manageTtsCredential(store, body) {
  if (!providers.has(body?.provider)) throw new Error('Unknown speech provider')
  if (!store) throw new Error('The credential store is unavailable')
  const [current, legacy] = recordIds(body.provider)
  try {
    if (body.action === 'set') {
      const secret = typeof body.secret === 'string' ? body.secret.trim() : ''
      if (!secret || secret.length > 4096 || /\s/.test(secret)) throw new Error('Invalid key')
      await store.modifyRecord(current, async () => ({ kind: 'api-key', key: secret }))
    } else if (body.action === 'remove') {
      // Delete the fallback first so removing the current key cannot revive a superseded key.
      await store.deleteRecord(legacy)
      await store.deleteRecord(current)
    } else if (body.action !== 'status') throw new Error('Unknown credential action')

    const { writable } = await store.describeRecord(current)
    const source = (await resolveTtsKey(store, body.provider))?.source ?? null
    return { configured: source !== null, source, writable }
  } catch {
    throw new Error('Could not manage speech credentials')
  }
}
