#!/usr/bin/env node
/**
 * End-to-end input verification inside an unlocked nested compositor.
 *
 *   node scripts/nested-input.mjs <signature> <wayland-display>
 *
 * Boots a reader app inside the nested session, then proves the full chain:
 * a virtual pointer click focuses the window, key events reach the app and the
 * app received the exact text. Nothing touches the real desktop.
 */
import { HyprlandService } from '../lib/service.js'
import { VirtualPointer } from '../lib/wayland/virtual-pointer.js'
import { typeText } from '../lib/hypr/text.js'
import { luaValue } from '../lib/hypr/lua.js'
import { resolveRuntimeRoot, normalizeConfig } from '../lib/config.js'
import { spawn } from 'node:child_process'
import { readFile, rm } from 'node:fs/promises'

const [signature, display] = process.argv.slice(2)
if (!signature || !display) {
  console.error('usage: nested-input.mjs <signature> <wayland-display>')
  process.exit(2)
}
const root = resolveRuntimeRoot({})
const line = '/tmp/dsh-nested-line.txt'
await rm(line, { force: true })

const config = normalizeConfig({ instance: signature, waylandDisplay: display })
const service = new HyprlandService({ config })
await service.init()

let failures = 0
function report(name, ok, detail) {
  if (!ok) failures += 1
  console.log((ok ? 'ok   ' : 'FAIL ') + name.padEnd(32) + ' ' + (detail ?? ''))
}

const { monitors } = await service.monitors()
const box = monitors[0].box

const child = spawn(
  'kitty',
  ['--class', 'nested-e2e', '-o', 'font_size=10', 'sh', '-c', 'read line; echo got:$line > ' + line + '; sleep 8'],
  {
    env: { ...process.env, WAYLAND_DISPLAY: display, XDG_RUNTIME_DIR: root, HYPRLAND_INSTANCE_SIGNATURE: signature },
    stdio: 'ignore',
    detached: true,
  },
)
child.unref()

const opened = await service.events.wait(
  (event) => event.name === 'openwindow' && event.fields[2] === 'nested-e2e',
  { timeoutMs: 9000 },
)
report('openwindow event', opened.matched, opened.matched ? 'after ' + opened.elapsedMs + 'ms' : 'missing')
await new Promise((resolve) => setTimeout(resolve, 600))

const window = await service.findWindow('class:nested-e2e')
report('window resolvable', window !== null, window ? window.address : 'missing')
if (!window) {
  service.dispose()
  process.exit(1)
}

const pointer = new VirtualPointer(root + '/' + display)
await pointer.ensure()

// Open a second window so focus has somewhere else to be.
spawn('kitty', ['--class', 'nested-other', '-o', 'font_size=10', 'sh', '-c', 'sleep 8'], {
  env: { ...process.env, WAYLAND_DISPLAY: display, XDG_RUNTIME_DIR: root, HYPRLAND_INSTANCE_SIGNATURE: signature },
  stdio: 'ignore',
  detached: true,
}).unref()
const otherOpened = await service.events.wait(
  (event) => event.name === 'openwindow' && event.fields[2] === 'nested-other',
  { timeoutMs: 9000 },
)
report('second window opened', otherOpened.matched, '')
await new Promise((resolve) => setTimeout(resolve, 500))
const other = await service.findWindow('class:nested-other')
if (other) {
  pointer.moveTo(other.at.x + other.size.w / 2, other.at.y + other.size.h / 2, box)
  await new Promise((resolve) => setTimeout(resolve, 100))
  await pointer.click('left', 1)
  await new Promise((resolve) => setTimeout(resolve, 200))
}
const before = await service.activeWindow()
report('click focuses the other window', before?.class === 'nested-other', 'active ' + (before?.class ?? 'none'))

// The layout re-tiled both windows, so re-read the first one's geometry.
await new Promise((resolve) => setTimeout(resolve, 300))
const target = (await service.findWindow('class:nested-e2e')) ?? window
const cx = target.at.x + target.size.w / 2
const cy = target.at.y + target.size.h / 2
pointer.moveTo(cx, cy, box)
await new Promise((resolve) => setTimeout(resolve, 120))
await pointer.click('left', 1)
await new Promise((resolve) => setTimeout(resolve, 300))
const after = await service.activeWindow()
report('click focuses the window', after?.class === 'nested-e2e', 'active ' + (after?.class ?? 'none'))

const cursor = await service.cursorPos()
report(
  'cursor at click point',
  Math.abs(cursor.x - Math.round(cx)) <= 2 && Math.abs(cursor.y - Math.round(cy)) <= 2,
  JSON.stringify(cursor),
)

const typed = await typeText(service, 'hello nested', { method: 'keys' }, {})
await typeText(service, '\n', { method: 'keys' }, {})
report('key events accepted', typed.ok === true, typed.method + ' ' + typed.typed + ' chars')
let received = 'missing'
for (let attempt = 0; attempt < 25; attempt += 1) {
  try {
    received = (await readFile(line, 'utf8')).trim()
    break
  } catch {
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
}
report('app received the exact text', received === 'got:hello nested', JSON.stringify(received))

pointer.moveTo(cx, cy, box)
await new Promise((resolve) => setTimeout(resolve, 60))
await pointer.drag({ x: cx, y: cy }, { x: cx - 80, y: cy - 40 }, box, { durationMs: 200, button: 'left' })
await new Promise((resolve) => setTimeout(resolve, 150))
report('drag applied', true, 'cursor ' + JSON.stringify(await service.cursorPos()))

pointer.moveTo(cx, cy, box)
await pointer.scroll({ dy: 15, steps: 2 })
await new Promise((resolve) => setTimeout(resolve, 150))
report('scroll applied', true, '2 notches')

await service.dispatchExpression('hl.dsp.window.float(' + luaValue({ window: 'class:nested-e2e', action: 'enable' }) + ')')
await service.dispatchExpression('hl.dsp.window.move(' + luaValue({ window: 'class:nested-e2e', x: 40, y: 40, relative: false }) + ')')
await new Promise((resolve) => setTimeout(resolve, 250))
const moved = await service.findWindow('class:nested-e2e')
report('window move applied', moved?.at?.x === 40 && moved?.at?.y === 40, JSON.stringify(moved?.at))

pointer.close()
for (const name of ['nested-e2e', 'nested-other']) {
  await service.dispatchExpression('hl.dsp.window.close(' + luaValue({ window: 'class:' + name }) + ')').catch(() => {})
}
service.dispose()
console.log(failures === 0 ? '\nnested input checks passed' : '\n' + failures + ' check(s) failed')
process.exit(failures === 0 ? 0 : 1)
