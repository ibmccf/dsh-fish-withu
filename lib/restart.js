/** Leave the caller time to receive its acknowledgement before its server is torn down. */
export function createRestartRequest({ restart, onError, delay = 150, schedule = setTimeout, cancel = clearTimeout }) {
  let pending = false
  let timer
  return {
    request() {
      if (pending) return { ok: true, alreadyRequested: true }
      if (typeof restart !== 'function') throw new Error('This DSH version does not support restarting this plugin in place.')
      pending = true
      timer = schedule(async () => {
        timer = undefined
        try { await restart() }
        catch (error) { onError(error) }
        finally { pending = false }
      }, delay)
      return { ok: true }
    },
    dispose() {
      if (timer !== undefined) cancel(timer)
      timer = undefined
      pending = false
    },
  }
}
