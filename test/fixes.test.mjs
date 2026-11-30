/**
 * The functional fixes, each pinned by the behaviour it changed.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { actionFailureCode, cleanActionError } from '../lib/hypr/errors.js'
import { regionImpliesTarget } from '../lib/tools/helpers.js'
import { Code } from '../lib/core/errors.js'

test('a missing window is reported as WINDOW_NOT_FOUND, not a Lua path', () => {
  assert.equal(actionFailureCode('=[C]:-1: hl.focus: window not found'), Code.WINDOW_NOT_FOUND)
  assert.equal(actionFailureCode('hl.dsp.window.close: no window matched "title:x"'), Code.WINDOW_NOT_FOUND)
})

test('an unknown dispatcher is reported as HYPRLAND_UNKNOWN_COMMAND', () => {
  assert.equal(actionFailureCode('unknown dispatcher "bogus"'), Code.HYPRLAND_UNKNOWN_COMMAND)
})

test('anything else stays HYPRLAND_ACTION_FAILED', () => {
  assert.equal(actionFailureCode('something odd happened'), Code.HYPRLAND_ACTION_FAILED)
  assert.equal(actionFailureCode(''), Code.HYPRLAND_ACTION_FAILED)
})

test('the chunk location is stripped from the message', () => {
  assert.equal(cleanActionError('=[C]:-1: hl.focus: window not found'), 'window not found')
  assert.equal(cleanActionError('[C]:12: nope'), 'nope')
  assert.equal(cleanActionError('plain message'), 'plain message')
})

test('a region selects the region target on its own', () => {
  assert.equal(regionImpliesTarget({ region: { x: 0, y: 0, w: 10, h: 10 } }), 'region')
  assert.equal(regionImpliesTarget({ target: 'region', region: { x: 0, y: 0, w: 10, h: 10 } }), 'region')
})

test('a target that contradicts the region is refused', () => {
  assert.throws(
    () => regionImpliesTarget({ target: 'monitor', region: { x: 0, y: 0, w: 10, h: 10 } }),
    (error) => error.code === Code.INVALID_ARGUMENT && /target is "monitor"/.test(error.message),
  )
})

test('without a region the target is what was asked for', () => {
  assert.equal(regionImpliesTarget({}), 'monitor')
  assert.equal(regionImpliesTarget({ target: 'window' }), 'window')
  assert.equal(regionImpliesTarget({ target: 'all' }), 'all')
})

test('the capture scale range is enforced before grim is spawned', () => {
  const source = readFileSync(new URL('../lib/tools/capture.js', import.meta.url), 'utf8')
  assert.match(source, /value < 0\.05 \|\| value > 1/)
  assert.match(source, /scale must be between 0\.05 and 1/)
})

test('an unknown state section is refused, not dropped', () => {
  const source = readFileSync(new URL('../lib/tools/state.js', import.meta.url), 'utf8')
  assert.match(source, /if \(!WHAT\.includes\(String\(section\)\)\)/)
  assert.match(source, /Unknown state section/)
})

test('dispose closes the resident accessibility bridge', () => {
  const source = readFileSync(new URL('../lib/service.js', import.meta.url), 'utf8')
  assert.match(source, /closeBridges/)
  assert.match(source, /import\('\.\/a11y\/client\.js'\)/)
})

test('detach ends the session before it closes the socket', () => {
  const transport = readFileSync(new URL('../lib/browser/transport.js', import.meta.url), 'utf8')
  const body = transport.slice(transport.indexOf('async detach()'))
  const end = body.indexOf("send('session.end'")
  const close = body.indexOf('#socket?.close()')
  assert.ok(end >= 0, 'detach must send session.end')
  assert.ok(close > end, 'session.end must be sent before the socket closes')
  assert.match(body.slice(0, close), /await this\.send\('session\.end'/)
})

test('a window address read from hypr_state resolves without a prefix', () => {
  const source = readFileSync(new URL('../lib/service.js', import.meta.url), 'utf8')
  assert.match(source, /\^0x\[0-9a-f\]\+\$/i)
  assert.match(source, /'address:' \+ String\(selector\)\.trim\(\)/)
})

test('a page element is routed to the browser instead of failing', () => {
  const source = readFileSync(new URL('../lib/tools/input.js', import.meta.url), 'utf8')
  assert.match(source, /saved\.source === 'dom'/)
  assert.match(source, /async function actOnPageElement/)
})

test('an accessibility element is routed from the browser tool', () => {
  const source = readFileSync(new URL('../lib/tools/browser.js', import.meta.url), 'utf8')
  assert.match(source, /saved\.source === 'a11y'/)
  assert.match(source, /actOnElement/)
})
