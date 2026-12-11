/** Apply the output queue policy at the common entry point for speech batches. */
export function prepareSpeechBatch(batch, { preventInterrupt, busy }) {
  const chunks = Array.isArray(batch?.chunks)
    ? batch.chunks.filter(chunk => chunk && typeof chunk.text === 'string' && chunk.text.length > 0)
    : []
  // An empty batch has nothing to display. A listening cue is time-sensitive:
  // it would be misleading to play "I'm listening" after older speech finishes.
  if (!chunks.length || (preventInterrupt && busy && batch.listeningCue === true)) {
    return { chunks: [], replace: false }
  }
  return { chunks, replace: batch.interrupt === true && !preventInterrupt }
}

/** Skipping one message drops all of its own segments; the messages queued behind it stay. */
export function dropSpeechBatch(queue, batch) {
  return queue.filter(chunk => chunk?.batch !== batch)
}

/** A message can preview its own next segment, never the next message in the queue. */
export function nextSpeechSegment(current, next) {
  return current?.batch && current.batch === next?.batch ? next : null
}

/** Use the actual playback clock, not time since the request or synthesis started. */
export function isBubbleLeadWindow(leadSeconds, duration, elapsed, readable) {
  return readable && leadSeconds > 0 && Number.isFinite(duration) && duration > 0
    && Number.isFinite(elapsed) && elapsed >= 0 && elapsed < duration && duration - elapsed <= leadSeconds
}
