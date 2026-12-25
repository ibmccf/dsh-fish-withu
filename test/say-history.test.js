import assert from 'node:assert/strict'
import test from 'node:test'
import { createSayHistory } from '../lib/say-history.js'

test('same text from another origin within the window is a duplicate', () => {
  const history = createSayHistory({ windowMs: 30_000 })
  history.remember('在的在的。', 'pet_say', 1_000)
  assert.ok(history.duplicate('在的在的。', 'game-companion', 1_500))
  assert.equal(history.duplicate('在的在的。', 'pet_say', 1_500), null, 'same origin may repeat')
  assert.equal(history.duplicate('另一句话。', 'game-companion', 1_500), null)
})

test('the record expires and unknown origins are never deduped', () => {
  const history = createSayHistory({ windowMs: 30_000 })
  history.remember('在的在的。', 'pet_say', 1_000)
  assert.equal(history.duplicate('在的在的。', 'game-companion', 31_001), null)
  history.remember('在的在的。', '', 40_000)
  assert.equal(history.duplicate('在的在的。', 'game-companion', 40_001), null)
})

test('history is bounded', () => {
  const history = createSayHistory({ windowMs: 30_000, limit: 2 })
  for (let i = 0; i < 4; i++) history.remember(`第${i}句。`, 'pet_say', 1_000 + i)
  assert.equal(history.snapshot().length, 2)
})
