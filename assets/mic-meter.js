export function microphoneLevel(samples) {
  let energy = 0
  for (const sample of samples) energy += sample * sample
  const rms = Math.sqrt(energy / Math.max(1, samples.length))
  return Math.max(0, Math.min(1, (20 * Math.log10(rms) + 55) / 55))
}

/** Own a local-only metering stream. No connection to speakers or recognition. */
export function createMicMeter({ open, createContext, update, requestFrame, cancelFrame }) {
  let run = null
  function stop(status = 'idle') {
    const previous = run
    run = null
    if (previous) {
      cancelFrame(previous.frame)
      previous.stream?.getTracks().forEach(track => track.stop())
      if (previous.context) void previous.context.close().catch(() => {})
    }
    update(status, 0)
  }
  async function start() {
    if (run) return
    const current = { frame: 0 }
    run = current
    update('starting', 0)
    try {
      const stream = await open()
      if (run !== current) { stream.getTracks().forEach(track => track.stop()); return }
      current.stream = stream
      for (const track of stream.getAudioTracks()) {
        track.addEventListener('ended', () => { if (run === current) stop('error') }, { once: true })
      }
      const context = current.context = createContext()
      await context.resume()
      if (run !== current) return
      const analyser = context.createAnalyser()
      context.createMediaStreamSource(stream).connect(analyser)
      const samples = new Float32Array(analyser.fftSize)
      let level = 0
      const tick = () => {
        if (run !== current) return
        analyser.getFloatTimeDomainData(samples)
        level = Math.max(microphoneLevel(samples), level * 0.89)
        update('running', level)
        current.frame = requestFrame(tick)
      }
      tick()
    } catch {
      if (run === current) stop('error')
    }
  }
  return { start, stop, get active() { return run !== null } }
}
