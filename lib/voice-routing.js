export const FOLLOW_WEB_SELECTION = '@web-selected'
export const WEB_SELECTION_UNAVAILABLE = 'web-selection-unavailable'

/** Keep the newest browser selection even if rapid navigation requests arrive out of order. */
export function createWebSelection(onChange) {
  let sessionId = null
  let selectedAt = -Infinity
  // Rebindable: the host reuses a selection across an in-place restart, and the new fiber
  // must hear changes instead of the dead closure the selection was created with.
  let changeHandler = typeof onChange === 'function' ? onChange : null
  const selection = {
    get sessionId() { return sessionId },
    get onChange() { return changeHandler },
    set onChange(handler) { changeHandler = typeof handler === 'function' ? handler : null },
    report(update, now = Date.now()) {
      if (!update || typeof update !== 'object') return false
      const { sessionId: id, selectedAt: time } = update
      if (id !== null && (typeof id !== 'string' || !id || id.length > 256 || id.trim() !== id)) return false
      if (!Number.isFinite(time) || Math.abs(time - now) > 30_000) return false
      if (time >= selectedAt) {
        const previous = sessionId
        sessionId = id
        selectedAt = time
        if (previous !== sessionId && changeHandler) {
          try { changeHandler(sessionId) } catch { /* a listener must not break reporting */ }
        }
      }
      return true
    },
  }
  return selection
}

/** Normalise the many shapes a running flag arrives in; null means "not answered here". */
export function normalizeRunning(value) {
  if (typeof value === 'boolean') return value
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase()
    if (text === 'running' || text === 'busy' || text === 'active' || text === 'working') return true
    if (text === 'idle' || text === 'stopped' || text === 'done' || text === 'finished' || text === 'waiting') return false
    return null
  }
  if (value && typeof value === 'object') {
    for (const key of ['running', 'isRunning', 'busy', 'isBusy', 'status', 'state']) {
      if (key in value) {
        const running = normalizeRunning(value[key])
        if (running !== null) return running
      }
    }
  }
  return null
}

/** Whether a live Agent is mid-turn, when the object itself answers; null when it does not. */
export function agentIsRunning(agent) {
  if (!agent || typeof agent !== 'object') return null
  for (const key of ['status', 'state', 'running', 'isRunning', 'busy', 'isBusy']) {
    if (key in agent) {
      const running = normalizeRunning(agent[key])
      if (running !== null) return running
    }
  }
  return null
}

/**
 * Running state per session, fed by `api-session/status` / `agent/status`. Only running
 * sessions are kept, so an idle session and an unknown one both read as not running.
 */
export function createRunningTracker() {
  const running = new Map()
  const validId = id => (typeof id === 'string' && id ? id : null)
  const note = (id, value) => {
    const key = validId(id)
    const state = normalizeRunning(value)
    if (!key || state === null) return false
    if (state) running.set(key, true)
    else running.delete(key)
    return true
  }
  return {
    note,
    forget(id) { const key = validId(id); if (key) running.delete(key) },
    isRunning(id) { return running.get(validId(id)) === true },
    syncAgents(agents) {
      for (const entry of agents ?? []) {
        const agent = entry?.agent ?? entry
        if (!agent || agent.id === undefined || agent.id === null) continue
        note(String(agent.id), agentIsRunning(agent))
      }
    },
    clear() { running.clear() },
    get size() { return running.size },
  }
}

/**
 * The session an approval request belongs to. The request payload's exact shape is
 * the approval service's business, so every plausible home for the id is checked —
 * the request itself, a nested request, then the Agent-scoped listener context.
 */
export function approvalSessionId(req, scope) {
  if (typeof req === 'string' && req) return req
  const candidates = [
    req?.sessionId, req?.sessionID, req?.agentId,
    req?.agent?.id, req?.session?.id, req?.target?.id,
    req?.request?.sessionId, req?.request?.agent?.id, req?.request?.session?.id,
    scope?.sessionId, scope?.agentId, scope?.agent?.id, scope?.session?.id,
  ]
  for (const candidate of candidates) {
    if (candidate !== undefined && candidate !== null && candidate !== '') return String(candidate)
  }
  return null
}

/**
 * Does the gateway's pending-remote-events list hold an unanswered permission
 * request for this session? This is the ground truth the GUI approval card runs
 * on — a Host waterfall listener downstream of the answering peer may never be
 * called at all, so the indicator asks the registry instead.
 */
export function hasPendingApproval(events, sessionId) {
  if (!sessionId || !Array.isArray(events)) return false
  return events.some(entry => entry?.event === 'approval/request' && String(entry?.agentId ?? '') === String(sessionId))
}

/**
 * Sessions with a permission approval awaiting its answer, counted: an agent can
 * have more than one in flight, and the "!!申请权限!!" indicator only clears when
 * the last one settles.
 */
export function createApprovalTracker() {
  const counts = new Map()
  const validId = id => (typeof id === 'string' && id ? id : null)
  return {
    note(id, delta) {
      const key = validId(id)
      if (!key) return false
      const next = Math.max(0, (counts.get(key) ?? 0) + (delta === -1 ? -1 : 1))
      if (next === 0) counts.delete(key)
      else counts.set(key, next)
      return true
    },
    isPending(id) { return (counts.get(validId(id)) ?? 0) > 0 },
    forget(id) { const key = validId(id); if (key) counts.delete(key) },
    clear() { counts.clear() },
    get size() { return counts.size },
  }
}

/** Mount selection reports on DSH's authenticated shared /api carrier. */
export function registerSelectionReports(connection, selection) {
  if (typeof connection.fetch?.register !== 'function') return
  return connection.fetch.register({
    path: '/api/fish-withu/selected-session',
    methods: ['POST'],
    requestBody: 'buffered',
    async fetch(request) {
      const update = await request.json().catch(() => null)
      if (request.signal.aborted || !selection.report(update)) return new Response(null, { status: 400 })
      return new Response(null, { status: 204 })
    },
  })
}

/** Resolve the existing live-Agent policies without changing their ordering or fallback. */
export function legacyVoiceDestination(target, lastActiveId, roots) {
  const preferred = target || lastActiveId
  return roots.find(agent => String(agent.id ?? '') === preferred) || (target ? undefined : roots.at(-1))
}

export function webVoiceDestination(selection, { isArchived, prompt }) {
  const { sessionId } = selection
  return sessionId && prompt && !isArchived(sessionId) ? sessionId : null
}

/** Send only to the selected session, including a cold conversation opened but not yet activated. */
export async function submitToWebSelection(selection, route, text) {
  const sessionId = webVoiceDestination(selection, route)
  const { isArchived, prompt } = route
  const unavailable = {
    ok: false, code: WEB_SELECTION_UNAVAILABLE, reason: '请先在 DSH 打开一个可发送的会话',
  }
  if (!sessionId) return unavailable
  try {
    await prompt(sessionId, text)
    return { ok: true }
  } catch (error) {
    if (error?.code === 'session/not-found' || isArchived(sessionId)) return unavailable
    return { ok: false, reason: error?.message || String(error) }
  }
}
