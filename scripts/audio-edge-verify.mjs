import { changeAudioVolume, resolveAudioDevice, listAudioDevices } from '../lib/desktop/audio.js'
import { run } from '../lib/desktop/act.js'
const env = process.env
const level = async (id) => Number(/Volume:\s*([0-9.]+)/.exec((await run('wpctl', ['get-volume', String(id)], { env })).stdout)?.[1])
const sinks = await listAudioDevices(env, 'sink')
const id = String(sinks.devices[0].id)
const orig = await level(id)
console.log('原始:', orig)
// percent 越界：应该 clamp 到 0-100，而不是写入非法值
for (const [pct, label] of [[150, '150%'], [-50, '-50%'], [0, '0%'], [100, '100%']]) {
  try {
    const v = await changeAudioVolume(env, 'sink', id, { percent: pct })
    const actual = await level(id)
    console.log(label, '→ 工具报告', v.percent, ' 实际', actual, actual >= 0 && actual <= 100 ? '✅' : '❌超范围')
  } catch (e) { console.log(label, '→', e.code, e.message.slice(0, 60)) }
}
// delta 越界
for (const [delta, label] of [[200, 'delta+200'], [-200, 'delta-200']]) {
  try {
    await changeAudioVolume(env, 'sink', id, { percent: 50 })
    const v = await changeAudioVolume(env, 'sink', id, { delta })
    const actual = await level(id)
    console.log(label, '→ 工具报告', v.percent, ' 实际', actual, actual >= 0 && actual <= 100 ? '✅' : '❌')
  } catch (e) { console.log(label, '→', e.code, e.message.slice(0, 60)) }
}
// 还原
await changeAudioVolume(env, 'sink', id, { percent: Math.round(orig * 100) })
console.log('还原:', await level(id))