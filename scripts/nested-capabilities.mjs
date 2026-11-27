#!/usr/bin/env node
/**
 * Verify the four operator questions inside an unlocked nested compositor:
 * focus switching, workspace switching, scrolling-layout movement and starting
 * an application from rofi.
 *
 *   node scripts/nested-capabilities.mjs <signature> <wayland-display>
 */
import { HyprlandService } from '../lib/service.js'
import { normalizeConfig, resolveRuntimeRoot } from '../lib/config.js'
import { luaValue } from '../lib/hypr/lua.js'
import { pressKeys, typeText } from '../lib/hypr/text.js'
import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'

const [signature, display] = process.argv.slice(2)
if (!signature || !display) {
  console.error('usage: nested-capabilities.mjs <signature> <wayland-display>')
  process.exit(2)
}
const root = resolveRuntimeRoot({})
const config = normalizeConfig({ instance: signature, waylandDisplay: display })
const service = new HyprlandService({ config })
await service.init()
const nestedEnv = { ...process.env, WAYLAND_DISPLAY: display, XDG_RUNTIME_DIR: root, HYPRLAND_INSTANCE_SIGNATURE: signature }

let failures = 0
function report(name, ok, detail) {
  if (!ok) failures += 1
  console.log((ok ? 'ok   ' : 'FAIL ') + name.padEnd(38) + ' ' + (detail ?? ''))
}
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const dispatch = (expression) => service.dispatchExpression(expression, {})
const lua = (code) => service.lua(code, {})

async function openWindow(className, extra = []) {
  spawn('kitty', ['--class', className, '-o', 'font_size=10', ...extra], { env: nestedEnv, stdio: 'ignore', detached: true }).unref()
  const opened = await service.events.wait((event) => event.name === 'openwindow' && event.fields[2] === className, { timeoutMs: 9000 })
  await wait(450)
  return opened.matched
}

// The nested session starts in dwindle. Switch workspace 1 to scrolling through
// the same call the hypr_layout tool makes (workspace rule + immediate refresh).
await lua('hl.workspace_rule(' + luaValue({ workspace: '1', layout: 'scrolling' }) + ') hl.exec_scheduled_prop_refresh_immediately() return { ok = true }')
await wait(400)

// ---------- 1. focus switching ----------
await report('open two windows', (await openWindow('cap-a')) && (await openWindow('cap-b')))

let focused = await dispatch('hl.dsp.focus(' + luaValue({ window: 'class:cap-a' }) + ')')
await wait(250)
let active = await service.activeWindow()
report('switch focus to cap-a', active?.class === 'cap-a', JSON.stringify({ dispatch: focused.ok, active: active?.class }))

focused = await dispatch('hl.dsp.focus(' + luaValue({ window: 'class:cap-b' }) + ')')
await wait(250)
active = await service.activeWindow()
report('switch focus to cap-b', active?.class === 'cap-b', 'active ' + (active?.class ?? 'none'))

// focus by direction and by window cycling
await dispatch('hl.dsp.focus(' + luaValue({ direction: 'left' }) + ')')
await wait(250)
const byDirection = (await service.activeWindow())?.class
report('directional focus dispatcher', ['cap-a', 'cap-b'].includes(byDirection), 'active ' + byDirection)
await dispatch('hl.dsp.window.cycle_next(' + luaValue({ window: 'class:cap-a', next: true }) + ')')
await wait(250)
const cycled = (await service.activeWindow())?.class
report('window cycle_next', ['cap-a', 'cap-b'].includes(cycled), 'active ' + cycled)

// ---------- 2. workspace switching ----------
await dispatch('hl.dsp.focus(' + luaValue({ workspace: '2' }) + ')')
await wait(350)
let workspace = await service.activeWorkspace()
report('switch to workspace 2', workspace?.id === 2, 'active ' + JSON.stringify({ id: workspace?.id, name: workspace?.name }))
await dispatch('hl.dsp.focus(' + luaValue({ workspace: '1' }) + ')')
await wait(300)
workspace = await service.activeWorkspace()
report('switch back to workspace 1', workspace?.id === 1, 'active ' + String(workspace?.id))

// ---------- 3. scrolling layout ----------
await dispatch('hl.dsp.focus(' + luaValue({ workspace: '1' }) + ')')
await wait(200)
const layoutName = await service.lua('local w = hl.get_active_workspace() return w.tiled_layout')
report('workspace uses the scrolling layout', layoutName.value === 'scrolling', 'layout ' + JSON.stringify(layoutName.value))
const open3 = await openWindow('cap-c')
report('third window opened on scrolling layout', open3)

const positions = async () => {
  const windows = await service.windows({})
  return windows.filter((window) => ['cap-a', 'cap-b', 'cap-c'].includes(window.class)).map((window) => ({ class: window.class, x: window.at.x, w: window.size.w }))
}
const before = await positions()
await dispatch('hl.dsp.layout(' + luaValue('move +col') + ')')
await wait(350)
const afterMove = await positions()
report('scroll the tape (move +col)', JSON.stringify(before) !== JSON.stringify(afterMove), JSON.stringify(afterMove))

// A tape move leaves no focused window; restore it through the shipped path
// (hypr_window focus last) before touching the focused column.
await dispatch('hl.dsp.focus(' + luaValue({ last: true }) + ')')
await wait(250)
await dispatch('hl.dsp.layout(' + luaValue('colresize +0.2') + ')')
await wait(300)
const afterResize = await positions()
const widthsBefore = afterMove.map((entry) => entry.w).join(',')
const widthsAfter = afterResize.map((entry) => entry.w).join(',')
report('resize the focused column (colresize +0.2)', widthsBefore !== widthsAfter, widthsBefore + ' -> ' + widthsAfter)

await dispatch('hl.dsp.layout(' + luaValue('focus r') + ')')
await wait(250)
const afterFocus = (await service.activeWindow())?.class
report('scrolling focus dispatcher (focus r)', ['cap-a', 'cap-b', 'cap-c'].includes(afterFocus), 'active ' + afterFocus)

// ---------- 4. start an application from rofi ----------
let xDisplay = ''
try {
  const environment = await readFile('/proc/' + (await service.json('j/version'), service.instance.pid ?? 0) + '/environ', 'utf8').catch(() => '')
  for (const entry of environment.split('\0')) if (entry.startsWith('DISPLAY=')) xDisplay = entry.slice('DISPLAY='.length)
} catch {
  xDisplay = ''
}
if (xDisplay === '') {
  const environment = await readFile('/proc/' + (await findHyprlandPid(root, signature)) + '/environ', 'utf8').catch(() => '')
  for (const entry of environment.split('\0')) if (entry.startsWith('DISPLAY=')) xDisplay = entry.slice('DISPLAY='.length)
}
report('nested X display found', xDisplay !== '', 'DISPLAY=' + (xDisplay || 'none'))

if (xDisplay !== '') {
  const rofi = spawn('rofi', ['-dmenu', '-no-config', '-p', 'pick'], {
    env: { ...nestedEnv, DISPLAY: xDisplay },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  let selection = ''
  rofi.stdout.on('data', (chunk) => (selection += chunk.toString()))
  rofi.stdin.end('alpha\nbeta\ngamma\n')
  // rofi runs as a Wayland layer surface here, so it never appears in j/clients.
  // Wait for the layer (the same wait hypr_wait action:"layer" performs), then
  // focus it so injected keys land inside the launcher.
  let rofiLayer = null
  for (let attempt = 0; attempt < 50; attempt += 1) {
    await wait(120)
    const layers = await service.layers({})
    for (const info of Object.values(layers ?? {})) {
      for (const items of Object.values(info?.levels ?? {})) {
        for (const item of items ?? []) if (/rofi/i.test(String(item.namespace ?? ''))) rofiLayer = item
      }
    }
    if (rofiLayer) break
  }
  report('rofi layer opened', rofiLayer !== null, rofiLayer ? rofiLayer.namespace + ' ' + rofiLayer.w + 'x' + rofiLayer.h : 'missing')
  await wait(300)
  if (rofiLayer !== null) {
    await dispatch('hl.dsp.focus(' + luaValue({ window: 'class:rofi' }) + ')')
    await wait(250)
    const typed = await typeText(service, 'be', { method: 'keys' }, {})
    await wait(300)
    const key = await pressKeys(service.client, 'Return', 'tap', undefined, {})
    await wait(600)
    report('typed a filter into rofi', typed.ok === true, JSON.stringify(typed))
    report('rofi returned the chosen entry', selection.trim() === 'beta', JSON.stringify(selection.trim()) + ' key=' + JSON.stringify(key))
  }
  try {
    rofi.kill('SIGKILL')
  } catch {
    /* already gone */
  }
}

async function findHyprlandPid(rootDir, sig) {
  const { readdir } = await import('node:fs/promises')
  const entries = await readdir('/proc').catch(() => [])
  for (const entry of entries) {
    if (!/^[0-9]+$/.test(entry)) continue
    const environ = await readFile('/proc/' + entry + '/environ', 'utf8').catch(() => '')
    if (environ.includes('HYPRLAND_INSTANCE_SIGNATURE=' + sig)) return Number(entry)
  }
  return 0
}

// cleanup
for (const name of ['cap-a', 'cap-b', 'cap-c', 'rofi']) {
  await dispatch('hl.dsp.window.close(' + luaValue({ window: 'class:' + name }) + ')').catch(() => {})
}
service.dispose()
console.log(failures === 0 ? '\ncapability checks passed' : '\n' + failures + ' check(s) failed')
process.exit(failures === 0 ? 0 : 1)
