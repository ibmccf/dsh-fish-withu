/* Tap-to-cancel for speech input, as a decision the page can test without the DOM:
 * is the switch on, and which in-flight voice activity would a tap cancel? */

export function cancelOnClickEnabled(voice) {
  return voice?.cancelOnClick !== false
}

/**
 * What a tap on the pet cancels right now:
 *   'talk-hold' — a held recording (only reachable by a second pointer: the finger
 *                 holding her cannot click again),
 *   'talk'      — recognising the clip a held press just released,
 *   'wake'      — a wake-word turn collecting a command, or sending one.
 * Anything else (idle, merely searching for the wake word) is an ordinary click.
 */
export function voiceCancelTarget(state) {
  if (!state || typeof state !== 'object') return null
  if (state.talkActive) return 'talk-hold'
  if (state.talkBusy) return 'talk'
  if (state.wakeCollecting || state.wakeSubmitting) return 'wake'
  return null
}
