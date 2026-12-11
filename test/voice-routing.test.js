import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'
import { agentIsRunning, approvalSessionId, createApprovalTracker, createRunningTracker, createWebSelection, hasPendingApproval, legacyVoiceDestination, normalizeRunning, registerSelectionReports, submitToWebSelection, webVoiceDestination, WEB_SELECTION_UNAVAILABLE } from '../lib/voice-routing.js'

const time = Date.now()

test('Web selection and the two legacy choices resolve independently', async () => {
  const used = { id: 'A' }
  const newest = { id: 'C' }
  const roots = [used, newest]
  const selection = createWebSelection()
  selection.report({ sessionId: 'B', selectedAt: time }, time)
  assert.equal(legacyVoiceDestination('', 'A', roots), used)
  assert.equal(legacyVoiceDestination('', 'closed', roots), newest)
  assert.equal(legacyVoiceDestination('C', 'A', roots), newest)
  assert.equal(legacyVoiceDestination('closed', 'A', roots), undefined)

  const sent = []
  const route = { isArchived: () => false, prompt: async (...args) => { sent.push(args) } }
  assert.equal(webVoiceDestination(selection, route), 'B')
  assert.deepEqual(sent, [], 'preview never prompts or resumes an Agent')
  assert.deepEqual(await submitToWebSelection(selection, route, 'hello'), { ok: true })
  assert.deepEqual(sent, [['B', 'hello']]) // B need not have a live Agent or have processed a message.
})

test('Web selection changes announce themselves, and the handler can be rebound', () => {
  const seen = []
  const selection = createWebSelection(id => seen.push(id))
  selection.report({ sessionId: 'A', selectedAt: time }, time)
  selection.report({ sessionId: 'A', selectedAt: time + 1 }, time + 1) // same session: no announce
  selection.report({ sessionId: 'B', selectedAt: time }, time + 1) // stale: no announce
  selection.report({ sessionId: null, selectedAt: time + 2 }, time + 2)
  assert.deepEqual(seen, ['A', null])
  const rebound = []
  selection.onChange = id => rebound.push(id)
  selection.report({ sessionId: 'C', selectedAt: time + 3 }, time + 3)
  assert.deepEqual(rebound, ['C'])
  assert.deepEqual(seen, ['A', null], 'the replaced handler stays replaced')
})

test('running flags normalise from events and Agent shapes', () => {
  assert.equal(normalizeRunning(true), true)
  assert.equal(normalizeRunning('running'), true)
  assert.equal(normalizeRunning('idle'), false)
  assert.equal(normalizeRunning({ status: 'running' }), true)
  assert.equal(normalizeRunning({ running: false }), false)
  assert.equal(normalizeRunning('mystery'), null)
  assert.equal(normalizeRunning(undefined), null)
  assert.equal(agentIsRunning({ status: 'running' }), true)
  assert.equal(agentIsRunning({ status: 'idle' }), false)
  assert.equal(agentIsRunning({}), null)
  assert.equal(agentIsRunning(null), null)
})

test('running tracker follows status flips, disposal and Agent sync', () => {
  const tracker = createRunningTracker()
  assert.equal(tracker.isRunning('A'), false)
  tracker.note('A', true)
  assert.equal(tracker.isRunning('A'), true)
  tracker.note('A', 'idle')
  assert.equal(tracker.isRunning('A'), false)
  tracker.syncAgents([{ id: 'B', status: 'running' }, { agent: { id: 'C', status: 'idle' } }, { id: 'D' }])
  assert.equal(tracker.isRunning('B'), true)
  assert.equal(tracker.isRunning('C'), false)
  assert.equal(tracker.isRunning('D'), false, 'an Agent that does not answer stays unknown, hence not running')
  tracker.forget('B')
  assert.equal(tracker.isRunning('B'), false)
  tracker.note('', true)
  tracker.note('E', 'mystery')
  assert.equal(tracker.isRunning('E'), false)
})

test('approval requests give up their session id from every plausible home', () => {
  assert.equal(approvalSessionId({ sessionId: 'A' }), 'A')
  assert.equal(approvalSessionId({ agent: { id: 'B' } }), 'B')
  assert.equal(approvalSessionId({ session: { id: 'C' } }), 'C')
  assert.equal(approvalSessionId({ request: { sessionId: 'D' } }), 'D')
  assert.equal(approvalSessionId({ request: { agent: { id: 'E' } } }), 'E')
  assert.equal(approvalSessionId({}, { agent: { id: 'F' } }), 'F', 'falls back to the scoped listener context')
  assert.equal(approvalSessionId('G'), 'G')
  assert.equal(approvalSessionId({ sessionId: '' }), null)
  assert.equal(approvalSessionId({}), null)
  assert.equal(approvalSessionId(null), null)
  assert.equal(approvalSessionId(undefined, undefined), null)
})

test('approval tracker counts concurrent requests per session', () => {
  const tracker = createApprovalTracker()
  assert.equal(tracker.isPending('A'), false)
  tracker.note('A', 1)
  tracker.note('A', 1)
  assert.equal(tracker.isPending('A'), true)
  tracker.note('A', -1)
  assert.equal(tracker.isPending('A'), true, 'one answer still outstanding')
  tracker.note('A', -1)
  assert.equal(tracker.isPending('A'), false)
  tracker.note('A', -1)
  assert.equal(tracker.isPending('A'), false, 'never below zero')
  tracker.note('B', 1)
  tracker.forget('B')
  assert.equal(tracker.isPending('B'), false)
  tracker.note('', 1)
  assert.equal(tracker.size, 0)
})

test('gateway pending events answer permission for the destination session only', () => {
  const events = [
    { event: 'approval/request', agentId: 'A' },
    { event: 'user-questions/request', agentId: 'B' },
    { event: 'approval/request', agentId: 'C' },
  ]
  assert.equal(hasPendingApproval(events, 'A'), true)
  assert.equal(hasPendingApproval(events, 'B'), false, 'a user question is not a permission request')
  assert.equal(hasPendingApproval(events, 'C'), true)
  assert.equal(hasPendingApproval(events, 'missing'), false)
  assert.equal(hasPendingApproval([], 'A'), false)
  assert.equal(hasPendingApproval(undefined, 'A'), false)
  assert.equal(hasPendingApproval(null, 'A'), false)
  assert.equal(hasPendingApproval(events, ''), false)
  assert.equal(hasPendingApproval([{ agentId: 'A' }], 'A'), false, 'event name must match')
})

test('invalid or old reports do not replace a newer Web choice; absence clears it', () => {
  const selection = createWebSelection()
  assert.equal(selection.report({ sessionId: 'B', selectedAt: time }, time), true)
  assert.equal(selection.report({ sessionId: 'A', selectedAt: time - 1 }, time), true)
  assert.equal(selection.report({ sessionId: '', selectedAt: time + 1 }, time), false)
  assert.equal(selection.report({ sessionId: 'C', selectedAt: time + 60_000 }, time), false)
  assert.equal(selection.sessionId, 'B')
  assert.equal(selection.report({ sessionId: null, selectedAt: time + 1 }, time), true)
  assert.equal(selection.sessionId, null)
})

test('a missing, archived or deleted Web target never sends to another session', async () => {
  const selection = createWebSelection()
  const calls = []
  const route = {
    isArchived: id => id === 'archived',
    prompt: async id => {
      calls.push(id)
      throw Object.assign(new Error('gone'), { code: 'session/not-found' })
    },
  }
  assert.equal((await submitToWebSelection(selection, route, 'hello')).code, WEB_SELECTION_UNAVAILABLE)
  selection.report({ sessionId: 'archived', selectedAt: time }, time)
  assert.equal(webVoiceDestination(selection, route), null)
  assert.equal((await submitToWebSelection(selection, route, 'hello')).code, WEB_SELECTION_UNAVAILABLE)
  assert.deepEqual(calls, [])
  selection.report({ sessionId: 'deleted', selectedAt: time + 1 }, time)
  assert.equal((await submitToWebSelection(selection, route, 'hello')).code, WEB_SELECTION_UNAVAILABLE)
  assert.deepEqual(calls, ['deleted'])
})

test('Web client reports main conversation changes before any message, and unsubscribes on dispose', async () => {
  const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  const window = new EventTarget()
  const document = new EventTarget()
  document.visibilityState = 'visible'
  let bundle
  window.__ModuleLoader__ = { load: entry => { bundle = entry } }
  const selection = createWebSelection()
  let route
  registerSelectionReports({ fetch: { register: entry => { route = entry } } }, selection)
  assert.equal(route.path, '/api/fish-withu/selected-session')
  assert.deepEqual(route.methods, ['POST'])
  const pending = []
  const reports = []
  const fetch = (path, init) => {
    assert.equal(`/${path}`, route.path)
    assert.equal(init.credentials, 'same-origin')
    reports.push(JSON.parse(init.body).sessionId)
    const request = new Request(`http://127.0.0.1/${path}`, init)
    const response = route.fetch(request)
    pending.push(response)
    return response
  }
  vm.runInNewContext(source, { window, document, performance, AbortController, AbortSignal, fetch, setTimeout, clearTimeout, console })
  assert.equal(bundle.id, 'dsh-fish-withu')
  const flush = async () => {
    for (const response of await Promise.all(pending.splice(0))) assert.equal(response.status, 204)
  }
  let sessionId = 'A'
  let listener
  let reset
  let dispose
  bundle.factory().apply({
    uiSession: { adapter: { current: {
      getSnapshot: () => ({ key: sessionId }),
      subscribe: callback => { listener = callback; return () => { listener = null } },
    } } },
    effect: install => { dispose = install() },
    on: (event, callback) => {
      assert.equal(event, 'connection/reset')
      reset = callback
      return () => { reset = null }
    },
  })
  await flush()
  assert.equal(selection.sessionId, 'A')
  sessionId = 'B'
  listener()
  listener()
  await flush()
  assert.equal(selection.sessionId, 'B')
  document.visibilityState = 'hidden'
  sessionId = 'C'
  listener()
  assert.equal(selection.sessionId, 'B')
  document.visibilityState = 'visible'
  document.dispatchEvent(new Event('visibilitychange'))
  await flush()
  assert.equal(selection.sessionId, 'C')
  reset()
  sessionId = undefined
  listener()
  await flush()
  assert.equal(selection.sessionId, null)
  dispose()
  window.dispatchEvent(new Event('focus'))
  assert.equal(listener, null)
  assert.equal(reset, null)
  assert.deepEqual(reports, ['A', 'B', 'C', 'C', null])
})
