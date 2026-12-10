window.__ModuleLoader__.load({
  id: 'dsh-fish-withu',
  factory() {
    return {
      inject: ['connection', 'uiSession'],
      apply(ctx) {
        ctx.effect(() => {
          const current = ctx.uiSession.adapter.current
          const lifetime = new AbortController()
          let reported
          let revision = 0
          let retryTimer
          const publish = (force = false, attempt = 0) => {
            if (document.visibilityState !== 'visible') return
            const sessionId = current.getSnapshot()?.key ?? null
            if (sessionId === reported && !force) return
            clearTimeout(retryTimer)
            reported = sessionId
            const version = ++revision
            const selectedAt = performance.timeOrigin + performance.now()
            const failed = () => {
              if (lifetime.signal.aborted || revision !== version) return
              reported = undefined
              if (attempt < 3) retryTimer = setTimeout(() => publish(true, attempt + 1), 500 * (2 ** attempt))
              else console.warn('[fish-withu] Could not sync the selected DSH conversation')
            }
            // Relative to the DSH document: Desktop forwards /api through its authenticated Host bridge.
            void fetch('api/fish-withu/selected-session', {
              method: 'POST', credentials: 'same-origin',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ sessionId, selectedAt }),
              signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(5000)]),
            }).then(response => { if (!response.ok) failed() }, failed)
          }
          const refresh = () => publish(true)
          const unsubscribe = current.subscribe(() => publish())
          const reset = ctx.on('connection/reset', refresh)
          document.addEventListener('visibilitychange', refresh)
          window.addEventListener('focus', refresh)
          publish()
          return () => {
            lifetime.abort()
            clearTimeout(retryTimer)
            unsubscribe()
            reset()
            document.removeEventListener('visibilitychange', refresh)
            window.removeEventListener('focus', refresh)
          }
        }, 'fish-withu: report the selected Web conversation')
      },
    }
  },
})
