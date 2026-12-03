/**
 * hypr_act volume: the default-sink path has to clamp and honour mute:false.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { changeVolume } from '../lib/desktop/act.js'

const NL = String.fromCharCode(10)
const root = mkdtempSync(join(tmpdir(), 'dsh-vol-'))
const bin = join(root, 'bin')
mkdirSync(bin)
const log = join(root, 'calls.log')
// The fake answers like wpctl: a fixed 53% and no mute.
writeFileSync(join(bin, 'wpctl'), [
  '#!/bin/sh',
  'echo "$@" >> ' + log,
  'case "$1" in',
  '  get-volume) echo "Volume: 0.53" ;;',
  'esac',
  'exit 0',
  '',
].join(NL), { mode: 0o755 })
const env = { ...process.env, PATH: bin }
const calls = () => { try { return readFileSync(log, 'utf8').trim().split(NL) } catch { return [] } }

test('a relative step on the default sink is clamped to 0-100', async () => {
  // Measured before: delta 200 from 53% wrote %+200, so the sink went to 253%.
  rmSync(log, { force: true })
  await changeVolume(env, { delta: 200 })
  assert.ok(calls().includes('set-volume @DEFAULT_AUDIO_SINK@ 1'), 'no clamp to 1.0: ' + calls().join(' | '))
  rmSync(log, { force: true })
  await changeVolume(env, { delta: -200 })
  assert.ok(calls().includes('set-volume @DEFAULT_AUDIO_SINK@ 0'), 'no clamp to 0: ' + calls().join(' | '))
})

test('mute:false unmutes the default sink', async () => {
  rmSync(log, { force: true })
  await changeVolume(env, { mute: false })
  assert.ok(calls().includes('set-mute @DEFAULT_AUDIO_SINK@ 0'), 'no unmute: ' + calls().join(' | '))
  assert.ok(!calls().includes('set-mute @DEFAULT_AUDIO_SINK@ toggle'), 'unmute still toggles')
})

test('mute:true mutes explicitly, not by toggling', async () => {
  rmSync(log, { force: true })
  await changeVolume(env, { mute: true })
  assert.ok(calls().includes('set-mute @DEFAULT_AUDIO_SINK@ 1'), 'mute:true did not mute: ' + calls().join(' | '))
})

test('an unreadable delta is refused', async () => {
  await assert.rejects(() => changeVolume(env, { delta: 'abc' }), (error) => {
    assert.equal(error.code, 'INVALID_ARGUMENT')
    return true
  })
})

test('percent keeps its own clamp and refusal', async () => {
  rmSync(log, { force: true })
  await changeVolume(env, { percent: 150 })
  assert.ok(calls().includes('set-volume @DEFAULT_AUDIO_SINK@ 1'), 'percent 150 did not clamp: ' + calls().join(' | '))
  await assert.rejects(() => changeVolume(env, { percent: 'abc' }), (error) => {
    assert.equal(error.code, 'INVALID_ARGUMENT')
    return true
  })
})

test.after(() => rmSync(root, { recursive: true, force: true }))