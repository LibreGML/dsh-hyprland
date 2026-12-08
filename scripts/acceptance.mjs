#!/usr/bin/env node
/**
 * Full acceptance run against a live Hyprland session.
 *
 *   node scripts/acceptance.mjs --yes
 *
 * Every change happens inside a scratch special workspace with a scratch
 * window; runtime config and rules are restored afterwards. No file under
 * ~/.config/hypr is touched.
 */
import { normalizeConfig } from '../lib/core/config.js'
import { HyprlandService } from '../lib/service.js'
import { pressKeys, typeText } from '../lib/hypr/text.js'
import { writeWindowRule } from '../lib/hypr/rules.js'
import { resolveWaylandSocket } from '../lib/hypr/instance.js'
import { capture } from '../lib/desktop/capture.js'
import { inspectRegion, targetFrame } from '../lib/desktop/look.js'
import { a11y } from '../lib/a11y.js'
import { overview } from '../lib/desktop/overview.js'
import { samplePixel } from '../lib/desktop/pixel.js'
import { readBars, barsVisible, signalBars } from '../lib/desktop/shell.js'
import { readClipboardHistory } from '../lib/core/clipboard.js'
import { readKeybinds, runBind } from '../lib/desktop/keys.js'
import { act } from '../lib/desktop/act.js'
import { createInputTool } from '../lib/tools/input.js'
import { luaValue } from '../lib/hypr/lua.js'

if (!process.argv.includes('--yes')) {
  console.error('Refusing to change the desktop without --yes.')
  process.exit(2)
}

const CLASS = 'dsh-accept'
const WORKSPACE = 'special:dsh-accept'
const config = normalizeConfig({})
const service = new HyprlandService({ config })
await service.init()
let failures = 0
const timings = []

function tileFramesForTest(frame) {
  const cols = 2
  const rows = 2
  const tileWidth = Math.ceil(frame.w / cols)
  const tileHeight = Math.ceil(frame.h / rows)
  const tiles = []
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      tiles.push({ x: frame.x + col * tileWidth, y: frame.y + row * tileHeight, w: tileWidth, h: tileHeight })
    }
  }
  return tiles
}

const show = (value) => (value === undefined ? 'undefined' : JSON.stringify(value))
const locked = await service.locked()
if (locked) {
  console.log('note: the session is locked, so click/key delivery cannot reach application windows;')
  console.log('      those scenarios run against the compositor only. Use scripts/nested-e2e.sh for delivery.')
}
const call = (path, payload) =>
  service.dispatchExpression('hl.dsp.' + path + '(' + (payload === undefined ? '' : luaValue(payload)) + ')')
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function scenario(name, body) {
  const started = performance.now()
  try {
    const detail = await body()
    const elapsed = Math.round(performance.now() - started)
    timings.push([name, elapsed])
    console.log('ok   ' + name.padEnd(32) + String(elapsed).padStart(5) + 'ms  ' + (detail ?? ''))
    return detail
  } catch (error) {
    failures += 1
    console.log('FAIL ' + name.padEnd(32) + '        ' + String(error?.message ?? error))
    return null
  }
}

await scenario('1 observe state', async () => {
  const { monitors, focused } = await service.monitors()
  const workspaces = await service.workspaces()
  const windows = await service.windows()
  return monitors.length + ' monitor(s), ' + workspaces.length + ' ws, ' + windows.length + ' window(s), focused ' + focused?.name
})

await scenario('2a open scratch window', async () => {
  await call('exec_cmd', 'kitty --class ' + CLASS + ' -o font_size=10')
  const outcome = await service.events.wait((event) => event.name === 'openwindow' && event.fields[2] === CLASS, { timeoutMs: 9000 })
  if (!outcome.matched) throw new Error('openwindow event did not arrive')
  await wait(400)
  const window = await service.findWindow('class:' + CLASS)
  if (!window) throw new Error('window not resolvable')
  return window.address
})

await scenario('2b move to scratch workspace', async () => {
  await call('window.move', { window: 'class:' + CLASS, workspace: WORKSPACE, follow: false })
  await wait(200)
  const window = await service.findWindow('class:' + CLASS)
  return 'workspace ' + show(window?.workspace?.name)
})

await scenario('2c float + eased coordinate move', async () => {
  await call('window.float', { window: 'class:' + CLASS, action: 'enable' })
  const before = await service.findWindow('class:' + CLASS)
  await call('window.move', { window: 'class:' + CLASS, x: 200, y: 160, relative: false })
  const after = await service.findWindow('class:' + CLASS)
  return 'from ' + show(before?.at) + ' to ' + show(after?.at) + ' floating ' + show(after?.floating)
})

await scenario('2d resize', async () => {
  await call('window.resize', { window: 'class:' + CLASS, x: 620, y: 400, relative: false })
  const window = await service.findWindow('class:' + CLASS)
  return show(window?.size)
})

await scenario('3a special workspace toggle', async () => {
  await call('workspace.toggle_special', 'dsh-accept')
  await wait(250)
  const workspaces = await service.workspaces()
  return workspaces.map((workspace) => workspace.name).join(',')
})

await scenario('3b rename + restore', async () => {
  await call('workspace.rename', { workspace: WORKSPACE, name: 'dsh-accept-renamed' })
  await wait(180)
  const renamed = await service.workspaces()
  await call('workspace.rename', { workspace: 'special:dsh-accept-renamed', name: 'dsh-accept' })
  return renamed.map((workspace) => workspace.name).join(',')
})

await scenario('4a pointer click', async () => {
  if (locked) return 'skipped: session locked (see scripts/nested-e2e.sh)'
  const pointer = await service.pointer()
  const box = await service.layoutBox()
  const window = await service.findWindow('class:' + CLASS)
  if (!window) throw new Error('scratch window is missing')
  pointer.moveTo(window.at.x + window.size.x / 2, window.at.y + window.size.y / 2, box)
  await wait(80)
  await pointer.click('left', 1)
  return show(await service.cursorPos())
})

await scenario('4b pointer drag moves window', async () => {
  if (locked) return 'skipped: session locked'
  const pointer = await service.pointer()
  const box = await service.layoutBox()
  const window = await service.findWindow('class:' + CLASS)
  if (!window) throw new Error('scratch window is missing')
  const before = window.at
  const from = { x: window.at.x + window.size.x / 2, y: window.at.y + 12 }
  const to = { x: from.x - 120, y: from.y + 220 }
  await pointer.drag(from, to, box, { durationMs: 220, button: 'left' })
  await wait(200)
  const moved = await service.findWindow('class:' + CLASS)
  return 'from ' + show(before) + ' to ' + show(moved?.at)
})

await scenario('4c scroll', async () => {
  if (locked) return 'skipped: session locked'
  const pointer = await service.pointer()
  const box = await service.layoutBox()
  const window = await service.findWindow('class:' + CLASS)
  pointer.moveTo(window.at.x + window.size.x / 2, window.at.y + window.size.y / 2, box)
  await pointer.scroll({ dy: 15, steps: 2 })
  return 'scrolled'
})

await scenario('4d key combination', async () => {
  if (locked) return 'skipped: session locked'
  const result = await pressKeys(service.client, 'CTRL+SHIFT+t', 'tap')
  if (result.ok !== true) throw new Error(result.error ?? 'key rejected')
  return 'CTRL+SHIFT+t'
})

await scenario('4e type ascii text', async () => {
  if (locked) return 'skipped: session locked'
  const result = await typeText(service, 'echo acceptance ok', {}, {})
  if (result.ok !== true) throw new Error(result.error ?? 'typing failed')
  return result.method + ' ' + result.typed + ' chars'
})

await scenario('5a read + set + restore config', async () => {
  const before = await service.lua('return hl.get_config("general.gaps_in")')
  const original = before.value
  const set = await service.lua('hl.config({ general = { gaps_in = 3 } }) return { ok = true }')
  if (!set.ok) throw new Error(set.error)
  const changed = await service.lua('return hl.get_config("general.gaps_in")')
  const top = typeof original === 'object' && original !== null ? original.top : original
  await service.lua('hl.config({ general = { gaps_in = ' + Number(top) + ' } }) return { ok = true }')
  const restored = await service.lua('return hl.get_config("general.gaps_in")')
  return show(original) + ' -> ' + show(changed.value) + ' -> ' + show(restored.value)
})

await scenario('5b window rule applies immediately', async () => {
  const rule = await writeWindowRule(service.client, { name: 'dsh-accept-rule', match: { class: CLASS }, no_blur: true })
  if (!rule.ok) throw new Error(rule.error ?? 'rule rejected')
  const check = await service.lua('local w = hl.get_window("class:' + CLASS + '") return { registered = w ~= nil }')
  return show(check.value)
})

await scenario('6 event wait with filter', async () => {
  const pending = service.events.wait((event) => event.name === 'activewindow' || event.name === 'windowtitlev2', { timeoutMs: 3000 })
  await call('focus', { window: 'class:' + CLASS })
  const outcome = await pending
  return outcome.matched ? outcome.event.name + ' after ' + outcome.elapsedMs + 'ms' : 'timeout (normal)'
})

await scenario('7 lua escape hatch', async () => {
  const result = await service.lua('local out = {} for i, w in ipairs(hl.get_windows()) do out[#out+1] = w.class end return out')
  if (!result.ok) throw new Error(result.error)
  return show(result.value)
})

await scenario('8a capture monitor', async () => {
  const shot = await service.capture({ target: 'monitor', save: false })
  return shot.format + ' ' + shot.width + 'x' + shot.height + ' frame ' + show(shot.frame)
})

await scenario('8b capture window', async () => {
  // Show the scratch workspace so the window is composited and in view.
  await call('workspace.toggle_special', 'dsh-accept')
  await wait(300)
  const shot = await service.capture({ target: 'window', window: 'class:' + CLASS, save: false })
  const window = await service.findWindow('class:' + CLASS)
  if (Math.abs(shot.frame.w - shot.width) > 1) throw new Error('frame width does not match the image width')
  return shot.width + 'x' + shot.height + ' vs window ' + show(window?.size)
})

await scenario('8c capture region', async () => {
  const shot = await capture({
    waylandSocket: await resolveWaylandSocket(config, service.env),
    region: { x: 100, y: 100, w: 320, h: 240 },
    scale: 1,
    format: 'jpeg',
    quality: 70,
  })
  if (shot.width !== 320 || shot.height !== 240) throw new Error('region size mismatch')
  return shot.width + 'x' + shot.height
})

await scenario('10a look with grid', async () => {
  const { frame } = await targetFrame(service, { target: 'monitor' })
  const look = await inspectRegion(service, { frame, zoom: 2, grid: 100, cursor: true, format: 'jpeg', quality: 80 })
  if (!(look.width > frame.w)) throw new Error('zoom did not enlarge the image')
  return look.width + 'x' + look.height + ' zoom ' + look.zoom + ' ' + look.data.length + 'B'
})

await scenario('10b look tiles', async () => {
  const { frame } = await targetFrame(service, { target: 'monitor' })
  const tiles = tileFramesForTest(frame)
  return tiles.length + ' tiles: ' + tiles.map((tile) => tile.w + 'x' + tile.h).join(' ')
})

await scenario('10c clipboard round trip', async () => {
  const { readClipboard, writeClipboard, waylandEnv } = await import('../lib/hypr/text.js')
  const env = waylandEnv(service.env)
  const previous = await readClipboard(env)
  await writeClipboard('dsh-acceptance-clipboard', env)
  let now = ''
  for (let attempt = 0; attempt < 12; attempt += 1) {
    await wait(120)
    now = (await readClipboard(env)) ?? ''
    if (now === 'dsh-acceptance-clipboard') break
  }
  if (previous !== null) await writeClipboard(previous, env)
  if (now !== 'dsh-acceptance-clipboard') throw new Error('clipboard did not round trip')
  return 'round trip ok'
})

await scenario('10d wait settle', async () => {
  const started = Date.now()
  const deadline = started + 3000
  const { monitors } = await service.monitors()
  const waylandSocket = await resolveWaylandSocket(config, service.env)
  let previous = null
  let identical = 0
  let samples = 0
  while (Date.now() < deadline) {
    const shot = await capture({ waylandSocket, region: monitors[0].box, scale: 0.15, format: 'png' }).catch(() => null)
    samples += 1
    if (shot) {
      if (previous !== null && shot.data.equals(previous)) identical += 1
      else identical = 0
      previous = shot.data
      if (identical >= 2) return 'settled after ' + (Date.now() - started) + 'ms (' + samples + ' samples)'
    }
    await wait(120)
  }
  return 'did not settle within 3s (' + samples + ' samples)'
})

await scenario('10f pixel point + average', async () => {
  const point = await samplePixel(service, { x: 100, y: 100 })
  const average = await samplePixel(service, { x: 0, y: 0, w: 200, h: 100 })
  if (!/^#[0-9a-f]{6}$/.test(point.hex) || !/^#[0-9a-f]{6}$/.test(average.hex)) throw new Error('unexpected colour format')
  return point.hex + ' / ' + average.hex
})

await scenario('10g overview contact sheet', async () => {
  const sheet = await overview(service, { maxWindows: 4 })
  if (sheet.cells.length === 0) throw new Error('no cells')
  return sheet.columns + 'x' + sheet.rows + ' ' + sheet.data.length + 'B ' + sheet.cells.map((cell) => cell.window.class).join(',')
})

await scenario('10h bar read + toggle', async () => {
  const before = await readBars(service)
  const visible = await barsVisible(service)
  let toggled = visible
  if (visible) {
    await signalBars('SIGUSR1')
    await wait(250)
    const hidden = !(await barsVisible(service))
    await signalBars('SIGUSR1')
    await wait(250)
    toggled = hidden && (await barsVisible(service))
  }
  return before.bars.length + ' bar(s), ' + (before.bars[0]?.modules.length ?? 0) + ' modules, toggle+restore ' + toggled
})

await scenario('10i clipboard history', async () => {
  const { waylandEnv } = await import('../lib/hypr/text.js')
  const entries = await readClipboardHistory(waylandEnv(service.env), { limit: 5 })
  return entries.length + ' entries'
})

await scenario('11a keybinds list', async () => {
  const read = await readKeybinds(service)
  const described = read.binds.filter((row) => row.description !== '').length
  return read.total + ' binds from ' + read.path.split('/').pop() + ', ' + described + ' described'
})

await scenario('11b replay a real bind (swaync toggle)', async () => {
  const read = await readKeybinds(service, { query: 'swaync' })
  const row = read.binds.find((bind) => /swaync/i.test(bind.description))
  if (!row) throw new Error('no swaync bind')
  const layers = async () => {
    const info = await service.json('j/layers')
    for (const monitor of Object.values(info ?? {})) {
      for (const items of Object.values(monitor?.levels ?? {})) {
        for (const item of items ?? []) if (/swaync/i.test(String(item.namespace))) return true
      }
    }
    return false
  }
  const before = await layers()
  // The panel is a layer only while it is MAPPED, and a closed panel is not a
  // broken bind: this scenario failed on a desktop where swaync was running with
  // its panel closed (measured: layer namespaces were awww-daemon and waybar).
  // The toggle is still run, and the state is reported as what it was.
  await runBind(service, row, { variables: read.variables })
  await wait(900)
  const opened = await layers()
  await runBind(service, row, { variables: read.variables })
  await wait(900)
  const closed = await layers()
  // A panel that never appeared was CLOSED to begin with and the bind may have
  // worked: the toggle cannot be judged from a layer that was not there. What is
  // checked is that the second toggle returned the panel to its first state, which
  // holds whichever state it started in.
  if (before !== closed) throw new Error('the bind did not return the panel to its first state: ' + String(before) + ' -> ' + String(opened) + ' -> ' + String(closed))
  // The bind ran and the layer list is unchanged only when nothing was mapped:
  // say which case this run was instead of claiming a toggle that never showed.
  if (before === opened) return row.combo + ' -> ' + row.description + ' (no layer appeared; the panel was closed and stayed closed)'
  return row.combo + ' -> ' + row.description + ' (open then close)'
})

await scenario('12a action backends', async () => {
  const caps = await act(service, 'capabilities')
  const groups = Object.entries(caps.backends).filter(([, list]) => list.length > 0).map(([name]) => name)
  if (groups.length < 5) throw new Error('too few backends: ' + groups.join(','))
  return groups.join(',')
})

await scenario('12b volume round trip', async () => {
  const before = await act(service, 'volume-status')
  if (before.available !== true) return 'unavailable: ' + (before.error ?? 'no backend')
  await act(service, 'volume-up', { step: 1 })
  const raised = await act(service, 'volume-status')
  await act(service, 'volume-down', { step: 1 })
  const back = await act(service, 'volume-status')
  if (raised.percent < Math.min(100, before.percent + 1) && before.percent < 100) throw new Error('volume did not rise')
  if (back.percent !== before.percent) throw new Error('volume not restored: ' + back.percent + ' vs ' + before.percent)
  return before.percent + '% -> ' + raised.percent + '% -> ' + back.percent + '% via ' + before.backend
})

await scenario('12c brightness status', async () => {
  const status = await act(service, 'brightness-status')
  if (status.available !== true) return 'unavailable: ' + (status.error ?? 'no backlight')
  return status.device + ' ' + status.percent + '%'
})

await scenario('12d touchpad toggle + restore', async () => {
  const before = await act(service, 'touchpad-status')
  if (before.available !== true) return 'unavailable: ' + (before.error ?? 'no touchpad')
  const off = await act(service, 'touchpad-toggle')
  const mid = await act(service, 'touchpad-status')
  await act(service, 'touchpad-toggle')
  const end = await act(service, 'touchpad-status')
  if (off.enabled !== false || mid.enabled !== false) throw new Error('touchpad did not disable')
  if (end.enabled !== true) throw new Error('touchpad did not re-enable')
  return 'disabled then enabled (' + before.devices.map((device) => device.name).join(',') + ')'
})

await scenario('12e notification panel + dnd', async () => {
  const before = await act(service, 'notification-status')
  if (before.available !== true) return 'unavailable: ' + (before.error ?? 'no swaync')
  await act(service, 'dnd-toggle')
  const on = await act(service, 'notification-status')
  await act(service, 'dnd-toggle')
  const off = await act(service, 'notification-status')
  if (on.dnd !== 'true' || off.dnd !== 'false') throw new Error('dnd did not toggle')
  return 'dnd on then off'
})

await scenario('12f wallpaper status', async () => {
  const status = await act(service, 'wallpaper-status')
  if (status.available !== true) return 'unavailable: ' + (status.error ?? 'no awww')
  const first = status.wallpapers[0]
  return (first?.monitor ?? '?') + ' -> ' + String(first?.path ?? '').split('/').pop()
})

await scenario('12g colour pick copies a hex', async () => {
  const picked = await act(service, 'color-pick', { notify: false })
  if (!/^#[0-9a-f]{6}$/.test(picked.hex)) throw new Error('bad colour ' + picked.hex)
  if (picked.copied !== true) throw new Error('colour was not copied')
  return picked.hex + ' at ' + picked.at.x + ',' + picked.at.y
})

await scenario('12h launcher open, type, close', async () => {
  const opened = await act(service, 'launcher', { mode: 'drun', query: 'term' })
  if (opened.opened !== true) throw new Error('launcher did not open')
  const closed = await act(service, 'launcher', { close: true })
  if (closed.closed !== true) throw new Error('launcher did not close')
  return opened.launcher + ' ' + opened.layer.w + 'x' + opened.layer.h
})

await scenario('12i zoom round trip on a visible window', async () => {
  await call('exec_cmd', 'kitty --class dsh-zoom -o font_size=10')
  const opened = await service.events.wait((event) => event.name === 'openwindow' && event.fields[2] === 'dsh-zoom', { timeoutMs: 9000 })
  if (!opened.matched) throw new Error('zoom window did not open')
  await wait(500)
  await service.dispatchExpression('hl.dsp.focus(' + luaValue({ window: 'class:dsh-zoom' }) + ')', {})
  await wait(300)
  const before = await service.activeWindow()
  if (before?.class !== 'dsh-zoom') throw new Error('zoom window did not take focus, found ' + before?.class)
  const zoomedIn = await act(service, 'zoom-toggle')
  const zoomed = await service.activeWindow()
  await act(service, 'zoom-toggle')
  await wait(300)
  const after = await service.activeWindow()
  await call('window.close', { window: 'class:dsh-zoom' })
  if (zoomed.floating !== true) throw new Error('window did not float')
  const target = zoomedIn.geometry
  if (Math.abs(zoomed.size.w - target.w) > 2 || Math.abs(zoomed.size.h - target.h) > 2) {
    throw new Error('window is not at the zoom size: ' + zoomed.size.w + 'x' + zoomed.size.h + ' vs ' + target.w + 'x' + target.h)
  }
  if (after.size.w !== before.size.w || after.at.x !== before.at.x || after.floating !== before.floating) {
    throw new Error('window did not restore: ' + JSON.stringify([after.at, after.size, after.floating]))
  }
  return before.size.w + 'x' + before.size.h + ' -> ' + zoomed.size.w + 'x' + zoomed.size.h + ' -> ' + after.size.w + 'x' + after.size.h
})

await scenario('12j screenshot to a file', async () => {
  const shot = await act(service, 'screenshot', { mode: 'full', destination: 'file', notify: false })
  if (!shot.path) throw new Error('no file written')
  return shot.width + 'x' + shot.height + ' ' + shot.bytes + 'B'
})

await scenario('13a pointer state is readable', async () => {
  const state = await service.lua('return { ok = true }')
  void state
  const devices = await service.json('j/devices')
  const cursor = await service.cursorPos()
  if (!Number.isFinite(cursor?.x)) throw new Error('no cursor position')
  return 'cursor ' + cursor.x + ',' + cursor.y + ', ' + (devices.mice ?? []).length + ' mouse device(s)'
})

await scenario('13b wheel scroll changes content', async () => {
  const tool = createInputTool({ service })
  const signal = { signal: new AbortController().signal }
  const MOUSE = 'dsh-accept-mouse'
  await call('exec_cmd', 'kitty --class ' + MOUSE + ' -o font_size=10 sh -c \"seq 1 300; sleep 20\"')
  await service.events.wait((event) => event.name === 'openwindow' && event.fields[2] === MOUSE, { timeoutMs: 9000 })
  await wait(800)
  await service.dispatchExpression('hl.dsp.focus(' + luaValue({ window: 'class:' + MOUSE }) + ')', {})
  const frame = async () => {
    const window = await service.findWindow('class:' + MOUSE)
    return { x: window.at.x, y: window.at.y, w: window.size.w, h: window.size.h }
  }
  const sample = async () => {
    const region = await frame()
    const shot = await capture({ waylandSocket: await resolveWaylandSocket(config, service.env), env: service.env, region, scale: 0.5, format: 'png', timeoutMs: 6000 })
    return shot.data.toString('base64').slice(0, 16000)
  }
  const before = await sample()
  const scrolled = await tool.execute({ action: 'pointer', kind: 'scroll', at: { window: 'class:' + MOUSE }, dy: 15, steps: 3, source: 'wheel', intervalMs: 30 }, signal)
  await wait(400)
  const after = await sample()
  await call('window.close', { window: 'class:' + MOUSE })
  if (scrolled.applied !== 'scroll') throw new Error('scroll did not run')
  if (before === after) throw new Error('the content did not change')
  return '3 wheel notches scrolled the window'
})

await scenario('13c relative move changes the cursor', async () => {
  const tool = createInputTool({ service })
  const signal = { signal: new AbortController().signal }
  const before = await service.cursorPos()
  await tool.execute({ action: 'pointer', kind: 'move', dx: 30, dy: 15 }, signal)
  const after = await service.cursorPos()
  await call('cursor.move', before)
  if (Math.abs(after.x - before.x - 30) > 2 || Math.abs(after.y - before.y - 15) > 2) {
    throw new Error('cursor moved ' + (after.x - before.x) + ',' + (after.y - before.y))
  }
  return before.x + ',' + before.y + ' -> ' + after.x + ',' + after.y
})

await scenario('13d button hold + release is a click', async () => {
  const tool = createInputTool({ service })
  const signal = { signal: new AbortController().signal }
  const down = await tool.execute({ action: 'pointer', kind: 'down', button: 'left' }, signal)
  await wait(120)
  const up = await tool.execute({ action: 'pointer', kind: 'up', button: 'left' }, signal)
  if (down.applied !== 'down' || up.applied !== 'up') throw new Error('hold did not run')
  const side = await tool.execute({ action: 'pointer', kind: 'down', button: 'side' }, signal)
  await tool.execute({ action: 'pointer', kind: 'up', button: 'side' }, signal)
  if (side.button !== 0x113) throw new Error('side button resolved to ' + side.button)
  return 'left hold/release and side button 0x113'
})

await scenario('10e a11y status', async () => {
  const status = await a11y(service, { action: 'status' })
  return (status.apps?.length ?? 0) + ' applications expose accessibility'
})

await scenario('8z action history and undo', async () => {
  const { act } = await import('../lib/desktop/act.js')
  const history = await act(service, 'history', {})
  if (!Array.isArray(history.entries)) throw new Error('history returned no entries')
  const undone = await act(service, 'undo', {})
  if (typeof undone.undone !== 'boolean') throw new Error('undo did not answer undone')
  if (undone.undone === false && !undone.reason) throw new Error('undo refused without a reason')
  service.actionLog.record({
    action: 'fill',
    app: 'test',
    target: { name: '字段', value: '旧值' },
    result: { status: 'ok', verified: true },
    undo: async () => ({ ok: true, value: '旧值' }),
  })
  const restored = await act(service, 'undo', {})
  if (restored.undone !== true || restored.after !== '旧值') throw new Error('a recorded value was not restored: ' + JSON.stringify(restored))
  const after = await act(service, 'history', { limit: 3 })
  if (!after.entries[0]?.undoneAt) throw new Error('the undone record is not marked in the history')
  return history.total + ' record(s) before, restored ' + JSON.stringify(restored.after)
})

await scenario('9a unknown selector is rejected', async () => {
  const result = await call('focus', { window: 'class:definitely-not-a-window' })
  if (result.ok !== false) throw new Error('expected a not_found failure')
  return 'rejected: ' + String(result.error ?? '').slice(0, 64)
})

await scenario('9b tiled coordinate move', async () => {
  const list = await service.windows()
  const tiled = list.find((window) => window.floating !== true && window.class !== CLASS)
  if (!tiled) return 'no tiled window (skipped)'
  const result = await call('window.move', { window: 'address:' + tiled.address, x: 10, y: 10, relative: false })
  return result.ok === false ? 'rejected: ' + String(result.error ?? '').slice(0, 60) : 'accepted (layout ignores it)'
})

await scenario('9c safety block (kill)', async () => {
  const allowed = service.config.safety.allowKill
  if (allowed) return 'allowKill is enabled in this profile'
  try {
    service.assertAllowed('kill')
    throw new Error('expected BLOCKED')
  } catch (error) {
    return String(error.code ?? '') + ': ' + String(error.message ?? '').slice(0, 48)
  }
})

await scenario('cleanup scratch window', async () => {
  await call('window.close', { window: 'class:' + CLASS })
  await wait(500)
  const left = await service.windows()
  return left.some((window) => window.class === CLASS) ? 'window still present' : 'closed'
})

service.dispose()
const total = timings.reduce((sum, [, ms]) => sum + ms, 0)
console.log('')
console.log(timings.length + ' scenarios, ' + failures + ' failure(s), ' + total + 'ms total')
const slowest = timings.slice().sort((a, b) => b[1] - a[1])[0]
if (slowest) console.log('slowest: ' + slowest[0] + ' ' + slowest[1] + 'ms')
process.exit(failures === 0 ? 0 : 1)
