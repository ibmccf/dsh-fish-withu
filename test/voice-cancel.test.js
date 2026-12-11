import assert from 'node:assert/strict'
import test from 'node:test'
import { cancelOnClickEnabled, voiceCancelTarget } from '../assets/voice-cancel.js'

test('cancel-on-click defaults on and only an explicit off disables it', () => {
  assert.equal(cancelOnClickEnabled(undefined), true)
  assert.equal(cancelOnClickEnabled({}), true)
  assert.equal(cancelOnClickEnabled({ cancelOnClick: true }), true)
  assert.equal(cancelOnClickEnabled({ cancelOnClick: false }), false)
})

test('a tap cancels whichever voice activity is actually in flight', () => {
  assert.equal(voiceCancelTarget({ talkActive: true }), 'talk-hold')
  assert.equal(voiceCancelTarget({ talkBusy: true }), 'talk')
  assert.equal(voiceCancelTarget({ wakeCollecting: true }), 'wake')
  assert.equal(voiceCancelTarget({ wakeSubmitting: true }), 'wake')
  // The held press outranks everything: its release is what ends the turn.
  assert.equal(voiceCancelTarget({ talkActive: true, talkBusy: true, wakeCollecting: true }), 'talk-hold')
  assert.equal(voiceCancelTarget({ talkBusy: true, wakeCollecting: true }), 'talk')
})

test('idle and wake-word searching are ordinary clicks, not cancels', () => {
  assert.equal(voiceCancelTarget({}), null)
  assert.equal(voiceCancelTarget({ wakeActive: true }), null, 'searching for the wake word is not an input yet')
  assert.equal(voiceCancelTarget({ wakeActive: true, wakeBusy: true }), null, 'a search cycle carries no input to cancel')
  assert.equal(voiceCancelTarget(null), null)
  assert.equal(voiceCancelTarget(undefined), null)
})
