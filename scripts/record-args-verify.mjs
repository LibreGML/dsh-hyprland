/** Verify the recording argument rules against the real wf-recorder. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startRecording, stopRecording, recordingPath, probeRecording } from '../lib/desktop/record.js'
const env = process.env
let step = 0
const report = (l, v) => console.log(++step + '. ' + l + ': ' + v)
const service = (record) => ({
  env,
  config: { record: { enabled: true, format: 'mp4', framerate: 30, codec: 'auto', audio: false, stopTimeoutMs: 10000, recordWarnMs: 2000, maxDurationMs: 0, maxBytes: 0, ...record }, dryRun: false },
  monitors: async () => ({ monitors: JSON.parse(execFileSync('hyprctl', ['-j', 'monitors'], { env }).toString()) }),
})

// 1. 同一毫秒内两次命名必须不同
const at = new Date()
const a = recordingPath(tmpdir(), 'mp4', at)
const b = recordingPath(tmpdir(), 'mp4', new Date(at.getTime() + 1))
report('毫秒命名', a.split('/').pop() + ' vs ' + b.split('/').pop())
assert.notEqual(a, b, 'two names in one millisecond collided')

// 2. audioDevice 无 audio 被拒绝
const svc = service({})
await assert.rejects(() => startRecording(svc, { path: join(tmpdir(), 'x.mp4'), audioDevice: 'alsa.monitor' }, undefined), (e) => {
  report('audioDevice 无 audio', e.code)
  assert.equal(e.code, 'INVALID_ARGUMENT')
  return true
})

// 3. webm + h264 被拒绝
await assert.rejects(() => startRecording(svc, { path: join(tmpdir(), 'x.webm'), format: 'webm', codec: 'libx264' }, undefined), (e) => {
  report('webm + h264', e.code + ' ' + e.message.slice(0, 60))
  assert.equal(e.code, 'INVALID_ARGUMENT')
  assert.match(e.message, /webm/)
  return true
})

// 4. 合法的 webm + vp9 真的能录
const webm = join(tmpdir(), 'dsh-webm.mp4'.replace('.mp4', '.webm'))
if (existsSync(webm)) rmSync(webm)
await startRecording(svc, { path: webm, format: 'webm', codec: 'libvpx-vp9', framerate: 30 }, undefined)
await new Promise((r) => setTimeout(r, 1800))
const stopped = await stopRecording(svc, {})
const detail = await probeRecording(webm, env)
report('webm + vp9', stopped.complete + ', ' + stopped.bytes + ' bytes, ' + JSON.stringify(detail.video))
assert.equal(stopped.complete, true)
assert.equal(detail.probed, true, 'ffprobe could not read the webm')
assert.equal(detail.video.codec, 'vp9', 'the codec was not vp9')
execFileSync('ffmpeg', ['-v', 'error', '-i', webm, '-f', 'null', '-'], { env, stdio: 'pipe' })
report('解码', '零错误')
rmSync(webm, { force: true })

// 5. mkv + h264 也能录
const mkv = join(tmpdir(), 'dsh-codec.mkv')
if (existsSync(mkv)) rmSync(mkv)
await startRecording(svc, { path: mkv, format: 'mkv', codec: 'libx264', framerate: 30 }, undefined)
await new Promise((r) => setTimeout(r, 1500))
const mkvStopped = await stopRecording(svc, {})
const mkvDetail = await probeRecording(mkv, env)
report('mkv + h264', mkvStopped.complete + ', ' + JSON.stringify(mkvDetail.video))
assert.equal(mkvStopped.complete, true)
assert.equal(mkvDetail.video.codec, 'h264')
rmSync(mkv, { force: true })

console.log()
console.log('全部通过')