import assert from 'node:assert/strict'
import test from 'node:test'
import {
  BUBBLE_HISTORY_MAX_CHARS,
  formatHistoryTime,
  messageHistoryText,
  pushBubbleHistory,
  truncateHistoryText,
} from '../assets/bubble-history.js'

test('text at or under the limit is shown whole', () => {
  assert.equal(truncateHistoryText('你好，世界'), '你好，世界')
  const exact = '字'.repeat(BUBBLE_HISTORY_MAX_CHARS)
  assert.equal(truncateHistoryText(exact), exact)
})

test('longer text is cut to the limit with an ellipsis as the last character', () => {
  const shown = truncateHistoryText('字'.repeat(BUBBLE_HISTORY_MAX_CHARS + 1))
  assert.equal([...shown].length, BUBBLE_HISTORY_MAX_CHARS)
  assert.ok(shown.endsWith('…'))
  assert.equal(shown.slice(0, -1), '字'.repeat(BUBBLE_HISTORY_MAX_CHARS - 1))
})

test('the cap counts code points, so emoji are not split in half', () => {
  const shown = truncateHistoryText('🐟'.repeat(BUBBLE_HISTORY_MAX_CHARS + 5))
  assert.equal([...shown].length, BUBBLE_HISTORY_MAX_CHARS)
  assert.ok(shown.endsWith('…'))
})

test('empty and non-string text never become entries', () => {
  const history = []
  assert.equal(pushBubbleHistory(history, ''), null)
  assert.equal(pushBubbleHistory(history, '   '), null)
  assert.equal(pushBubbleHistory(history, null), null)
  assert.equal(pushBubbleHistory(history, undefined), null)
  assert.deepEqual(history, [])
})

test('entries keep their time and truncate their text', () => {
  const history = []
  const entry = pushBubbleHistory(history, '字'.repeat(1500), 1700000000000)
  assert.equal(entry.at, 1700000000000)
  assert.equal([...entry.text].length, BUBBLE_HISTORY_MAX_CHARS)
  assert.deepEqual(history, [entry])
})

test('only the most recent entries survive the cap', () => {
  const history = []
  for (let i = 0; i < 5; i++) pushBubbleHistory(history, `第${i}条`, i, 3)
  assert.deepEqual(history.map(entry => entry.text), ['第2条', '第3条', '第4条'])
})

test('the stamp is local YYYY-MM-DD HH:mm:ss', () => {
  const at = new Date(2026, 11, 11, 21, 31, 7).getTime()
  assert.equal(formatHistoryTime(at), '2026-12-11 21:31:07')
  assert.equal(formatHistoryTime('not a date'), '')
})

test('a split message records the whole line, not its bubble segments', () => {
  const chunks = [{ text: '第一段' }, { text: '第二段' }, { text: '第三段' }]
  assert.equal(messageHistoryText({ text: '第一段；第二段。第三段' }, chunks), '第一段；第二段。第三段')
})

test('a line that was never split is its own message text', () => {
  assert.equal(messageHistoryText({ chunks: [{ text: '在听…' }] }, [{ text: '在听…' }]), '在听…')
  assert.equal(messageHistoryText({ text: '   ', chunks: [] }, [{ text: '你好' }]), '你好')
  assert.equal(messageHistoryText({}, []), '')
})

