/**
 * The pactl backend: what runs when wireplumber is not installed.
 *
 * wpctl is preferred, so the pactl path is the one nobody exercises: a fake
 * pactl pins the arguments it has to receive.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { audioBackend, listAudioDevices, changeAudioVolume, setDefaultAudioDevice } from '../lib/desktop/audio.js'

const NL = String.fromCharCode(10)
const TAB = String.fromCharCode(9)
const root = mkdtempSync(join(tmpdir(), 'dsh-pactl-'))
const bin = join(root, 'bin')
mkdirSync(bin)
const log = join(root, 'calls.log')

// The fake answers from files: a printf inside a shell script mangles the tabs
// and the newlines the real output carries.
const shortSinks = ['57', 'alsa_output.pci', 'PipeWire', 's32le 2ch', 'IDLE'].join(TAB) + NL
const shortSources = ['58', 'alsa_input.pci', 'PipeWire', 's32le 2ch', 'IDLE'].join(TAB) + NL
const detailedSinks = ['Sink #57', TAB + 'Description: Built-in Audio', TAB + 'Mute: no', TAB + 'Volume: front-left: 34459 /  53% / -16.00 dB'].join(NL) + NL
const detailedSources = ['Source #58', TAB + 'Description: Built-in Mic', TAB + 'Mute: yes', TAB + 'Volume: mono: 65536 / 100%'].join(NL) + NL
const write = (name, text) => writeFileSync(join(root, name), text)
write('short-sinks.txt', shortSinks)
write('short-sources.txt', shortSources)
write('sinks.txt', detailedSinks)
write('sources.txt', detailedSources)
write('default-sink.txt', 'alsa_output.pci' + NL)
write('default-source.txt', 'alsa_input.pci' + NL)

writeFileSync(join(bin, 'pactl'), [
  '#!/bin/sh',
  'echo "$@" >> ' + log,
  'case "$*" in',
  '  "list short sinks") /bin/cat ' + join(root, 'short-sinks.txt') + ' ;;',
  '  "list short sources") /bin/cat ' + join(root, 'short-sources.txt') + ' ;;',
  '  "list sinks") /bin/cat ' + join(root, 'sinks.txt') + ' ;;',
  '  "list sources") /bin/cat ' + join(root, 'sources.txt') + ' ;;',
  '  "get-default-sink") /bin/cat ' + join(root, 'default-sink.txt') + ' ;;',
  '  "get-default-source") /bin/cat ' + join(root, 'default-source.txt') + ' ;;',
  'esac',
  'exit 0',
  '',
].join(NL), { mode: 0o755 })

const env = { ...process.env, PATH: bin }
const calls = () => readFileSync(log, 'utf8').trim().split(NL)

test('wpctl missing means the pactl backend is used', async () => {
  assert.equal(await audioBackend(env), 'pactl')
  const sinks = await listAudioDevices(env, 'sink')
  assert.equal(sinks.backend, 'pactl')
  assert.equal(sinks.count, 1)
  assert.equal(sinks.devices[0].id, 57)
  assert.equal(sinks.devices[0].description, 'Built-in Audio')
  assert.equal(sinks.devices[0].percent, 53)
  assert.equal(sinks.devices[0].muted, false)
  // pactl names the default apart: hard-coding false made every device look
  // unused, so a caller could not tell which sink was playing.
  assert.equal(sinks.devices[0].default, true, 'the pactl default was not detected')
})

test('a source is listed from pactl too', async () => {
  const sources = await listAudioDevices(env, 'source')
  assert.equal(sources.count, 1)
  assert.equal(sources.devices[0].class, 'audio/source')
  assert.equal(sources.devices[0].description, 'Built-in Mic')
  assert.equal(sources.devices[0].muted, true)
  assert.equal(sources.devices[0].percent, 100)
  assert.equal(sources.devices[0].default, true)
})

test('volume and mute reach pactl with the right arguments', async () => {
  rmSync(log, { force: true })
  await changeAudioVolume(env, 'sink', '57', { percent: 40 })
  await changeAudioVolume(env, 'sink', '57', { delta: 5 })
  await changeAudioVolume(env, 'source', '58', { mute: true })
  await changeAudioVolume(env, 'sink', '57', { delta: -200 })
  await changeAudioVolume(env, 'sink', '57', { percent: 150 })
  const lines = calls()
  // A percent is absolute, a delta becomes a value clamped to 0-100, mute
  // toggles, and an over-range percent clamps too.
  assert.ok(lines.includes('set-sink-volume 57 40%'), 'no absolute volume: ' + lines.join(' | '))
  assert.ok(lines.includes('set-sink-volume 57 58%'), 'no clamped delta from 53: ' + lines.join(' | '))
  assert.ok(lines.includes('set-source-mute 58 toggle'), 'no mute: ' + lines.join(' | '))
  assert.ok(lines.includes('set-sink-volume 57 0%'), 'no lower clamp: ' + lines.join(' | '))
  assert.ok(lines.includes('set-sink-volume 57 100%'), 'no upper clamp: ' + lines.join(' | '))
})

test('the default device is set through pactl', async () => {
  rmSync(log, { force: true })
  try {
    await setDefaultAudioDevice(env, 'sink', '57')
  } catch {
    /* pactl cannot set a default in every version */
  }
  const lines = calls()
  assert.ok(lines.some((line) => line.startsWith('set-default-sink')), 'no set-default-sink: ' + lines.join(' | '))
})

test.after(() => rmSync(root, { recursive: true, force: true }))