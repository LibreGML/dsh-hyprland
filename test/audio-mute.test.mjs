/**
 * Audio: the mute tri-state, and an invalid delta that must not be guessed.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { changeAudioVolume } from '../lib/desktop/audio.js'

const NL = String.fromCharCode(10)
const TAB = String.fromCharCode(9)
const root = mkdtempSync(join(tmpdir(), 'dsh-mute-'))
const bin = join(root, 'bin')
mkdirSync(bin)
const log = join(root, 'calls.log')
writeFileSync(join(root, 'short-sinks.txt'), ['57','alsa_output.pci','PipeWire','s32le 2ch','IDLE'].join(TAB) + NL)
writeFileSync(join(root, 'sinks.txt'), ['Sink #57', TAB + 'Description: Built-in Audio', TAB + 'Mute: no', TAB + 'Volume: front-left: 34459 /  53% / -16 dB'].join(NL) + NL)
writeFileSync(join(root, 'default-sink.txt'), 'alsa_output.pci' + NL)
writeFileSync(join(bin, 'pactl'), [
  '#!/bin/sh',
  'echo "$@" >> ' + log,
  'case "$*" in',
  '  "list short sinks") /bin/cat ' + join(root, 'short-sinks.txt') + ' ;;',
  '  "list sinks") /bin/cat ' + join(root, 'sinks.txt') + ' ;;',
  '  "get-default-sink") /bin/cat ' + join(root, 'default-sink.txt') + ' ;;',
  'esac',
  'exit 0',
  '',
].join(NL), { mode: 0o755 })
const env = { ...process.env, PATH: bin }
const calls = () => readFileSync(log, 'utf8').trim().split(NL)

test('mute:false unmutes instead of changing the volume', async () => {
  rmSync(log, { force: true })
  await changeAudioVolume(env, 'sink', '57', { mute: false })
  const lines = calls()
  // Measured: mute:false fell through to the volume branch, so asking to
  // unmute lowered the level by the default step instead.
  assert.ok(lines.includes('set-sink-mute 57 0'), 'no unmute: ' + lines.join(' | '))
  assert.ok(!lines.some((l) => l.startsWith('set-sink-volume')), 'mute:false changed the volume: ' + lines.join(' | '))
})

test('mute:true mutes, and omitting it changes the volume', async () => {
  rmSync(log, { force: true })
  await changeAudioVolume(env, 'sink', '57', { mute: true })
  assert.ok(calls().includes('set-sink-mute 57 1'), 'mute:true did not mute: ' + calls().join(' | '))
  rmSync(log, { force: true })
  await changeAudioVolume(env, 'sink', '57', { delta: 5 })
  assert.ok(calls().includes('set-sink-volume 57 58%'), 'no volume: ' + calls().join(' | '))
})

test('an unreadable delta is refused, not guessed', async () => {
  // percent:'abc' already fails; a delta:'abc' silently became 5, so the
  // same mistake was an error in one argument and a change in the other.
  await assert.rejects(() => changeAudioVolume(env, 'sink', '57', { delta: 'abc' }), (error) => {
    assert.equal(error.code, 'INVALID_ARGUMENT')
    return true
  })
  await assert.rejects(() => changeAudioVolume(env, 'sink', '57', { delta: NaN }), (error) => {
    assert.equal(error.code, 'INVALID_ARGUMENT')
    return true
  })
})

test.after(() => rmSync(root, { recursive: true, force: true }))