import assert from 'node:assert/strict'
import { listAudioDevices, setDefaultAudioDevice, audioStatus, changeAudioVolume } from '../lib/desktop/audio.js'
import { run } from '../lib/desktop/act.js'

const env = process.env
let step = 0
const report = (label, value) => console.log(++step + '. ' + label + ': ' + value)
const level = (text) => /Volume:\s*([0-9.]+)/.exec(text)?.[1]
// wpctl inspect reports node.name but not node.id, so the default is read by
// the name it prints and matched against the list.
const defaultName = (text) => /node\.name = "([^"]+)"/.exec(text)?.[1]
const defaultSink = async () => defaultName((await run('wpctl', ['inspect', '@DEFAULT_AUDIO_SINK@'], { env })).stdout)

// 1. List sinks and sources.
const sinks = await listAudioDevices(env, 'sink')
report('输出设备', sinks.backend + ', ' + sinks.count + ' 个')
for (const d of sinks.devices ?? []) report('  ' + d.id + (d.default ? ' [默认]' : ''), d.description + ', ' + d.percent + '%, muted=' + d.muted)
assert.ok(sinks.available, 'no sink was listed')
assert.ok((sinks.count ?? 0) > 0, 'the machine must have at least one sink')
for (const d of sinks.devices ?? []) {
  assert.ok(typeof d.description === 'string' && d.description !== '', 'device ' + d.id + ' has no description')
  assert.ok(typeof d.percent === 'number', 'device ' + d.id + ' has no level')
}

const sources = await listAudioDevices(env, 'source')
report('输入设备', sources.backend + ', ' + sources.count + ' 个')
for (const d of (sources.devices ?? []).slice(0, 3)) report('  ' + d.id + (d.default ? ' [默认]' : ''), d.description + ', ' + d.percent + '%, muted=' + d.muted)

// 2. The listed default must be the default wpctl reports.
const listed = (sinks.devices ?? []).find((d) => d.default === true)
const actualDefault = await defaultSink()
report('wpctl 默认 sink', actualDefault ?? '?')
assert.equal(listed?.name, actualDefault, 'the listed default is not the default wpctl reports')

// 3. Change one device by id, read it back, then restore the exact level.
const target = (sinks.devices ?? [])[0]
const before = level((await run('wpctl', ['get-volume', String(target.id)], { env })).stdout)
report('原始 ' + target.id, before)
// Start from a known level: a sink already at 0% cannot show a decrease, so
// setting the level first is what makes the change observable.
await changeAudioVolume(env, 'sink', String(target.id), { percent: 50 })
assert.equal(level((await run('wpctl', ['get-volume', String(target.id)], { env })).stdout), '0.50', 'percent:50 did not set 0.50')
report('设为 50%', '0.50（正确）')
const up = await changeAudioVolume(env, 'sink', String(target.id), { delta: 5 })
assert.equal(Number(level((await run('wpctl', ['get-volume', String(target.id)], { env })).stdout)), 0.55, 'delta:5 did not add 5%')
report('增 5%', '0.55（正确）')
const down = await changeAudioVolume(env, 'sink', String(target.id), { delta: -10 })
assert.equal(Number(level((await run('wpctl', ['get-volume', String(target.id)], { env })).stdout)), 0.45, 'delta:-10 did not remove 10%')
report('减 10%', '0.45（正确）')
// mute is a tri-state now: true mutes and false unmutes, so the second
// call repeats the first instead of inverting it.
const muted = await changeAudioVolume(env, 'sink', String(target.id), { mute: true })
assert.equal(muted.muted, true, 'mute:true did not mute')
report('静音', String(muted.muted))
const again = await changeAudioVolume(env, 'sink', String(target.id), { mute: true })
assert.equal(again.muted, true, 'the second mute:true toggled it back on')
report('再静音（幂等）', String(again.muted))
const unmuted = await changeAudioVolume(env, 'sink', String(target.id), { mute: false })
assert.equal(unmuted.muted, false, 'mute:false did not unmute')
report('取消静音', String(unmuted.muted))
// Restore the exact level the machine had.
await changeAudioVolume(env, 'sink', String(target.id), { percent: Math.round(Number(before) * 100) })
const restored = level((await run('wpctl', ['get-volume', String(target.id)], { env })).stdout)
report('还原 ' + target.id, restored)
assert.equal(restored, before, 'the level was not restored')

// 4. Switch the default only when a second device exists, then switch back.
if ((sinks.devices ?? []).length >= 2) {
  const other = sinks.devices.find((d) => d.default !== true)
  const switched = await setDefaultAudioDevice(env, 'sink', String(other.id))
  report('切默认到', switched.id + ' ' + switched.description)
  assert.equal(await defaultSink(), other.name, 'the default did not move')
  await setDefaultAudioDevice(env, 'sink', String(listed.id))
  assert.equal(await defaultSink(), listed.name, 'the default did not come back')
  report('已切回', listed.id)
} else {
  report('只有一个输出设备', '跳过默认切换')
}

// 5. An unknown selector is refused.
await assert.rejects(() => audioStatus(env, 'sink', 'no-such-device'), (e) => {
  assert.equal(e.code, 'INVALID_ARGUMENT')
  return true
})
report('未知设备', 'INVALID_ARGUMENT（正确）')

// 6. A selector by description works too.
const byDescription = await audioStatus(env, 'sink', String(target.description))
assert.equal(byDescription.id, target.id, 'the description did not select the device')
report('按描述选设备', byDescription.id + ' ' + byDescription.description)
console.log()
console.log('全部通过')