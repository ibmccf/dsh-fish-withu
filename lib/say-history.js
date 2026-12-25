/**
 * Short-lived memory of what was just said, keyed by the calling path.
 *
 * `pet_say` (the model's own tool) and the game companion's chat mirror both end
 * at the same `say()`. Without a shared record, a reply written both ways is read
 * twice. Keep a small window and only suppress a repeat from a *different* origin:
 * a player who asks "say that again" and gets the same line from the same path
 * must still hear it.
 */
export function createSayHistory({ windowMs = 30_000, limit = 80 } = {}) {
  const rows = []
  const prune = now => {
    while (rows.length > 0 && now - rows[0].at > windowMs) rows.shift()
  }
  return {
    /** Return the earlier row when `text` was just said by another origin, else null. */
    duplicate(text, origin, now = Date.now()) {
      if (!origin) return null
      prune(now)
      return rows.find(row => row.origin !== origin && row.text === text) || null
    },
    /** Remember a line that actually produced at least one bubble. */
    remember(text, origin, now = Date.now()) {
      if (!origin) return
      prune(now)
      rows.push({ text, origin, at: now })
      if (rows.length > limit) rows.splice(0, rows.length - limit)
    },
    snapshot() {
      return rows.map(row => ({ ...row }))
    },
  }
}
