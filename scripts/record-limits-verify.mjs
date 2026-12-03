/**
 * Verify the recording limits against the real wf-recorder.
 *
 * A limit that stops the recording has to leave a playable file: the last
 * step decodes it, so \"it stopped\" means the file survived the stop.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startRecording, recordingStatus, probeRecording } from '../lib/desktop/record.js'

const env = process.env
let step = 0
const report = (label, value) => console.log(++step + '. ' + label + ': ' + value)
const decode = (path) => {
  try {
    execFileSync('ffmpeg', ['-v', 'error', '-i', path, '-f', 'null', '-'], { env, timeout: 60000, stdio: 'pipe' })
    return null
  } catch (error) {
    return String(error?.stderr ?? error?.message ?? error).slice(0, 160)
  }
}

const make = (record) => ({
  env,
  config: { record: { enabled: true, format: 'mp4', framerate: 30, codec: 'auto', audio: false, stopTimeoutMs: 10000, recordWarnMs: 2000, maxDurationMs: 0, maxBytes: 0, ...record }, dryRun: false },
  monitors: async () => ({ monitors: JSON.parse(execFileSync('hyprctl', ['-j', 'monitors'], { env }).toString()) }),
})

// 1. maxDurationMs stops the recording by itself.
const byDuration = make({ maxDurationMs: 2500 })
const durationPath = join(tmpdir(), 'dsh-limit-duration.mp4')
if (existsSync(durationPath)) rmSync(durationPath)
await startRecording(byDuration, { path: durationPath, framerate: 30 }, undefined)
report('开始（2.5s 上限）', 'pid ' + recordingStatus(byDuration).pid)
await new Promise((resolve) => setTimeout(resolve, 4000))
const durationEnd = recordingStatus(byDuration)
report('自动停止', 'autoStopped=' + durationEnd.autoStopped + ', 原因=' + durationEnd.stopReason + ', ' + durationEnd.bytes + ' bytes')
assert.equal(durationEnd.recording, false, 'the duration limit did not stop it')
assert.equal(durationEnd.autoStopped, true)
assert.equal(durationEnd.stopReason, 'duration')
assert.equal(durationEnd.complete, true, 'the automatic stop was not clean')
assert.ok(existsSync(durationPath), 'no file')
assert.ok(statSync(durationPath).size > 0, 'empty file')
const durationDetail = await probeRecording(durationPath, env)
report('ffprobe', JSON.stringify(durationDetail.video) + ', ' + durationDetail.durationMs + 'ms')
assert.ok(durationDetail.durationMs >= 2000, 'shorter than the limit: ' + durationDetail.durationMs)
assert.equal(decode(durationPath), null, 'the file does not decode')
report('解码', '零错误')
rmSync(durationPath, { force: true })

// 2. maxBytes stops the recording by itself.
const byBytes = make({ maxBytes: 400 * 1024, recordWarnMs: 1000 })
const bytesPath = join(tmpdir(), 'dsh-limit-bytes.mp4')
if (existsSync(bytesPath)) rmSync(bytesPath)
await startRecording(byBytes, { path: bytesPath, framerate: 30 }, undefined)
report('开始（400 KiB 上限）', 'pid ' + recordingStatus(byBytes).pid)
await new Promise((resolve) => setTimeout(resolve, 6000))
const bytesEnd = recordingStatus(byBytes)
report('自动停止', 'autoStopped=' + bytesEnd.autoStopped + ', 原因=' + bytesEnd.stopReason + ', ' + bytesEnd.stopBytes + ' bytes')
assert.equal(bytesEnd.recording, false, 'the byte limit did not stop it')
assert.equal(bytesEnd.autoStopped, true)
assert.equal(bytesEnd.stopReason, 'bytes')
assert.ok(bytesEnd.stopBytes >= 400 * 1024, 'stopped below the limit: ' + bytesEnd.stopBytes)
assert.equal(decode(bytesPath), null, 'the file does not decode')
report('解码', '零错误')
rmSync(bytesPath, { force: true })

console.log()
console.log('全部通过')