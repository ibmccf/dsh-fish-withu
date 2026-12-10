/** At most one prepared clip. A failed lookahead falls back to normal synthesis. */
export function createSpeechLookahead(prepare) {
  let pending = null
  function cancel() {
    pending?.controller.abort()
    pending = null
  }
  return {
    prime(chunk, voiceKey) {
      cancel()
      if (!chunk) return
      const controller = new AbortController()
      const result = Promise.resolve().then(() => {
        controller.signal.throwIfAborted()
        return prepare(chunk, controller.signal)
      }).catch(() => null)
      pending = { chunk, voiceKey, controller, result }
    },
    async take(chunk, voiceKey, signal) {
      if (!pending || pending.chunk !== chunk || pending.voiceKey !== voiceKey) {
        cancel()
        return null
      }
      const { controller, result } = pending
      pending = null
      const abort = () => controller.abort()
      signal?.addEventListener('abort', abort, { once: true })
      if (signal?.aborted) abort()
      try { return await result }
      finally { signal?.removeEventListener('abort', abort) }
    },
    cancel,
  }
}
