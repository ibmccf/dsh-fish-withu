import assert from 'node:assert/strict'
import test from 'node:test'
import { plainText, splitText, stripInvisible } from '../lib/text.js'

test('an invisible-only message becomes empty before splitting', () => {
  for (const text of ['\u200b', '\u200b\u200b', '\u2060', '\ufeff', '\u00ad', '\u200b \n\t']) {
    assert.equal(plainText(text), '', JSON.stringify(text))
    assert.deepEqual(splitText(plainText(text), 28), [], JSON.stringify(text))
  }
})

test('visible words next to zero-width characters survive', () => {
  assert.equal(stripInvisible('\u200b你\u2060好\ufeff'), '你好')
  assert.equal(plainText('\u200b「你好」'), '「你好」')
  assert.deepEqual(splitText(plainText('\u200b「你好」'), 28), ['「你好」'])
})

test('ZWJ is kept so emoji sequences are not broken', () => {
  assert.equal(stripInvisible('👩\u200d💻'), '👩\u200d💻')
})
