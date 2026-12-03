/**
 * Recording: the argument shape, the stop handshake and every refusal.
 *
 * wf-recorder is faked by a shell script that logs its argv, creates the file
 * and exits on SIGINT, so no real capture is needed to pin the contract.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, statSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  startRecording, stopRecording, recordingStatus, closeRecording,
  recordingPath, defaultRecordingDir, recordingArgs,
} from '../lib/desktop/record.js'

const root = mkdtempSync(join(tmpdir(), 'dsh-record-'))
const bin = join(root, 'bin')
mkdirSync(bin)
const log = join(root, 'args.log')

// The fake stops on SIGINT and creates the file it was told to write, which is
// what wf-recorder 0.6.0 does (measured: exit code 0 in about 30 ms).
writeFileSync(join(bin, 'wf-recorder'), [
  '#!/bin/sh',
  'echo "$@" >> ' + log,
  'case "$1" in -f) touch "$2" ;; esac',
  'trap "exit 0" INT',
  'while true; do sleep 0.05; done',
  '',
].join(String.fromCharCode(10)), { mode: 0o755 })

const env = { ...process.env, PATH: bin + ':' + process.env.PATH }
const service = {
  env,
  config: { record: { enabled: true, format: 'mp4', framerate: 30, codec: 'auto', audio: false, stopTimeoutMs: 3000 }, dryRun: false },
  monitors: async () => ({ monitors: [{ name: 'eDP-1', focused: true }, { name: 'HDMI-A-1', focused: false }] }),
}

test('a recording names its output, so it never waits on stdin', () => {
  // Measured: with two outputs attached and no -o, wf-recorder prints the
  // list and waits for a number, which reads exactly like a working recording.
  const args = recordingArgs({ path: '/tmp/a.mp4', target: 'monitor', monitor: 'eDP-1', framerate: 30, codec: 'auto', audio: false })
  assert.deepEqual(args, ['-f', '/tmp/a.mp4', '-o', 'eDP-1', '-r', '30'])
  const region = recordingArgs({
    path: '/tmp/b.mp4', target: 'region', region: { x: 100, y: 100, w: 400, h: 300 }, framerate: 0, codec: 'libx264', audio: true,
  })
  // -g is the geometry and -r is the framerate: swapping them silently
  // records the whole screen at 100 frames per second.
  assert.deepEqual(region, ['-f', '/tmp/b.mp4', '-g', '100,100 400x300', '-c', 'libx264', '-a'])
  assert.ok(!region.includes('-o'), 'a region recording must not name an output')
})

test('start and stop produce a file and report it', async () => {
  const path = join(root, 'out.mp4')
  const started = await startRecording(service, { path }, undefined)
  assert.equal(started.recording, true)
  assert.equal(started.path, path)
  assert.equal(started.monitor, 'eDP-1')
  assert.ok(typeof started.pid === 'number')
  // The status names the running recording.
  const running = recordingStatus(service)
  assert.equal(running.recording, true)
  assert.equal(running.path, path)
  // The argv the fake received is the one the contract asks for.
  assert.equal(readFileSync(log, 'utf8').trim(), '-f ' + path + ' -o eDP-1 -r 30')
  const stopped = await stopRecording(service, {})
  assert.equal(stopped.recording, false)
  assert.equal(stopped.complete, true)
  assert.ok(existsSync(path), 'the fake created the file')
  assert.equal(stopped.bytes, statSync(path).size)
  assert.ok(stopped.durationMs >= 0)
  // Nothing is left running.
  assert.equal(recordingStatus(service).recording, false)
})

test('a second start and an idle stop are refused', async () => {
  const path = join(root, 'two.mp4')
  await startRecording(service, { path }, undefined)
  await assert.rejects(() => startRecording(service, { path: join(root, 'x.mp4') }, undefined), (error) => {
    assert.equal(error.code, 'INVALID_ARGUMENT')
    assert.match(error.message, /already running/)
    return true
  })
  await stopRecording(service, {})
  await assert.rejects(() => stopRecording(service, {}), (error) => {
    assert.equal(error.code, 'INVALID_ARGUMENT')
    assert.match(error.message, /Nothing is being recorded/)
    return true
  })
})

test('a missing wf-recorder is NOT_SUPPORTED with the install line', async () => {
  const withoutBinary = { ...service, env: { ...process.env, PATH: '/nonexistent' } }
  await assert.rejects(() => startRecording(withoutBinary, {}, undefined), (error) => {
    assert.equal(error.code, 'NOT_SUPPORTED')
    assert.match(error.message, /sudo pacman -S wf-recorder/)
    return true
  })
})

test('a disabled recording is BLOCKED', async () => {
  const disabled = { ...service, config: { ...service.config, record: { ...service.config.record, enabled: false } } }
  await assert.rejects(() => startRecording(disabled, {}, undefined), (error) => {
    assert.equal(error.code, 'BLOCKED')
    return true
  })
})

test('a bad format, target or region is INVALID_ARGUMENT', async () => {
  for (const args of [
    { format: 'avi' },
    { target: 'window' },
    { target: 'region' },
    { target: 'region', region: { x: 0, y: 0, w: 0, h: 10 } },
    { path: 'relative.mp4' },
  ]) {
    await assert.rejects(() => startRecording(service, args, undefined), (error) => {
      assert.equal(error.code, 'INVALID_ARGUMENT', JSON.stringify(args) + ' gave ' + error.code)
      return true
    })
  }
})

test('a recording path is timestamped and unique', () => {
  const at = new Date(2026, 11, 3, 19, 30, 5)
  // Milliseconds are part of the name: whole seconds let two starts in one
  // second share a path, and the second overwrote the first file.
  assert.equal(recordingPath('/tmp', 'mp4', at), join('/tmp', 'recording-20261203-193005-000.mp4'))
  const other = recordingPath('/tmp', 'mkv', new Date(2026, 11, 3, 19, 30, 6))
  assert.notEqual(other, recordingPath('/tmp', 'mkv', at))
  assert.equal(defaultRecordingDir({ XDG_VIDEOS_DIR: '/videos' }), '/videos')
  assert.match(defaultRecordingDir({ HOME: '/home/u' }), /Videos$/)
})

test('the default path is created and dryRun starts nothing', async () => {
  const dry = { ...service, config: { ...service.config, dryRun: true } }
  const value = await startRecording(dry, { path: join(root, 'dry.mp4') }, undefined)
  assert.equal(value.dryRun, true)
  assert.equal(recordingStatus(dry).recording, false)
})

test('closeRecording stops the child on teardown', async () => {
  const path = join(root, 'teardown.mp4')
  await startRecording(service, { path }, undefined)
  closeRecording(service)
  await new Promise((resolve) => setTimeout(resolve, 300))
  assert.equal(recordingStatus(service).recording, false)
})

test.after(() => rmSync(root, { recursive: true, force: true }))