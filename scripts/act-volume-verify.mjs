/** Verify hypr_act volume on the real default sink. */
import assert from 'node:assert/strict'
import { changeVolume, volumeStatus } from '../lib/desktop/act.js'
import { run } from '../lib/desktop/act.js'
const env = process.env
let step = 0
const report = (l, v) => console.log(++step + '. ' + l + ': ' + v)
const level = async () => Number(/Volume:\s*([0-9.]+)/.exec((await run('wpctl', ['get-volume', '@DEFAULT_AUDIO_SINK@'], { env })).stdout)?.[1])
const muted = async () => /MUTED/.test((await run('wpctl', ['get-volume', '@DEFAULT_AUDIO_SINK@'], { env })).stdout)
const original = await level()
const wasMuted = await muted()
report('原始', original + ', muted=' + wasMuted)

// 1. percent 正常
await changeVolume(env, { percent: 50 })
report('percent 50', await level())
assert.equal(await level(), 0.5, 'percent 50 did not set 0.5')

// 2. delta 正常
await changeVolume(env, { delta: 10 })
report('delta +10', await level())
assert.equal(await level(), 0.6, 'delta 10 did not add 10%')

// 3. delta 上溢被 clamp
await changeVolume(env, { delta: 500 })
report('delta +500（clamp）', await level())
assert.equal(await level(), 1, 'delta 500 was not clamped to 100%')

// 4. delta 下溢被 clamp
await changeVolume(env, { delta: -500 })
report('delta -500（clamp）', await level())
assert.equal(await level(), 0, 'delta -500 was not clamped to 0%')

// 5. mute:true 幂等
await changeVolume(env, { mute: true })
assert.equal(await muted(), true, 'mute:true did not mute')
await changeVolume(env, { mute: true })
report('mute:true 两次', await muted())
assert.equal(await muted(), true, 'the second mute:true toggled it back')

// 6. mute:false 幂等
await changeVolume(env, { mute: false })
assert.equal(await muted(), false, 'mute:false did not unmute')
await changeVolume(env, { mute: false })
report('mute:false 两次', await muted())
assert.equal(await muted(), false, 'the second mute:false toggled it back')

// 7. 还原
await changeVolume(env, { percent: Math.round(original * 100) })
await changeVolume(env, { mute: wasMuted ? true : false })
report('还原', (await level()) + ', muted=' + (await muted()))
assert.equal(await level(), original, 'the level was not restored')
assert.equal(await muted(), wasMuted, 'the mute was not restored')

// 8. 非数字 delta 被拒绝且不改音量
await assert.rejects(() => changeVolume(env, { delta: 'abc' }), (e) => {
  assert.equal(e.code, 'INVALID_ARGUMENT')
  return true
})
assert.equal(await level(), original, 'a refused delta changed the volume')
report("delta:'abc'", 'INVALID_ARGUMENT，音量未变')

console.log()
console.log('全部通过')