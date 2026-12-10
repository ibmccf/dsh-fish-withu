export const FOLLOW_WEB_SELECTION = '@web-selected'
export const WEB_SELECTION_UNAVAILABLE = 'web-selection-unavailable'

/** Keep the newest browser selection even if rapid navigation requests arrive out of order. */
export function createWebSelection() {
  let sessionId = null
  let selectedAt = -Infinity
  return {
    get sessionId() { return sessionId },
    report(update, now = Date.now()) {
      if (!update || typeof update !== 'object') return false
      const { sessionId: id, selectedAt: time } = update
      if (id !== null && (typeof id !== 'string' || !id || id.length > 256 || id.trim() !== id)) return false
      if (!Number.isFinite(time) || Math.abs(time - now) > 30_000) return false
      if (time >= selectedAt) {
        sessionId = id
        selectedAt = time
      }
      return true
    },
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
