#!/usr/bin/env node
import { HyprlandService } from '../lib/service.js'
import { normalizeConfig, resolveRuntimeRoot } from '../lib/config.js'
import { luaValue } from '../lib/hypr/lua.js'
import { spawn } from 'node:child_process'
const [signature, display] = process.argv.slice(2)
const root = resolveRuntimeRoot({})
const service = new HyprlandService({ config: normalizeConfig({ instance: signature, waylandDisplay: display }) })
await service.init()
const env = { ...process.env, WAYLAND_DISPLAY: display, XDG_RUNTIME_DIR: root, HYPRLAND_INSTANCE_SIGNATURE: signature }
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
await service.lua('hl.workspace_rule(' + luaValue({ workspace: '1', layout: 'scrolling' }) + ') hl.exec_scheduled_prop_refresh_immediately() return { ok = true }')
await wait(400)
for (const cls of ['q-a', 'q-b', 'q-c']) {
  spawn('kitty', ['--class', cls, '-o', 'font_size=10'], { env, stdio: 'ignore', detached: true }).unref()
  await service.events.wait((e) => e.name === 'openwindow' && e.fields[2] === cls, { timeoutMs: 8000 })
  await wait(350)
}
const state = async () => {
  const active = (await service.activeWindow())?.class ?? 'none'
  const x = (await service.windows({})).filter((w) => ['q-a', 'q-b', 'q-c'].includes(w.class)).map((w) => w.class + '@' + w.at.x)
  return active + ' ' + JSON.stringify(x)
}
console.log('before       ', await state())
console.log('move +col    ', JSON.stringify(await service.dispatchExpression('hl.dsp.layout(' + luaValue('move +col') + ')', {})).slice(0, 60))
await wait(300)
console.log('after move   ', await state())
for (const [label, code] of [
  ['focus last', "return hl.dispatch(hl.dsp.focus({ last = true }))"],
  ['focus ws', "return hl.dispatch(hl.dsp.focus({ workspace = '1' }))"],
  ['focus tiled', "return hl.dispatch(hl.dsp.focus({ window = 'tiled' }))"],
]) {
  const result = await service.dispatchExpression(code.replace('return hl.dispatch(', '').replace(/\)$/, ''), {}).catch((error) => ({ ok: false, error: String(error.message) }))
  await wait(300)
  console.log(label.padEnd(13), JSON.stringify(result).slice(0, 70), '->', await state())
}
for (const cls of ['q-a', 'q-b', 'q-c']) {
  await service.dispatchExpression('hl.dsp.window.close(' + luaValue({ window: 'class:' + cls }) + ')', {}).catch(() => {})
}
service.dispose()
process.exit(0)
