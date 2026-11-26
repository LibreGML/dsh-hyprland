import test from 'node:test'
import assert from 'node:assert/strict'
import { luaQuote, luaValue, parseReply, wrapCode, wrapDispatch } from '../lib/hypr/lua.js'

test('luaQuote escapes a Lua string literal', () => {
  assert.equal(luaQuote('a"b'), '"a\\"b"')
  assert.equal(luaQuote('a\\b'), '"a\\\\b"')
  assert.equal(luaQuote('a\nb'), '"a\\nb"')
  assert.equal(luaQuote('a\tb'), '"a\\tb"')
  assert.equal(luaQuote(String.fromCharCode(1)), '"\\001"')
})

test('luaValue serializes JSON values as Lua literals', () => {
  assert.equal(luaValue(null), 'nil')
  assert.equal(luaValue(true), 'true')
  assert.equal(luaValue(12), '12')
  assert.equal(luaValue(1.5), '1.5')
  assert.equal(luaValue('x'), '"x"')
  assert.equal(luaValue([1, 2]), '{1, 2}')
  assert.equal(luaValue({ window: 'class:kitty' }), '{["window"] = "class:kitty"}')
})

test('parseReply finds the marker after prints', () => {
  const parsed = parseReply('hello\n__DSH_{"ok":true,"value":1}')
  assert.equal(parsed.found, true)
  assert.equal(parsed.prints, 'hello')
  assert.deepEqual(parsed.value, { ok: true, value: 1 })
})

test('parseReply reports a Lua error prefix', () => {
  const parsed = parseReply('error: boom')
  assert.equal(parsed.found, false)
  assert.equal(parsed.error, 'boom')
})

test('wrapCode embeds the encoder and the user body', () => {
  const chunk = wrapCode('return 1 + 1')
  assert.match(chunk, /__dsh_enc/)
  assert.match(chunk, /return '__DSH_'/)
  assert.match(chunk, /return 1 \+ 1/)
})

test('wrapDispatch routes through hl.dispatch', () => {
  assert.match(wrapDispatch('hl.dsp.no_op()'), /hl\.dispatch\(hl\.dsp\.no_op\(\)\)/)
})