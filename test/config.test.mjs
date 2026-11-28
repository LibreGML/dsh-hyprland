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
