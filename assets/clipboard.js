// Copy a short string to the OS clipboard from the pet page.
//
// In WebView2's settings dialog `navigator.clipboard.writeText` is not always granted,
// so we fall back to the native host's `Clipboard.SetText` and wait for its `copy-result`.
// Outside the native host (a plain browser tab) only the Clipboard API is available.

/**
 * Copy text via the Web Clipboard API, falling back to a native host bridge when given.
 * Returns true only when the clipboard write actually succeeded.
 */
export async function copyTextToClipboard(text, options = {}) {
  const value = String(text ?? '')
  if (!value) return false
  const clipboard = options.clipboard !== undefined ? options.clipboard : globalThis.navigator?.clipboard
  if (clipboard && typeof clipboard.writeText === 'function') {
    try {
      await clipboard.writeText(value)
      return true
    } catch {
      // Permission denied or insecure context: try the native host next.
    }
  }

  const bridge = options.bridge !== undefined
    ? options.bridge
    : globalThis.chrome && globalThis.chrome.webview
      ? globalThis.chrome.webview
      : null
  if (!bridge || typeof bridge.postMessage !== 'function') return false

  const id = options.id || `copy-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 3000

  return new Promise(resolve => {
    let settled = false
    const finish = ok => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      bridge.removeEventListener?.('message', onMessage)
      resolve(ok === true)
    }
    const onMessage = event => {
      let data = event?.data
      if (typeof data === 'string') {
        try { data = JSON.parse(data) } catch { return }
      }
      if (data && typeof data === 'object' && data.t === 'copy-result' && data.id === id) {
        finish(data.ok === true)
      }
    }
    const timer = setTimeout(() => finish(false), timeoutMs)
    bridge.addEventListener?.('message', onMessage)
    try {
      bridge.postMessage(JSON.stringify({ t: 'copy', id, text: value }))
    } catch {
      finish(false)
    }
  })
}
