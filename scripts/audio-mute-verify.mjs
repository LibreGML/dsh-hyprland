/** Verify the mute tri-state against the real backend. */
import assert from 'node:assert/strict'
import { listAudioDevices, changeAudioVolume, audioStatus } from '../lib/desktop/audio.js'
import { run } from '../lib/desktop/act.js'
const env = process.env
let step = 0
const report = (l, v) => console.log(++step + '. ' + l + ': ' + v)
const muted = async (id) => /MUTED/.test((await run('wpctl', ['get-volume', String(id)], { env })).stdout)
const sinks = await listAudioDevices(env, 'sink')
const id = String(sinks.devices[0].id)
const before = await muted(id)
report('原始静音', before)

// mute:true 必须静音（幂等，不是 toggle）
await changeAudioVolume(env, 'sink', id, { mute: true })
report('mute:true → 静音', await muted(id))
assert.equal(await muted(id), true, 'mute:true did not mute')
const again = await changeAudioVolume(env, 'sink', id, { mute: true })
report('mute:true 再来一次（幂等）', await muted(id) + ', 工具报告 muted=' + again.muted)
assert.equal(await muted(id), true, 'the second mute:true toggled it back on')
assert.equal(again.muted, true, 'the tool reported the wrong mute state')

// mute:false 必须取消静音
const off = await changeAudioVolume(env, 'sink', id, { mute: false })
report('mute:false → 取消静音', await muted(id) + ', 工具报告 muted=' + off.muted)
assert.equal(await muted(id), false, 'mute:false did not unmute')
assert.equal(off.muted, false, 'the tool reported muted after unmute')
const offAgain = await changeAudioVolume(env, 'sink', id, { mute: false })
assert.equal(await muted(id), false, 'the second mute:false toggled it back')
assert.equal(offAgain.muted, false)
report('mute:false 幂等', await muted(id))

// 还原
await changeAudioVolume(env, 'sink', id, { mute: before === true })
report('还原静音', await muted(id))
assert.equal(await muted(id), before, 'the mute state was not restored')

// 非数字 delta 被拒绝，且不改音量
const level = async () => Number(/Volume:\s*([0-9.]+)/.exec((await run('wpctl', ['get-volume', id], { env })).stdout)?.[1])
const original = await level()
await assert.rejects(() => changeAudioVolume(env, 'sink', id, { delta: 'abc' }), (e) => {
  assert.equal(e.code, 'INVALID_ARGUMENT')
  return true
})
assert.equal(await level(), original, 'a refused delta still changed the volume')
report('delta:\'abc\' 被拒绝', 'INVALID_ARGUMENT，音量未变')

console.log()
console.log('全部通过')