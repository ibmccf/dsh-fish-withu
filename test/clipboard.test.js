import assert from 'node:assert/strict'
import test from 'node:test'
import { copyTextToClipboard } from '../assets/clipboard.js'

function fakeBridge(onPost) {
  const listeners = new Set()
  const sent = []
  return {
    sent,
    listenerCount: () => listeners.size,
    postMessage(raw) { sent.push(JSON.parse(raw)); onPost?.(JSON.parse(raw)) },
    addEventListener(type, fn) { if (type === 'message') listeners.add(fn) },
    removeEventListener(type, fn) { if (type === 'message') listeners.delete(fn) },
    emit(data) { for (const fn of [...listeners]) fn({ data }) },
  }
}

test('Web Clipboard API success returns true without touching the native bridge', async () => {
  const bridge = fakeBridge()
  const ok = await copyTextToClipboard('http://127.0.0.1:1234/pet/?view=overlay', {
    clipboard: { writeText: async text => { assert.equal(text, 'http://127.0.0.1:1234/pet/?view=overlay') } },
    bridge,
  })
  assert.equal(ok, true)
  assert.equal(bridge.sent.length, 0)
})

test('Web Clipboard API rejection falls back to the native host copy-result', async () => {
  let bridge
  bridge = fakeBridge(msg => {
    assert.equal(msg.t, 'copy')
    assert.equal(msg.text, 'obs-url')
    setTimeout(() => bridge.emit(JSON.stringify({ t: 'copy-result', id: msg.id, ok: true })), 5)
  })
  const ok = await copyTextToClipboard('obs-url', {
    clipboard: { writeText: async () => { throw new Error('NotAllowedError') } },
    bridge,
  })
  assert.equal(ok, true)
  assert.equal(bridge.listenerCount(), 0)
})

test('native host reporting ok:false yields false and ignores other copy ids', async () => {
  let bridge
  bridge = fakeBridge(msg => {
    setTimeout(() => bridge.emit({ t: 'copy-result', id: 'someone-else', ok: true }), 1)
    setTimeout(() => bridge.emit({ t: 'copy-result', id: msg.id, ok: false }), 10)
  })
  const ok = await copyTextToClipboard('obs-url', { clipboard: null, bridge })
  assert.equal(ok, false)
  assert.equal(bridge.listenerCount(), 0)
})

test('missing clipboard and missing bridge returns false immediately', async () => {
  assert.equal(await copyTextToClipboard('obs-url', { clipboard: null, bridge: null }), false)
  assert.equal(await copyTextToClipboard('', { clipboard: null, bridge: null }), false)
})

test('a silent bridge times out cleanly', async () => {
  const bridge = fakeBridge()
  const ok = await copyTextToClipboard('obs-url', { clipboard: null, bridge, timeoutMs: 20 })
  assert.equal(ok, false)
  assert.equal(bridge.listenerCount(), 0)
})
