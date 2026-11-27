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
for (const cls of ['s-a', 's-b', 's-c', 's-d']) {
  spawn('kitty', ['--class', cls, '-o', 'font_size=10'], { env, stdio: 'ignore', detached: true }).unref()
  await service.events.wait((e) => e.name === 'openwindow' && e.fields[2] === cls, { timeoutMs: 8000 })
  await wait(320)
}
const state = async () => {
  const active = (await service.activeWindow())?.class ?? 'none'
  const x = (await service.windows({})).filter((w) => w.class.startsWith('s-')).map((w) => w.class + '@' + w.at.x)
  return active + ' ' + JSON.stringify(x)
}
console.log('initial      ', await state())
for (const message of ['focus r', 'focus r', 'focus l', 'focus l', 'focus l']) {
  const result = await service.dispatchExpression('hl.dsp.layout(' + luaValue(message) + ')', {})
  await wait(320)
  console.log(message.padEnd(12), JSON.stringify(result).slice(0, 40), '->', await state())
}
for (const cls of ['s-a', 's-b', 's-c', 's-d']) {
  await service.dispatchExpression('hl.dsp.window.close(' + luaValue({ window: 'class:' + cls }) + ')', {}).catch(() => {})
}
service.dispose()
process.exit(0)
