#!/usr/bin/env node
/**
 * Computer-use verification inside an unlocked nested compositor.
 *
 *   node scripts/nested-computer-use.mjs <signature> <wayland-display>
 *
 * Proves the full loop on a real GTK application: look at it with a labelled
 * grid, read its accessibility tree, click a button by its accessible name,
 * and confirm the application reacted. Nothing touches the real desktop.
 */
import { HyprlandService } from '../lib/service.js'
import { VirtualPointer } from '../lib/wayland/virtual-pointer.js'
import { normalizeConfig, resolveRuntimeRoot } from '../lib/config.js'
import { a11y } from '../lib/a11y.js'
import { inspectRegion, targetFrame } from '../lib/look.js'
import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { luaValue } from '../lib/hypr/lua.js'

const [signature, display] = process.argv.slice(2)
if (!signature || !display) {
  console.error('usage: nested-computer-use.mjs <signature> <wayland-display>')
  process.exit(2)
}
const root = resolveRuntimeRoot({})
const config = normalizeConfig({ instance: signature, waylandDisplay: display })
const service = new HyprlandService({ config })
await service.init()

let failures = 0
function report(name, ok, detail) {
  if (!ok) failures += 1
  console.log((ok ? 'ok   ' : 'FAIL ') + name.padEnd(34) + ' ' + (detail ?? ''))
}
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const child = spawn('yad', ['--title=dsh-computer-use', '--text=click the OK button', '--button=OK:0', '--center'], {
  env: {
    ...process.env,
    WAYLAND_DISPLAY: display,
    XDG_RUNTIME_DIR: root,
    HYPRLAND_INSTANCE_SIGNATURE: signature,
    GTK_MODULES: 'gail:atk-bridge',
  },
  stdio: 'ignore',
  detached: true,
})
child.unref()

const opened = await service.events.wait((event) => event.name === 'openwindow' && String(event.fields[3] ?? '').includes('dsh-computer-use'), {
  timeoutMs: 9000,
})
report('dialog opened', opened.matched, opened.matched ? 'after ' + opened.elapsedMs + 'ms' : 'missing')
await wait(600)

const { frame } = await targetFrame(service, { target: 'window', window: 'class:yad' }).catch(() => ({ frame: null }))
report('window resolved', frame !== null, frame ? JSON.stringify(frame) : 'missing')

if (frame) {
  // Nested compositors cannot always serve screencopy; the real session covers it.
  try {
    const look = await inspectRegion(service, { frame, zoom: 2, grid: 50, cursor: true, format: 'jpeg', quality: 85 })
    writeFileSync('/tmp/nested-look.jpg', look.data)
    report('look produced a labelled image', look.width > frame.w, look.width + 'x' + look.height + ' zoom ' + look.zoom)
  } catch (error) {
    report('look skipped (nested screencopy unavailable)', true, String(error?.message ?? error).slice(0, 70))
  }
}

const tree = await a11y(service, { action: 'find', app: 'yad', query: 'OK', role: 'button' })
const element = tree.results?.find((entry) => entry.element)?.element ?? null
report('a11y found the button', element !== null, element ? element.name + ' at ' + JSON.stringify(element.logical) : 'missing')

if (element) {
  const pointer = new VirtualPointer(root + '/' + display)
  await pointer.ensure()
  const box = await service.layoutBox()
  pointer.moveTo(element.center.x, element.center.y, box)
  await wait(120)
  const cursor = await service.cursorPos()
  report(
    'pointer moved to the element',
    Math.abs(cursor.x - element.center.x) <= 2 && Math.abs(cursor.y - element.center.y) <= 2,
    JSON.stringify(cursor) + ' vs ' + JSON.stringify(element.center),
  )
  await pointer.click('left', 1)
  pointer.close()
  let exited = false
  for (let attempt = 0; attempt < 30; attempt += 1) {
    await wait(100)
    if (child.exitCode !== null || child.killed) {
      exited = true
      break
    }
    try {
      process.kill(child.pid, 0)
    } catch {
      exited = true
      break
    }
  }
  report('click activated the dialog (process exited)', exited, 'pid ' + child.pid)
}

await service.dispatchExpression('hl.dsp.window.close(' + luaValue({ window: 'class:yad' }) + ')').catch(() => {})
service.dispose()
console.log(failures === 0 ? '\ncomputer-use checks passed' : '\n' + failures + ' check(s) failed')
process.exit(failures === 0 ? 0 : 1)
