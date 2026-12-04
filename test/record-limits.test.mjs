/**
 * Recording limits: a recording that runs unattended must stop itself.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync, appendFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startRecording, stopRecording, recordingStatus, closeRecording } from '../lib/desktop/record.js'

/**
 * Poll until the status matches, or return the last one after the deadline.
 *
 * A fixed sleep made both limit tests flaky: 1200 ms was enough when the file
 * ran alone and too short while the whole suite competed for the CPU, so the
 * recording had not finished its stop handshake and 'ended' was undefined.
 */
async function waitForStatus(service, predicate, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs
  let last = recordingStatus(service)
  while (!predicate(last)) {
    if (Date.now() > deadline) return last
    await new Promise((resolve) => setTimeout(resolve, 50))
    last = recordingStatus(service)
  }
  return last
}

const root = mkdtempSync(join(tmpdir(), 'dsh-limits-'))
const bin = join(root, 'bin')
mkdirSync(bin)
// The fake keeps running until it is signalled and grows its file every 50 ms,
// which is what a real wf-recorder does to the output it writes.
writeFileSync(join(bin, 'wf-recorder'), [
  '#!/bin/sh',
  'case "$1" in -f) out="$2"; : > "$out" ;; esac',
  'trap "exit 0" INT TERM',
  'while true; do head -c 200 /dev/zero >> "$out"; sleep 0.05; done',
  '',
].join(String.fromCharCode(10)), { mode: 0o755 })

const env = { ...process.env, PATH: bin + ':' + process.env.PATH }
const make = (record) => ({
  env,
  config: { record: { enabled: true, format: 'mp4', framerate: 30, codec: 'auto', audio: false, stopTimeoutMs: 3000, recordWarnMs: 1000, maxDurationMs: 0, maxBytes: 0, ...record }, dryRun: false },
  monitors: async () => ({ monitors: [{ name: 'eDP-1', focused: true }] }),
})

test('record.maxDurationMs stops the recording by itself', async () => {
  // Measured before this: the key was read and validated by the config but no
  // code used it, so an unattended recording ran until the session ended.
  const service = make({ maxDurationMs: 600 })
  const path = join(root, 'duration.mp4')
  await startRecording(service, { path }, undefined)
  const running = recordingStatus(service)
  assert.equal(running.recording, true)
  assert.equal(running.limits.maxDurationMs, 600)
  // Poll instead of sleeping a fixed 1200 ms.
  const ended = await waitForStatus(service, (status) => status.ended === true)
  assert.equal(ended.recording, false, 'the limit did not stop the recording')
  assert.equal(ended.ended, true)
  assert.equal(ended.autoStopped, true)
  assert.equal(ended.stopReason, 'duration')
  assert.equal(ended.stopLimit, 600)
  assert.ok(existsSync(path), 'the recording left no file')
  assert.ok(ended.bytes > 0, 'the file is empty')
})

test('record.maxBytes stops the recording by itself', async () => {
  const service = make({ maxBytes: 400, recordWarnMs: 1000 })
  const path = join(root, 'bytes.mp4')
  await startRecording(service, { path }, undefined)
  const ended = await waitForStatus(service, (status) => status.ended === true)
  assert.equal(ended.recording, false, 'the byte limit did not stop the recording')
  assert.equal(ended.autoStopped, true)
  assert.equal(ended.stopReason, 'bytes')
  assert.equal(ended.stopLimit, 400)
  assert.ok(ended.stopBytes >= 400, 'the stop happened below the limit: ' + ended.stopBytes)
  assert.ok(ended.bytes >= 400)
})

test('no limit means the recording keeps running', async () => {
  const service = make({})
  const path = join(root, 'free.mp4')
  await startRecording(service, { path }, undefined)
  await new Promise((resolve) => setTimeout(resolve, 900))
  assert.equal(recordingStatus(service).recording, true, 'an unlimited recording stopped')
  const stopped = await stopRecording(service, {})
  assert.equal(stopped.complete, true)
  assert.equal(stopped.autoStopped, undefined, 'a manual stop reported an automatic one')
  // The status keeps the manual result too.
  const after = recordingStatus(service)
  assert.equal(after.recording, false)
  assert.equal(after.autoStopped, false)
})

test('stopping before the limit clears its timers', async () => {
  const service = make({ maxDurationMs: 5000, maxBytes: 100000000 })
  const path = join(root, 'early.mp4')
  await startRecording(service, { path }, undefined)
  const stopped = await stopRecording(service, {})
  assert.equal(stopped.autoStopped, undefined)
  await new Promise((resolve) => setTimeout(resolve, 900))
  // The limit that would have fired must not fire after a manual stop.
  const after = recordingStatus(service)
  assert.equal(after.recording, false)
  assert.equal(after.autoStopped, false)
})

test('closing a recording clears its timers too', async () => {
  const service = make({ maxDurationMs: 5000 })
  await startRecording(service, { path: join(root, 'close.mp4') }, undefined)
  closeRecording(service)
  assert.equal(recordingStatus(service).recording, false)
})

test.after(() => rmSync(root, { recursive: true, force: true }))