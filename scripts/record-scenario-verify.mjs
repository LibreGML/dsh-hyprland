import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, rmSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startRecording, stopRecording, recordingStatus, probeRecording } from '../lib/desktop/record.js'
const env = process.env
let step = 0
const report = (l, v) => console.log(++step + '. ' + l + ': ' + v)
const monitors = JSON.parse(execFileSync('hyprctl', ['-j', 'monitors'], { env }).toString())
report('显示器', monitors.map((m) => m.name + (m.focused ? '(聚焦)' : '')).join(' '))
const make = (record) => ({
  env,
  config: { record: { enabled: true, format: 'mp4', framerate: 30, codec: 'auto', audio: false, stopTimeoutMs: 10000, recordWarnMs: 2000, maxDurationMs: 0, maxBytes: 0, ...record }, dryRun: false },
  monitors: async () => ({ monitors: JSON.parse(execFileSync('hyprctl', ['-j', 'monitors'], { env }).toString()) }),
})

// 1. 路径含中文与空格
const dir = join(tmpdir(), 'dsh 录屏 dir')
mkdirSync(dir, { recursive: true })
const cnPath = join(dir, '录制 测试.mp4')
if (existsSync(cnPath)) rmSync(cnPath)
const service = make({})
await startRecording(service, { path: cnPath }, undefined)
await new Promise((r) => setTimeout(r, 1500))
const cnStopped = await stopRecording(service, {})
report('中文空格路径', cnStopped.complete + ', ' + cnStopped.bytes + ' bytes')
assert.equal(cnStopped.complete, true)
assert.ok(existsSync(cnPath), 'the Chinese path produced no file')
assert.ok(cnStopped.bytes > 0)
const cnDetail = await probeRecording(cnPath, env)
report('ffprobe', JSON.stringify(cnDetail.video))
assert.equal(cnDetail.probed, true)
rmSync(cnPath, { force: true })

// 2. stop 后立即重新 start（必须能再来一次）
const again = join(tmpdir(), 'dsh-again.mp4')
if (existsSync(again)) rmSync(again)
for (let round = 1; round <= 3; round += 1) {
  await startRecording(service, { path: again.replace('again', 'again' + round) }, undefined)
  await new Promise((r) => setTimeout(r, 800))
  const stopped = await stopRecording(service, {})
  report('第 ' + round + ' 轮', stopped.complete + ', ' + stopped.bytes + ' bytes')
  assert.equal(stopped.complete, true, 'round ' + round + ' did not stop cleanly')
  assert.ok(stopped.bytes > 0, 'round ' + round + ' left an empty file')
  rmSync(stopped.path, { force: true })
}

// 3. 指定非聚焦的显示器
const other = monitors.find((m) => m.focused !== true)
if (other) {
  const otherPath = join(tmpdir(), 'dsh-other.mp4')
  if (existsSync(otherPath)) rmSync(otherPath)
  await startRecording(service, { path: otherPath, monitor: other.name }, undefined)
  const status = recordingStatus(service)
  report('录制非聚焦显示器', status.monitor)
  assert.equal(status.monitor, other.name, 'the other monitor was not used')
  await new Promise((r) => setTimeout(r, 1200))
  const stopped = await stopRecording(service, {})
  const detail = await probeRecording(otherPath, env)
  report('分辨率', JSON.stringify(detail.video))
  assert.equal(stopped.complete, true)
  assert.ok(detail.video.width > 0)
  rmSync(otherPath, { force: true })
} else {
  report('非聚焦显示器', '只有一个，跳过')
}

// 4. 未知显示器必须是明确错误
await assert.rejects(
  () => startRecording(service, { path: join(tmpdir(), 'x.mp4'), monitor: 'NO-SUCH-OUTPUT' }, undefined),
  (e) => {
    report('未知显示器', e.code)
    assert.equal(e.code, 'CAPTURE_FAILED')
    return true
  },
)
// 失败后不能留下 session
assert.equal(recordingStatus(service).recording, false, 'a failed start left a session')

console.log()
console.log('全部通过')