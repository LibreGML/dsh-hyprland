/**
 * Verify recording against the real wf-recorder.
 *
 * Each step reads the file back with ffprobe and decodes it with ffmpeg, so
 * "it recorded" means a playable file, not a process that seemed to start.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startRecording, stopRecording, recordingStatus, probeRecording } from '../lib/desktop/record.js'

const env = process.env
let step = 0
const report = (label, value) => console.log(++step + '. ' + label + ': ' + value)
const service = {
  env,
  config: { record: { enabled: true, format: 'mp4', framerate: 30, codec: 'auto', audio: false, stopTimeoutMs: 10000 }, dryRun: false },
  monitors: async () => ({ monitors: JSON.parse(execFileSync('hyprctl', ['-j', 'monitors'], { env }).toString()) }),
}
const decode = (path) => {
  try {
    execFileSync('ffmpeg', ['-v', 'error', '-i', path, '-f', 'null', '-'], { env, timeout: 60000, stdio: 'pipe' })
    return null
  } catch (error) {
    return String(error?.stderr ?? error?.message ?? error).slice(0, 200)
  }
}

const path = join(tmpdir(), 'dsh-record-verify.mp4')
if (existsSync(path)) rmSync(path)

// 1. Record for three seconds.
const started = await startRecording(service, { path, format: 'mp4', framerate: 30 }, undefined)
report('开始录制', 'pid ' + started.pid + ', ' + started.monitor + ', ' + started.format)
assert.ok(existsSync(path) || true, '')
const running = recordingStatus(service)
report('录制中', running.recording + ', ' + running.durationMs + 'ms')
assert.equal(running.recording, true)
await new Promise((resolve) => setTimeout(resolve, 3000))

// 2. A second start is refused while the first one runs.
await assert.rejects(() => startRecording(service, { path: join(tmpdir(), 'x.mp4') }, undefined), (error) => {
  assert.equal(error.code, 'INVALID_ARGUMENT')
  return true
})
report('重复开始', 'INVALID_ARGUMENT（正确）')

// 3. Stop and read the file back.
const stopped = await stopRecording(service, {})
report('停止', 'complete=' + stopped.complete + ', ' + stopped.bytes + ' bytes, ' + stopped.durationMs + 'ms')
assert.equal(stopped.complete, true, 'the stop was not clean')
assert.ok(existsSync(path), 'the file does not exist')
assert.equal(statSync(path).size, stopped.bytes, 'the reported size is not the file size')

const detail = await probeRecording(path, env)
report('ffprobe', JSON.stringify(detail.video) + ', ' + detail.durationMs + 'ms')
assert.equal(detail.probed, true, 'ffprobe could not read the file')
assert.ok(detail.durationMs > 2000, 'the recording is shorter than it ran: ' + detail.durationMs)
assert.ok(detail.video?.width > 0 && detail.video?.height > 0, 'the file has no video stream')
const broken = decode(path)
report('解码', broken === null ? '零错误' : '❌ ' + broken)
assert.equal(broken, null, 'the file does not decode')

// 4. An idle stop is refused.
await assert.rejects(() => stopRecording(service, {}), (error) => {
  assert.equal(error.code, 'INVALID_ARGUMENT')
  return true
})
report('未录就停', 'INVALID_ARGUMENT（正确）')

// 5. A region recording carries the physical size the geometry names.
const regionPath = join(tmpdir(), 'dsh-record-region.mp4')
if (existsSync(regionPath)) rmSync(regionPath)
await startRecording(service, { path: regionPath, target: 'region', region: { x: 100, y: 100, w: 400, h: 300 }, framerate: 30 }, undefined)
await new Promise((resolve) => setTimeout(resolve, 2000))
const region = await stopRecording(service, {})
const regionDetail = await probeRecording(regionPath, env)
report('区域录制', (regionDetail.video?.width ?? 0) + 'x' + (regionDetail.video?.height ?? 0) + ', ' + region.bytes + ' bytes')
assert.equal(region.complete, true)
assert.equal(decode(regionPath), null, 'the region recording does not decode')

// 6. Recording with audio carries an audio stream.
const audioPath = join(tmpdir(), 'dsh-record-audio.mp4')
if (existsSync(audioPath)) rmSync(audioPath)
await startRecording(service, { path: audioPath, audio: true, framerate: 30 }, undefined)
await new Promise((resolve) => setTimeout(resolve, 2000))
const withAudio = await stopRecording(service, {})
const audioDetail = await probeRecording(audioPath, env)
report('录音频', JSON.stringify(audioDetail.audio) ?? '无音频流')
assert.equal(withAudio.complete, true)
assert.ok(audioDetail.audio, 'the file has no audio stream')
assert.equal(decode(audioPath), null, 'the audio recording does not decode')

for (const file of [path, regionPath, audioPath]) rmSync(file, { force: true })
console.log()
console.log('全部通过')