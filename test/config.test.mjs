import test from 'node:test'
import assert from 'node:assert/strict'
import { Config, normalizeConfig } from '../lib/core/config.js'

test('defaults are complete and stable', () => {
  const { value } = Config['~standard'].validate({})
  assert.equal(value.instance, '')
  assert.equal(value.timeouts.socket, 2000)
  assert.equal(value.capture.format, 'jpeg')
  assert.equal(value.capture.attach, 'auto')
  assert.equal(value.safety.allowExit, false)
  assert.equal(value.dryRun, false)
})

test('values are clamped and defaults survive garbage', () => {
  const config = normalizeConfig({
    timeouts: { socket: 1, lua: 'x' },
    capture: { quality: 500, scale: 9 },
    events: { buffer: -5 },
    viewer: { fps: 99 },
  })
  assert.equal(config.timeouts.socket, 100)
  assert.equal(config.timeouts.lua, 3000)
  assert.equal(config.capture.quality, 100)
  assert.equal(config.capture.scale, 1)
  assert.equal(config.events.buffer, 50)
  assert.equal(config.viewer.fps, 30)
})

test('an unknown capture format is reported as a schema issue', () => {
  const result = Config['~standard'].validate({ capture: { format: 'gif' } })
  assert.ok(Array.isArray(result.issues))
  assert.match(result.issues[0].message, /capture\.format/)
})


test('a config path that does not exist is refused, not null', async () => {
  // Measured: hyprctl answers "no such option" while hl.get_config answers
  // nil, so a typo came back as { value: null } and looked like a real value.
  const { configGet } = await import('../lib/hypr/rules.js')
  const { REPLY_MARKER } = await import('../lib/hypr/lua.js')
  // runLua asks with "/repl <code>" and reads the reply after REPLY_MARKER,
  // then configGet confirms the null with a plain "getoption".
  const client = {
    async request(command) {
      // The reply is the prints, then the marker, then the plugin payload.
      if (command.startsWith('/repl')) return REPLY_MARKER + JSON.stringify({ ok: true, value: null })
      return 'no such option'
    },
  }
  await assert.rejects(() => configGet(client, 'no.such.option', {}), (error) => {
    assert.equal(error.code, 'INVALID_ARGUMENT')
    assert.match(error.message, /No config option matched/)
    return true
  })
})
