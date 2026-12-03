/** Verify volume-unmute, volume-toggle and mic-unmute against the real backend. */
import assert from 'node:assert/strict'
import { act } from '../lib/desktop/act.js'
import { run } from '../lib/desktop/act.js'
const env = process.env
const service = { env, config: { safety: {}, capture: {}, viewer: {} } }
let step = 0
const report = (l, v) => console.log(++step + '. ' + l + ': ' + v)
const muted = async (src) => /MUTED/.test((await run('wpctl', ['get-volume', src], { env })).stdout)
const SINK = '@DEFAULT_AUDIO_SINK@'
const mic = '@DEFAULT_AUDIO_SOURCE@'
const wasMuted = await muted(SINK)
const micWasMuted = await muted(mic)
report('原始 sink 静音', wasMuted)

// 1. volume-mute 必须静音
await act(service, 'volume-mute', {}, {})
report('volume-mute', await muted(SINK))
assert.equal(await muted(SINK), true, 'volume-mute did not mute')

// 2. volume-unmute 必须取消静音（之前不存在）
await act(service, 'volume-unmute', {}, {})
report('volume-unmute', await muted(SINK))
assert.equal(await muted(SINK), false, 'volume-unmute did not unmute')

// 3. volume-unmute 幂等
await act(service, 'volume-unmute', {}, {})
assert.equal(await muted(SINK), false, 'the second volume-unmute muted it')
report('volume-unmute 幂等', await muted(SINK))

// 4. volume-toggle 必须翻转
await act(service, 'volume-toggle', {}, {})
report('volume-toggle → 静音', await muted(SINK))
assert.equal(await muted(SINK), true, 'volume-toggle did not mute')
await act(service, 'volume-toggle', {}, {})
report('volume-toggle → 取消', await muted(SINK))
assert.equal(await muted(SINK), false, 'volume-toggle did not unmute')

// 5. mic-mute / mic-unmute
await act(service, 'mic-mute', {}, {})
report('mic-mute', await muted(mic))
await act(service, 'mic-unmute', {}, {})
report('mic-unmute', await muted(mic))
assert.equal(await muted(mic), false, 'mic-unmute did not unmute')

// 6. 还原
await act(service, wasMuted ? 'volume-mute' : 'volume-unmute', {}, {})
await act(service, micWasMuted ? 'mic-mute' : 'mic-unmute', {}, {})
report('还原', (await muted(SINK)) + ' / ' + (await muted(mic)))
assert.equal(await muted(SINK), wasMuted, 'the sink mute was not restored')
assert.equal(await muted(mic), micWasMuted, 'the mic mute was not restored')

console.log()
console.log('全部通过')