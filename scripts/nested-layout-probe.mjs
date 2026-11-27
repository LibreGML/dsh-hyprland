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
for (const cls of ['p-a', 'p-b', 'p-c']) {
  spawn('kitty', ['--class', cls, '-o', 'font_size=10'], { env, stdio: 'ignore', detached: true }).unref()
  await service.events.wait((e) => e.name === 'openwindow' && e.fields[2] === cls, { timeoutMs: 8000 })
  await wait(350)
}
const widths = async () => (await service.windows({})).filter((w) => ['p-a', 'p-b', 'p-c'].includes(w.class)).map((w) => w.class + ':' + w.size.w + '@' + w.at.x)
console.log('start   ', JSON.stringify(await widths()))
for (const message of ['colresize +0.2', 'colresize 0.8', 'move +col', 'swapcol r', 'focus r', 'focus l', 'center', 'fit active']) {
  const result = await service.dispatchExpression('hl.dsp.layout(' + luaValue(message) + ')', {})
  await wait(300)
  const active = (await service.activeWindow())?.class ?? 'none'
  console.log(message.padEnd(14), JSON.stringify(result).slice(0, 90), '| active', active, '|', JSON.stringify(await widths()))
}
for (const cls of ['p-a', 'p-b', 'p-c']) {
  await service.dispatchExpression('hl.dsp.window.close(' + luaValue({ window: 'class:' + cls }) + ')', {}).catch(() => {})
}
service.dispose()
process.exit(0)
