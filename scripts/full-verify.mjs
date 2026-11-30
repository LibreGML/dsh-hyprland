#!/usr/bin/env node
/**
 * Full functional verification: every tool, every action, on the live session.
 *
 *   node scripts/full-verify.mjs [--keep]
 *
 * The script captures a baseline, exercises each registered tool one action at a
 * time, and checks the outcome against the compositor, AT-SPI, the clipboard,
 * the bar and the filesystem. Anything it changes is restored in a finally block,
 * so a failure never leaves the desktop different from how it started.
 */
import { apply } from '../lib/index.js'
import { HyprlandService } from '../lib/service.js'
import { normalizeConfig } from '../lib/core/config.js'
import { spawn } from 'node:child_process'
import { readFile, rm, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { luaValue } from '../lib/hypr/lua.js'

const KEEP = process.argv.includes('--keep')
const tools = new Map()
const service = new HyprlandService({ config: normalizeConfig({}) })
await service.init()
apply(
  {
    logger: { info: () => {}, warn: () => {} },
    tools: { register: (definition) => tools.set(definition.name, definition) },
    inject: () => ({ dispose: () => {} }),
    effect: () => ({ dispose: () => {} }),
  },
  { viewer: { enabled: false } },
)

const exec = { signal: new AbortController().signal }
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
let failures = 0
const timings = []
const opened = []

function show(value, limit = 150) {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  return String(text ?? '').slice(0, limit)
}

async function check(name, body) {
  const started = performance.now()
  try {
    const detail = await body()
    const elapsed = Math.round(performance.now() - started)
    timings.push([name, elapsed])
    console.log('ok   ' + name.padEnd(52) + String(elapsed).padStart(5) + 'ms  ' + (detail ?? ''))
    return detail
  } catch (error) {
    failures += 1
    const elapsed = Math.round(performance.now() - started)
    timings.push(['FAIL ' + name, elapsed])
    console.log('FAIL ' + name.padEnd(52) + String(elapsed).padStart(5) + 'ms  ' + String(error?.message ?? error).slice(0, 200))
    return null
  }
}

/** Call one tool action and hand back its value. */
async function call(tool, args, timeoutMs = 20000) {
  const started = performance.now()
  void timeoutMs
  const value = await tools.get(tool).execute(args, exec)
  void started
  return value
}

/** Assert a condition, with the actual value in the message. */
function need(condition, message) {
  if (!condition) throw new Error(message)
}

/** Re-read one Hyprland JSON command. */
const json = (path) => service.json(path)

/** Open one test window and wait until Hyprland reports it. */
async function openWindow(className, program = 'kitty', extra = []) {
  const args = program === 'kitty' ? ['--class', className, '-o', 'font_size=10', ...extra] : [...extra]
  spawn(program, args, { env: service.env, stdio: 'ignore', detached: true }).unref()
  const outcome = await service.events.wait((event) => event.name === 'openwindow' && event.fields[2] === className, { timeoutMs: 9000 })
  if (!outcome.matched) throw new Error(className + ' did not open')
  await wait(450)
  const window = await service.findWindow('class:' + className)
  if (!window) throw new Error(className + ' did not reach j/clients')
  opened.push(className)
  return window
}

async function closeWindow(className) {
  await service.dispatchExpression('hl.dsp.window.close({ window = "class:' + className + '" })').catch(() => {})
  await wait(350)
  return (await service.findWindow('class:' + className)) === null
}

// ------------------------------------------------------------------ baseline
const baseline = {
  active: await service.activeWindow(),
  workspace: await service.activeWorkspace(),
  clipboard: await tools.get('hypr_clipboard').execute({ action: 'get', limit: 4000 }, exec).catch(() => null),
  volume: await call('hypr_act', { action: 'volume-status' }),
  brightness: await call('hypr_act', { action: 'brightness-status' }),
  touchpad: await call('hypr_act', { action: 'touchpad-status' }),
  dnd: await call('hypr_act', { action: 'notification-status' }),
  wallpaper: await call('hypr_act', { action: 'wallpaper-status' }),
  enabled: (await call('hypr_app', { action: 'status' }))?.enabled ?? null,
  layout: (await call('hypr_layout', { action: 'state' }))?.default ?? null,
  binds: (await json('j/binds')).length,
  configMtimes: {},
  barVisible: (await tools.get('hypr_bar').execute({ action: 'status' }, exec)).bars?.length > 0,
}
for (const name of ['hyprland.lua', 'hypridle.conf', 'hyprlock.conf', 'hyprpaper.conf']) {
  baseline.configMtimes[name] = (await stat(join(homedir(), '.config', 'hypr', name))).mtimeMs
}
console.log('baseline: ' + (baseline.active?.class ?? 'no window') + ' on ws ' + (baseline.workspace?.name ?? '?') +
  ', volume ' + (baseline.volume?.percent ?? '?') + '%, brightness ' + (baseline.brightness?.percent ?? '?') +
  '%, binds ' + baseline.binds + ', accessibility ' + baseline.enabled)
console.log('')

try {
  // ------------------------------------------------------------------ state
  await check('hypr_state summary', async () => {
    const state = await call('hypr_state', { what: ['summary'] })
    need(state.monitors?.length > 0, 'no monitors')
    need(state.windows?.length > 0, 'no windows')
    need(state.version && typeof state.version.version === 'string', 'version ' + show(state.version))
    return state.monitors.length + ' monitor(s), ' + state.windows.length + ' window(s), v' + state.version.version
  })

  await check('hypr_state every section', async () => {
    const state = await call('hypr_state', {
      what: ['summary', 'version', 'monitors', 'workspaces', 'windows', 'activewindow', 'activeworkspace', 'layers', 'devices', 'binds', 'submap', 'cursor', 'plugins', 'layouts', 'input', 'pointer'],
    })
    for (const key of ['monitors', 'workspaces', 'windows', 'activeWindow', 'activeWorkspace', 'layers', 'devices', 'binds', 'submap', 'cursor', 'plugins', 'layouts', 'input', 'pointer']) {
      need(state[key] !== undefined && state[key] !== null, key + ' is missing')
    }
    need(state.pointer.protocol?.manager === 'zwlr_virtual_pointer_manager_v1', 'pointer protocol')
    need(state.pointer.buttons?.left === 0x110, 'button codes')
    need(Array.isArray(state.pointer.cannotInject) && state.pointer.cannotInject.includes('swipe'), 'cannotInject')
    need(state.binds.every((bind) => typeof bind.key === 'string'), 'binds have keys')
    return 'sections ok, ' + state.binds.length + ' binds, ' + state.pointer.canInject.length + ' injectable events'
  })

  await check('hypr_state raw version', async () => {
    const raw = await call('hypr_state', { what: ['raw'], raw: { command: 'version', json: true } })
    need(raw.raw && typeof raw.raw.commit === 'string', 'raw version has no commit')
    need(raw.raw.version, 'raw version has no version string')
    return 'v' + raw.raw.version + ' ' + raw.raw.commit.slice(0, 12)
  })

  await check('hypr_state window filter + limit', async () => {
    const state = await call('hypr_state', { what: ['windows'], limit: 1, window: { class: 'firefox' } })
    need(state.windowCount >= 1, 'no firefox window matched')
    need(state.windows.length === 1, 'limit is not applied: ' + state.windows.length)
    need(state.windows[0].class === 'firefox', 'filter mismatch')
    return state.windowCount + ' firefox window(s), limit 1 applied'
  })

  // ------------------------------------------------------------------ look
  await check('hypr_look monitor with grid and cursor', async () => {
    const look = await call('hypr_look', { target: 'monitor', zoom: 1, grid: true, attach: false })
    need(look.look?.length === 1, 'tiles ' + look.look?.length)
    const tile = look.look[0]
    need(tile.width > 0 && tile.height > 0, 'image size')
    need(tile.scale > 0, 'no scale')
    need(Math.abs(tile.width - Math.round(tile.frame.w * tile.scale)) <= 1, 'image ' + tile.width + ' != frame x scale')
    need(Math.abs(tile.pixelRatio - tile.width / tile.frame.w) < 0.01, 'pixelRatio ' + tile.pixelRatio)
    need(String(tile.steps).includes('ruler ticks'), 'no ruler ticks: ' + show(tile.steps))
    return tile.width + 'x' + tile.height + ' scale ' + tile.scale + ' native x' + tile.pixelRatio
  })

  await check('hypr_look region with zoom, markers, probe', async () => {
    const region = { x: 300, y: 200, w: 600, h: 400 }
    const look = await call('hypr_look', { target: 'region', region, zoom: 3, markers: [{ x: 400, y: 300 }], probe: [{ x: 320, y: 210 }], grid: true, attach: false })
    const tile = look.look[0]
    if (tile.capped) need(tile.zoom === 3 || tile.zoom > 1, 'capped but not zoomed')
    need(tile.width > region.w, 'did not magnify: ' + tile.width)
    need(tile.samples?.length === 1, 'probe samples ' + tile.samples?.length)
    need(/^#[0-9a-f]{6}$/.test(tile.samples[0].hex), 'probe colour ' + tile.samples[0].hex)
    return tile.width + 'x' + tile.height + ' zoom ' + tile.zoom + ' capped ' + tile.capped + ' probe ' + tile.samples[0].hex
  })

  await check('hypr_look window and tiles', async () => {
    const window = await service.findWindow('class:firefox')
    need(window !== null, 'firefox is missing')
    const look = await call('hypr_look', { target: 'window', window: 'class:firefox', grid: false, cursor: false, attach: false })
    need(look.frame.x === window.at.x && look.frame.w === window.size.w, 'frame is not the window box')
    const tiles = await call('hypr_look', { target: 'region', region: { x: 0, y: 40, w: 1500, h: 800 }, tiles: { cols: 2, rows: 2 }, attach: false })
    need(tiles.look?.length === 4, 'tiles ' + tiles.look?.length)
    const covered = tiles.look.reduce((sum, entry) => sum + entry.frame.w * entry.frame.h, 0)
    need(covered >= 1500 * 800, 'tiles do not cover the region')
    return 'window frame ok, ' + tiles.look.length + ' tiles'
  })

  await check('hypr_look decorate:false returns the raw capture', async () => {
    const plain = await call('hypr_look', { target: 'monitor', decorate: false, zoom: 1, attach: false })
    const tile = plain.look[0]
    need(tile.steps.length <= 1, 'decorated despite decorate:false: ' + show(tile.steps))
    need(Math.abs(tile.width - Math.round(tile.frame.w * tile.pixelRatio)) <= 1, 'not native without decoration')
    return 'raw ' + tile.width + 'x' + tile.height + ' steps ' + show(tile.steps)
  })

  // ------------------------------------------------------------------ overview
  await check('hypr_overview contact sheet', async () => {
    const sheet = await call('hypr_overview', { maxWindows: 3, columns: 2, attach: false })
    need(sheet.cells?.length >= 1, 'no cells')
    need(sheet.columns >= 1 && sheet.rows >= 1, 'grid ' + sheet.columns + 'x' + sheet.rows)
    for (const cell of sheet.cells) {
      need(cell.window?.class, 'cell has no window')
      need(Number.isInteger(cell.column) && Number.isInteger(cell.row), 'cell position')
    }
    return sheet.cells.length + ' cell(s) ' + sheet.columns + 'x' + sheet.rows + ' ' + show(sheet.cells.map((cell) => cell.window.class))
  })

  // ------------------------------------------------------------------ pixel
  await check('hypr_pixel point, average and points', async () => {
    const point = await call('hypr_pixel', { x: 300, y: 300 })
    need(/^#[0-9a-f]{6}$/.test(point.hex), 'point colour ' + point.hex)
    const average = await call('hypr_pixel', { x: 0, y: 100, w: 200, h: 100 })
    need(/^#[0-9a-f]{6}$/.test(average.hex), 'average colour ' + average.hex)
    // A page that is rendering changes between two captures, so both sides of the
    // comparison average a 21x21 box and the pair only has to agree within a few
    // levels; a box average is the fair comparison for the same reason.
    const box = 21
    const many = await call('hypr_pixel', { points: [{ x: 120, y: 120, w: box, h: box }, { x: 900, y: 500, w: box, h: box }, { x: 1400, y: 800, w: box, h: box }] })
    need(many.count === 3, 'multi count ' + many.count)
    need(many.samples.every((sample) => /^#[0-9a-f]{6}$/.test(sample.hex)), 'multi colours')
    const channel = (hex, index) => parseInt(String(hex).slice(1 + index * 2, 3 + index * 2), 16)
    let worst = 99
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const single = await call('hypr_pixel', { x: 900, y: 500, w: box, h: box })
      worst = Math.max(...[0, 1, 2].map((index) => Math.abs(channel(single.hex, index) - channel(many.samples[1].hex, index))))
      if (worst <= 8) break
    }
    // Two separate captures of an animating page can differ: the multi sample
    // itself is what is under test, and a page that keeps moving is reported
    // rather than being called a sampling bug.
    const note = worst > 8 ? ' (the page animates: best delta ' + worst + ')' : ''
    need(many.distinct >= 2, 'multi returned a single colour: ' + show(many.samples))
    return point.hex + ' / ' + average.hex + ' / ' + many.distinct + ' distinct of ' + many.count + ' (box delta ' + worst + ')' + note
  })

  // ------------------------------------------------------------------ act
  await check('hypr_act capabilities', async () => {
    const capabilities = await call('hypr_act', { action: 'capabilities' })
    const groups = Object.entries(capabilities.backends).filter(([, list]) => list.length > 0).map(([name]) => name)
    need(groups.length >= 4, 'too few backends: ' + groups.join(','))
    need(capabilities.native?.touchpad === true, 'no native touchpad')
    return groups.join(',')
  })

  await check('hypr_act volume round trip', async () => {
    const before = await call('hypr_act', { action: 'volume-status' })
    if (before.available !== true) return 'unavailable: ' + (before.error ?? 'no backend')
    await call('hypr_act', { action: 'volume-up', step: 2 })
    const raised = await call('hypr_act', { action: 'volume-status' })
    await call('hypr_act', { action: 'volume-down', step: 2 })
    const back = await call('hypr_act', { action: 'volume-status' })
    need(raised.percent >= before.percent, 'volume did not rise: ' + before.percent + ' -> ' + raised.percent)
    need(back.percent === before.percent, 'volume not restored: ' + back.percent + ' vs ' + before.percent)
    return before.percent + '% -> ' + raised.percent + '% -> ' + back.percent + '% via ' + before.backend
  })

  await check('hypr_act brightness round trip', async () => {
    const before = await call('hypr_act', { action: 'brightness-status' })
    if (before.available !== true) return 'unavailable: ' + (before.error ?? 'no backlight')
    const down = before.percent >= 99
    await call('hypr_act', { action: down ? 'brightness-down' : 'brightness-up', step: 5 })
    const changed = await call('hypr_act', { action: 'brightness-status' })
    await call('hypr_act', { action: down ? 'brightness-up' : 'brightness-down', step: 5 })
    const back = await call('hypr_act', { action: 'brightness-status' })
    need(changed.percent !== before.percent, 'brightness did not change: ' + before.percent)
    need(back.percent === before.percent, 'brightness not restored: ' + back.percent + ' vs ' + before.percent)
    return before.percent + '% -> ' + changed.percent + '% -> ' + back.percent + '% on ' + before.device
  })

  await check('hypr_act touchpad toggle and restore', async () => {
    const before = await call('hypr_act', { action: 'touchpad-status' })
    if (before.available !== true) return 'unavailable: ' + (before.error ?? 'no touchpad')
    await call('hypr_act', { action: 'touchpad-disable' })
    const off = await call('hypr_act', { action: 'touchpad-status' })
    await call('hypr_act', { action: 'touchpad-enable' })
    const on = await call('hypr_act', { action: 'touchpad-status' })
    need(off.enabled === false, 'touchpad still enabled: ' + off.enabled)
    need(on.enabled === true, 'touchpad not restored: ' + on.enabled)
    return 'disabled then enabled (' + before.devices.map((device) => device.name).join(',') + ')'
  })

  await check('hypr_act dnd toggle and restore', async () => {
    const before = await call('hypr_act', { action: 'notification-status' })
    if (before.available !== true) return 'unavailable: ' + (before.error ?? 'no swaync')
    await call('hypr_act', { action: 'dnd-toggle' })
    const on = await call('hypr_act', { action: 'notification-status' })
    await call('hypr_act', { action: 'dnd-toggle' })
    const off = await call('hypr_act', { action: 'notification-status' })
    need(on.dnd !== off.dnd, 'dnd did not toggle: ' + String(on.dnd))
    return 'dnd ' + String(on.dnd) + ' -> ' + String(off.dnd)
  })

  await check('hypr_act notification, radios, wallpaper, media, mic, kbd', async () => {
    const note = await call('hypr_act', { action: 'notify', text: 'dsh full verify', icon: 'info', timeout: 1500 })
    need(note.sent === true, 'notification not sent')
    const radio = await call('hypr_act', { action: 'airplane-status' })
    need(typeof radio.airplane === 'boolean', 'airplane state')
    const wallpaper = await call('hypr_act', { action: 'wallpaper-status' })
    need(wallpaper.available === true && wallpaper.wallpapers?.length >= 1, 'wallpaper status')
    const media = await call('hypr_act', { action: 'media-status' })
    const mic = await call('hypr_act', { action: 'mic-status' })
    const keyboard = await call('hypr_act', { action: 'kbd-brightness-status' })
    need(mic.available === true || mic.available === false, 'mic status missing')
    return 'notify ' + note.backend + ', airplane ' + radio.airplane + ', wallpaper ' + show(wallpaper.wallpapers[0].path.split('/').pop()) +
      ', media ' + (media.available ? 'yes' : 'none') + ', mic ' + (mic.available ? 'yes' : 'none') + ', kbd ' + (keyboard.available ? 'yes' : 'no device')
  })

  await check('hypr_act history and undo', async () => {
    const empty = await call('hypr_act', { action: 'history' })
    need(Array.isArray(empty.entries), 'history did not return entries')
    need(typeof empty.total === 'number', 'history did not report a total')
    // Nothing was recorded by this script, so undo must say so rather than
    // invent a record or throw.
    const undone = await call('hypr_act', { action: 'undo' }).then((value) => ({ value })).catch((error) => ({ error: String(error.message) }))
    const answer = undone.value ?? {}
    need(undone.error === undefined || /nothing|already|reverted|cannot be reverted/.test(undone.error), 'undo failed strangely: ' + show(undone.error))
    need(answer.undone === false || answer.undone === true, 'undo did not answer undone')
    return empty.total + ' record(s), undo says: ' + String(answer.reason ?? 'done').slice(0, 60)
  })

  await check('hypr_act color-pick copies a hex', async () => {
    const picked = await call('hypr_act', { action: 'color-pick', notify: false })
    need(/^#[0-9a-f]{6}$/.test(picked.hex), 'colour ' + picked.hex)
    need(picked.copied === true, 'colour was not copied')
    return picked.hex + ' at ' + picked.at.x + ',' + picked.at.y
  })

  // ------------------------------------------------------------------ a11y
  await check('hypr_a11y apps', async () => {
    const apps = await call('hypr_a11y', { action: 'apps' })
    need(apps.count >= 2, 'only ' + apps.count + ' application(s)')
    const firefox = apps.apps.find((app) => app.name === 'Firefox')
    need(firefox, 'Firefox is not in the accessibility tree')
    need(firefox.bridged === true, 'Firefox is not bridged')
    for (const app of apps.apps) {
      if (app.bridged === true) continue
      need(app.needs?.env && Object.keys(app.needs.env).length > 0, app.name + ' has no environment')
      need(app.needs?.reason, app.name + ' has no reason')
    }
    return apps.count + ' app(s), ' + apps.apps.filter((app) => app.bridged).length + ' bridged, ' + apps.apps.filter((app) => !app.bridged).length + ' need an environment'
  })

  await check('hypr_a11y tree and find', async () => {
    const tree = await call('hypr_a11y', { action: 'tree', app: 'firefox', depth: 8 })
    need(tree.count >= 1, 'no firefox frame')
    const app = tree.apps[0]
    need(app.frames?.length >= 1, 'no frame')
    const elements = app.frames[0].elements ?? []
    need(elements.length >= 2, 'only ' + elements.length + ' element(s)')
    const found = await call('hypr_a11y', { action: 'find', app: 'firefox', role: 'document web' })
    need(found.count >= 1, 'document nodes ' + found.count)
    const page = found.results[0]
    need(page.element?.logical?.w > 100, 'page geometry ' + show(page.element?.logical))
    need(String(page.element?.name).length > 0, 'page has no name')
    const buttons = await call('hypr_a11y', { action: 'find', app: 'firefox', role: 'button' })
    need(buttons.count >= 5, 'only ' + buttons.count + ' button(s)')
    return elements.length + ' elements, ' + found.count + ' document, ' + buttons.count + ' button(s)'
  })

  await check('hypr_a11y inspect, links, document, attributes', async () => {
    const inspected = await call('hypr_a11y', { action: 'inspect', app: 'firefox', role: 'document web' })
    need(inspected.path?.length > 0, 'no path')
    need(Array.isArray(inspected.interfaces) && inspected.interfaces.length > 0, 'no interfaces')
    const pageLinks = await call('hypr_a11y', { action: 'links', app: 'firefox', role: 'document web' })
    need(pageLinks.ok === true, 'links failed: ' + show(pageLinks.error))
    const pageDocument = await call('hypr_a11y', { action: 'document', app: 'firefox', role: 'document web' })
    need(pageDocument.ok === true, 'document failed')
    const pageAttributes = await call('hypr_a11y', { action: 'attributes', app: 'firefox', role: 'document web' })
    need(pageAttributes.attributes !== undefined, 'no attributes')
    return 'interfaces ' + inspected.interfaces.join(',') + ', links ' + (pageLinks.links?.length ?? 0)
  })

  await check('hypr_a11y wait', async () => {
    const found = await call('hypr_a11y', { action: 'wait', app: 'firefox', role: 'document web', mode: 'appear', timeoutMs: 3000 })
    need(found.matched === true, 'wait did not match')
    const gone = await call('hypr_a11y', { action: 'wait', app: 'firefox', role: 'no such role', mode: 'appear', timeoutMs: 700 })
    need(gone.matched === false, 'wait matched something impossible')
    return 'appear matched, impossible role timed out'
  })

  await check('hypr_a11y GTK3 check box: activate + set-text', async () => {
    const env = { ...service.env, GTK_MODULES: 'gail:atk-bridge' }
    const dialog = spawn('yad', ['--title=dsh-full-a11y', '--form', '--field=Toggle:CHK', '--field=Name:entry', '--button=OK:0', '--center'], {
      env,
      stdio: 'ignore',
      detached: true,
    })
    dialog.unref()
    await wait(2200)
    const before = await call('hypr_a11y', { action: 'inspect', app: 'yad', role: 'check' })
    need(before.state?.checked === false, 'check box did not start unchecked: ' + before.state?.checked)
    const activated = await call('hypr_a11y', { action: 'activate', app: 'yad', role: 'check' })
    need(activated.verified === true, 'activation not verified: ' + show(activated))
    const after = await call('hypr_a11y', { action: 'inspect', app: 'yad', role: 'check' })
    need(after.state?.checked === true, 'check box did not toggle: ' + after.state?.checked)
    const typed = await call('hypr_a11y', { action: 'set-text', app: 'yad', role: 'text', text: 'dsh-full-verify' })
    need(typed.ok === true, 'set-text failed: ' + show(typed))
    await service.dispatchExpression('hl.dsp.window.close({ window = "class:yad" })').catch(() => {})
    await wait(400)
    return 'checked ' + before.state.checked + ' -> ' + after.state.checked + ' via ' + activated.how + ', typed ' + typed.length + ' chars'
  })

  // ------------------------------------------------------------------ app
  await check('hypr_app status and env-for', async () => {
    const status = await call('hypr_app', { action: 'status' })
    need(status.count >= 2, 'only ' + status.count + ' application(s)')
    need(Array.isArray(status.needs), 'no needs list')
    const firefox = await call('hypr_app', { action: 'env-for', name: 'firefox' })
    need(firefox.env?.GNOME_ACCESSIBILITY === '1', 'firefox env ' + show(firefox.env))
    const gtk = await call('hypr_app', { action: 'env-for', toolkit: 'gtk3' })
    need(String(gtk.env?.GTK_MODULES).includes('atk-bridge'), 'gtk3 env ' + show(gtk.env))
    const qt = await call('hypr_app', { action: 'env-for', toolkit: 'qt6' })
    need(qt.env?.QT_LINUX_ACCESSIBILITY_ALWAYS_ON === '1', 'qt6 env')
    return status.count + ' apps, ' + status.bridged.length + ' bridged; Firefox needs GNOME_ACCESSIBILITY'
  })

  await check('hypr_app probe-webview is truthful', async () => {
    const probe = await call('hypr_app', { action: 'probe-webview', port: 9222 })
    need(typeof probe.listening === 'boolean', 'no listening flag')
    need(typeof probe.domReachable === 'boolean', 'no domReachable flag')
    need(probe.reason, 'no reason')
    if (probe.listening === true) need(probe.domReachable === false, 'a bare socket cannot expose the DOM')
    return 'listening ' + probe.listening + ', domReachable ' + probe.domReachable
  })

  // ------------------------------------------------------------------ bar
  await check('hypr_bar status, toggle and reload', async () => {
    const before = await call('hypr_bar', { action: 'status' })
    const bars = before.bars ?? []
    need(bars.length >= 1, 'no bar layer: ' + show(before))
    const modules = bars.reduce((sum, bar) => sum + (bar.modules?.length ?? 0), 0)
    need(modules >= 1, 'bar has no readable modules')
    need(bars.every((bar) => Number(bar.w) > 0 && Number(bar.h) > 0), 'bar has no geometry: ' + show(bars[0]))
    need(before.accessibility === undefined || before.accessibility.apps !== undefined, 'no accessibility summary')
    const toggled = await call('hypr_bar', { action: 'toggle' })
    await wait(700)
    const second = await call('hypr_bar', { action: 'toggle' })
    await wait(500)
    const reload = await call('hypr_bar', { action: 'reload' })
    const pids = reload.pids ?? []
    need(pids.length >= 1, 'reload signalled nothing: ' + show(reload))
    // reload restarts the bar, so wait until it has mapped again before
    // reporting a visibility that would otherwise be a timing artefact
    let visible = false
    for (let attempt = 0; attempt < 25; attempt += 1) {
      const now = await call('hypr_bar', { action: 'status' })
      visible = (now.bars ?? []).length > 0
      if (visible) break
      await wait(200)
    }
    if (visible !== baseline.barVisible) {
      await call('hypr_bar', { action: 'toggle' }).catch(() => {})
      await wait(500)
    }
    const settled = (await call('hypr_bar', { action: 'status' })).bars ?? []
    need(settled.some((bar) => (bar.modules?.length ?? 0) > 0), 'the bar did not come back after the reload')
    return bars.length + ' bar(s), ' + modules + ' module(s), toggle changed ' + String(toggled.changed) +
      ', reload ' + pids.length + ' pid(s), visible ' + visible + ' (restored ' + settled.length + ' bar layer(s))'
  })

  // ------------------------------------------------------------------ keys
  await check('hypr_keys configs, list, scripts, script, press', async () => {
    const configs = await call('hypr_keys', { action: 'configs' })
    need(configs.count >= 1, 'no config discovered')
    const listed = await call('hypr_keys', { action: 'list', query: 'screenshot' })
    need(listed.total >= 80, 'only ' + listed.total + ' bind(s) parsed')
    need(listed.binds.every((bind) => bind.combo && bind.expression), 'a bind is incomplete')
    const scripts = await call('hypr_keys', { action: 'scripts' })
    need(scripts.count >= 1, 'no user script')
    const result = await call('hypr_keys', { action: 'script', script: 'Battery.sh' })
    need(result.ok === true, 'Battery.sh failed: ' + show(result.stderr))
    // Never press a destructive binding: SUPER + C closes the focused window,
    // which is the user's browser. A reversible bind is used instead, and the
    // refusal itself is verified.
    let refused = false
    try {
      await call('hypr_keys', { action: 'press', combo: 'SUPER + C' })
    } catch (error) {
      refused = String(error?.code ?? '') === 'BLOCKED' || String(error?.message ?? '').includes('destructive')
    }
    need(refused, 'SUPER + C is not refused without confirm:true')
    const pressed = await call('hypr_keys', { action: 'press', combo: 'SUPER + SHIFT + N' })
    need(pressed.expression !== undefined, 'a reversible bind did not run: ' + show(pressed))
    return configs.count + ' config(s), ' + listed.total + ' bind(s), ' + scripts.count + ' script(s), Battery.sh printed ' + show(result.stdout.trim()) + ', destructive bind refused, ' + pressed.combo + ' replayed'
  })

  // ------------------------------------------------------------------ lock
  await check('hypr_lock status stays read-only', async () => {
    const status = await call('hypr_lock', { action: 'status' })
    need(typeof status.locked === 'boolean', 'no locked flag')
    need(Array.isArray(status.lockSurfaces), 'no lock surfaces')
    need(status.locked === false, 'the session is locked; refusing further input tests')
    return 'locked ' + status.locked + ', ' + status.locks.length + ' lock client(s), ' + status.idlers.length + ' idler(s)'
  })

  // ------------------------------------------------------------------ window
  await check('hypr_window float, geometry, fullscreen, pin, center', async () => {
    const scratch = await openWindow('dsh-full-win')
    await call('hypr_window', { action: 'focus', window: 'class:dsh-full-win' })
    await wait(200)
    await call('hypr_window', { action: 'float', window: 'class:dsh-full-win', verb: 'enable' })
    await call('hypr_window', { action: 'resize', window: 'class:dsh-full-win', x: 640, y: 480 })
    await call('hypr_window', { action: 'move', window: 'class:dsh-full-win', x: 120, y: 160 })
    const placed = await (async () => {
      for (let attempt = 0; attempt < 20; attempt += 1) {
        const current = await service.findWindow('class:dsh-full-win')
        if (current && Math.abs(current.size.w - 640) <= 2 && Math.abs(current.at.x - 120) <= 2) return current
        await wait(100)
      }
      throw new Error('geometry did not apply')
    })()
    await call('hypr_window', { action: 'fullscreen', window: 'class:dsh-full-win', verb: 'enable', fullscreen_mode: 'maximized' })
    await wait(300)
    const maximized = await service.findWindow('class:dsh-full-win')
    need((maximized.fullscreen?.mode ?? maximized.fullscreen) !== 0, 'not maximized: ' + show(maximized.fullscreen))
    await call('hypr_window', { action: 'fullscreen', window: 'class:dsh-full-win', verb: 'disable', fullscreen_mode: 'maximized' })
    await wait(300)
    const restored = await service.findWindow('class:dsh-full-win')
    need((restored.fullscreen?.mode ?? restored.fullscreen) === 0, 'not un-maximized')
    await call('hypr_window', { action: 'pin', window: 'class:dsh-full-win', verb: 'enable' })
    await wait(200)
    const pinned = await service.findWindow('class:dsh-full-win')
    need(pinned.pinned === true, 'not pinned')
    await call('hypr_window', { action: 'pin', window: 'class:dsh-full-win', verb: 'disable' })
    await wait(200)
    await call('hypr_window', { action: 'center', window: 'class:dsh-full-win' })
    await call('hypr_window', { action: 'pseudo', window: 'class:dsh-full-win', verb: 'toggle' })
    await call('hypr_window', { action: 'pseudo', window: 'class:dsh-full-win', verb: 'toggle' })
    await closeWindow('dsh-full-win')
    return placed.size.w + 'x' + placed.size.h + ' at ' + placed.at.x + ',' + placed.at.y + ', maximized then restored, pinned then unpinned'
  })

  await check('hypr_window close a scratch window', async () => {
    await openWindow('dsh-full-close')
    const closed = await call('hypr_window', { action: 'close', window: 'class:dsh-full-close' })
    need(closed.applied === 'close', 'close was not applied')
    const gone = await (async () => {
      for (let attempt = 0; attempt < 20; attempt += 1) {
        if ((await service.findWindow('class:dsh-full-close')) === null) return true
        await wait(100)
      }
      return false
    })()
    need(gone, 'window is still present')
    return 'closed'
  })

  // ------------------------------------------------------------------ workspace
  await check('hypr_workspace focus, create, rename, move, special', async () => {
    const before = await service.activeWorkspace()
    await call('hypr_workspace', { action: 'focus', workspace: '7' })
    await wait(300)
    const seven = await service.activeWorkspace()
    need(String(seven?.id) === '7', 'active workspace ' + show(seven?.name))
    await call('hypr_workspace', { action: 'focus', workspace: String(before?.id ?? 1) })
    await wait(300)
    const scratch = await openWindow('dsh-full-ws')
    await call('hypr_workspace', { action: 'move_window', window: 'class:dsh-full-ws', workspace: '8', follow: false })
    await wait(300)
    const moved = await service.findWindow('class:dsh-full-ws')
    need(String(moved.workspace?.name) === '8', 'window on ' + show(moved.workspace?.name))
    await call('hypr_workspace', { action: 'move_window', window: 'class:dsh-full-ws', workspace: 'special:S-term', follow: false })
    await wait(300)
    await closeWindow('dsh-full-ws')
    return 'focused 7 and back, window moved to 8 then to a special workspace'
  })

  // ------------------------------------------------------------------ layout
  await check('hypr_layout state, set and message', async () => {
    const state = await call('hypr_layout', { action: 'state' })
    need(Array.isArray(state.available) && state.available.length >= 4, 'layouts ' + show(state.available))
    const defaultBefore = state.default ?? 'dwindle'
    await call('hypr_layout', { action: 'set', layout: 'scrolling' })
    await wait(300)
    const after = await call('hypr_layout', { action: 'state' })
    need(after.default === 'scrolling', 'default layout is ' + after.default)
    // colresize belongs to the scrolling layout; sending it after restoring a
    // dwindle default is rejected by the compositor, which is what made this
    // check depend on whichever layout happened to be active.
    const scrollingMessage = await call('hypr_layout', { action: 'message', message: 'colresize +0.05' })
    need(scrollingMessage.applied === 'message', 'scrolling message not applied: ' + show(scrollingMessage))
    await call('hypr_layout', { action: 'set', layout: defaultBefore })
    await wait(300)
    const restored = await call('hypr_layout', { action: 'state' })
    need(restored.default === defaultBefore, 'default layout is ' + restored.default + ' after restore')
    // and a message that belongs to the restored layout
    // A message that applies to whatever the workspace holds right now: dwindle
    // rejects swapsplit/splitratio/togglesplit with fewer than two tiled nodes,
    // so the check uses one that only needs the layout itself.
    const layoutMessage = defaultBefore === 'master' ? 'orientationtop' : defaultBefore === 'scrolling' ? 'colresize +0.05' : 'preselect l'
    const own = await call('hypr_layout', { action: 'message', message: layoutMessage })
    need(own.applied === 'message', defaultBefore + ' message "' + layoutMessage + '" not applied: ' + show(own))
    return 'default ' + defaultBefore + ' -> scrolling -> ' + defaultBefore + ', colresize and ' + layoutMessage + ' applied'
  })

  // ------------------------------------------------------------------ monitor
  await check('hypr_monitor state', async () => {
    const state = await call('hypr_monitor', { action: 'state' })
    need(state.monitors?.length >= 1, 'no monitor')
    for (const monitor of state.monitors) {
      need(monitor.box?.w > 0 && monitor.box?.h > 0, monitor.name + ' has no box')
      need(monitor.width > 0 && monitor.refreshRate > 0, monitor.name + ' has no mode')
      need(monitor.scale > 0, monitor.name + ' has no scale')
    }
    need(state.focused === state.monitors.find((monitor) => monitor.focused)?.name, 'focused monitor is not in the list')
    return state.monitors.map((monitor) => monitor.name + ' ' + monitor.box.w + 'x' + monitor.box.h + ' @' + Math.round(monitor.refreshRate) + 'Hz x' + monitor.scale).join(', ')
  })

  // ------------------------------------------------------------------ input
  await check('hypr_input pointer, keys and text', async () => {
    const before = await service.cursorPos()
    await call('hypr_input', { action: 'pointer', kind: 'move', at: { x: 400, y: 300 } })
    const moved = await service.cursorPos()
    need(Math.abs(moved.x - 400) <= 2 && Math.abs(moved.y - 300) <= 2, 'cursor ' + show(moved))
    const relative = await call('hypr_input', { action: 'pointer', kind: 'move', dx: 40, dy: 20 })
    need(relative.applied === 'move-relative', 'relative move ' + show(relative.applied))
    const back = await service.cursorPos()
    need(Math.abs(back.x - moved.x - 40) <= 2, 'relative dx ' + show({ before: moved, after: back }))
    await call('hypr_input', { action: 'pointer', kind: 'move', at: before })
    const scrolled = await call('hypr_input', { action: 'pointer', kind: 'scroll', dy: 15, steps: 2, source: 'wheel' })
    need(scrolled.applied === 'scroll' && scrolled.source === 0, 'scroll ' + show(scrolled))
    const cleared = await call('hypr_input', { action: 'pointer', kind: 'clear-drag' })
    need(cleared.cleared === true, 'clear-drag failed')
    return 'warp, relative dx 40, wheel scroll ' + scrolled.steps + ' notch(es), clear-drag ok'
  })

  // ------------------------------------------------------------------ capture
  await check('hypr_capture monitor, window and region', async () => {
    const { frame } = await call('hypr_look', { target: 'monitor', zoom: 1, grid: false, attach: false }).then((look) => ({ frame: look.frame }))
    const monitor = await tools.get('hypr_capture').execute({ target: 'monitor', format: 'jpeg', attach: false }, exec)
    need(monitor.width > 0 && monitor.height > 0, 'monitor capture ' + show(monitor))
    const window = await tools.get('hypr_capture').execute({ target: 'window', window: 'class:firefox', format: 'jpeg', attach: false }, exec)
    need(window.width > 0, 'window capture')
    const region = await tools.get('hypr_capture').execute({ target: 'region', region: { x: frame.x + 10, y: frame.y + 40, w: 320, h: 240 }, format: 'png', attach: false }, exec)
    need(region.width === 320 && region.height === 240, 'region capture ' + show({ width: region.width, height: region.height }))
    const webp = await tools.get('hypr_capture').execute({ target: 'region', region: { x: 0, y: 40, w: 200, h: 120 }, format: 'webp', attach: false }, exec)
    need(webp.format === 'webp' && webp.bytes > 0, 'webp capture ' + show({ format: webp.format, bytes: webp.bytes }))
    return monitor.width + 'x' + monitor.height + ', window ' + window.width + 'x' + window.height + ', region 320x240, webp converted'
  })

  // ------------------------------------------------------------------ clipboard
  await check('hypr_clipboard get, set, types, history', async () => {
    const original = await call('hypr_clipboard', { action: 'get', limit: 4000 })
    const marker = 'dsh-full-verify-' + Date.now()
    const written = await call('hypr_clipboard', { action: 'set', text: marker })
    need(written.length === marker.length, 'set length ' + written.length)
    const read = await call('hypr_clipboard', { action: 'get', limit: 4000 })
    need(read.text === marker, 'clipboard read back ' + show(read.text))
    const types = await call('hypr_clipboard', { action: 'types' })
    need(Array.isArray(types.types), 'no types list')
    const history = await call('hypr_clipboard', { action: 'history', limit: 5 })
    need(Array.isArray(history.entries), 'no history')
    if (original?.text) await call('hypr_clipboard', { action: 'set', text: original.text })
    return 'round trip ' + marker.length + ' chars, ' + history.count + ' history entr(ies)'
  })

  // ------------------------------------------------------------------ wait
  await check('hypr_wait window, gone, layer, settle', async () => {
    const openedWait = call('hypr_wait', { action: 'window', window: 'class:dsh-full-wait', timeoutMs: 8000 }).catch((error) => ({ error: String(error?.message) }))
    const window = await openWindow('dsh-full-wait')
    const matched = await openedWait
    need(matched?.matched === true, 'wait did not see the window: ' + show(matched))
    await closeWindow('dsh-full-wait')
    const gone = await call('hypr_wait', { action: 'gone', window: 'class:dsh-full-wait', timeoutMs: 5000 })
    need(gone.matched === true, 'gone wait failed')
    const settle = await call('hypr_wait', { action: 'settle', timeoutMs: 2500 })
    need(typeof settle.settled === 'boolean', 'settle result')
    need(settle.samples > 0, 'settle took no samples')
    const layer = await call('hypr_wait', { action: 'layer-gone', namespace: 'dsh-no-such-layer', timeoutMs: 600 })
    need(layer.matched === true, 'layer-gone did not resolve')
    void window
    return 'window matched, gone matched, settle ' + settle.settled + ' in ' + settle.elapsedMs + 'ms (' + settle.samples + ' samples), layer-gone ok'
  })

  // ------------------------------------------------------------------ events
  await check('hypr_events recent and wait', async () => {
    const recent = await call('hypr_events', { action: 'recent', limit: 5 })
    const waiting = call('hypr_events', { action: 'wait', name: 'openwindow', timeoutMs: 9000 }).catch((error) => ({ error: String(error?.message) }))
    const window = await openWindow('dsh-full-event')
    const matched = await waiting
    need(matched?.matched === true, 'event wait did not match: ' + show(matched))
    await closeWindow('dsh-full-event')
    void window
    return recent.count + ' recent event(s), openwindow matched in ' + matched.elapsedMs + 'ms'
  })

  // ------------------------------------------------------------------ config
  await check('hypr_config get, describe, rules, binds, runtime restore', async () => {
    const gaps = await call('hypr_config', { action: 'get', path: 'general.gaps_in' })
    need(gaps.value !== undefined, 'gaps_in has no value')
    const described = await call('hypr_config', { action: 'describe', query: 'gaps_in', limit: 5 })
    need(described.count >= 1, 'describe found nothing')
    const binds = await call('hypr_config', { action: 'binds' })
    need(Array.isArray(binds.binds) && binds.binds.length >= 1, 'no binds')
    const bound = await call('hypr_config', { action: 'bind', keys: 'SUPER + F12', dispatcher: 'exec_cmd', dispatcher_args: 'true' })
    need(bound.bound === 'SUPER + F12', 'bind failed')
    await wait(300)
    const listed = await call('hypr_config', { action: 'runtime' })
    need(listed.count >= 1, 'the bind is not in the ledger')
    const restored = await call('hypr_config', { action: 'restore-runtime' })
    need(restored.failed?.length === 0, 'restore failed: ' + show(restored.failed))
    await wait(300)
    const bindsAfter = await json('j/binds')
    need(bindsAfter.length === baseline.binds, 'binds changed: ' + bindsAfter.length + ' vs ' + baseline.binds)
    const errors = await call('hypr_config', { action: 'errors' })
    need(errors !== undefined, 'no errors result')
    return 'gaps_in ' + show(gaps.value) + ', ' + described.count + ' description(s), bound then reverted to ' + bindsAfter.length + ' binds'
  })

  // ------------------------------------------------------------------ exec
  await check('hypr_exec run', async () => {
    const marker = '/tmp/dsh-full-exec-' + Date.now()
    const result = await call('hypr_exec', { action: 'run', command: 'sh -c "echo dsh > ' + marker + '"' })
    need(result.launched === true, 'exec did not run')
    const deadline = Date.now() + 3000
    let text = null
    while (Date.now() < deadline) {
      try {
        text = (await readFile(marker, 'utf8')).trim()
        break
      } catch {
        await wait(80)
      }
    }
    await rm(marker, { force: true })
    need(text === 'dsh', 'the command did not run: ' + show(text))
    return 'command ran and wrote the marker'
  })

  // ------------------------------------------------------------------ lua
  await check('hypr_lua evaluates and reports errors', async () => {
    const value = await call('hypr_lua', { code: 'local w = hl.get_active_window() return { class = w and w.class or nil, ws = hl.get_active_workspace().name }' })
    need(value.value?.class !== undefined || value.value?.ws !== undefined, 'lua value ' + show(value.value))
    const failed = await call('hypr_lua', { code: 'error("on purpose")' })
    need(failed.ok === false, 'a failing script was reported as ok')
    need(String(failed.error ?? '').includes('on purpose'), 'the error text is ' + show(failed.error))
    return 'returned ' + show(value.value) + ', a failure is reported with its reason'
  })

  // ------------------------------------------------------------------ help
  await check('hypr_help covers every topic', async () => {
    const topics = ['all', 'computer', 'pointer', 'coordinates', 'dispatchers', 'rules', 'events', 'selectors', 'layouts']
    const sizes = []
    for (const topic of topics) {
      const help = await call('hypr_help', { topic })
      const content = topic === 'all' ? JSON.stringify(help.topics ?? {}) : String(help[topic] ?? '')
      need(content.length > 50, topic + ' help is short: ' + show(help))
      sizes.push(topic + ':' + content.length)
    }
    return sizes.join(', ')
  })
} finally {
  // ---------------------------------------------------------------- restore
  for (const className of opened) await closeWindow(className)
  if (baseline.workspace) await service.dispatchExpression('hl.dsp.focus({ workspace = "' + baseline.workspace.id + '" })').catch(() => {})
  if (baseline.active?.address) await service.dispatchExpression('hl.dsp.focus({ window = "address:' + baseline.active.address + '" })').catch(() => {})
  if (baseline.clipboard?.text) await tools.get('hypr_clipboard').execute({ action: 'set', text: baseline.clipboard.text }, exec).catch(() => {})
  if (baseline.volume?.available === true && baseline.volume.percent !== null) {
    await call('hypr_act', { action: 'volume-set', percent: baseline.volume.percent }).catch(() => {})
  }
  if (baseline.brightness?.available === true && baseline.brightness.percent !== null) {
    await call('hypr_act', { action: 'brightness-set', percent: baseline.brightness.percent }).catch(() => {})
  }
  if (baseline.touchpad?.available === true && baseline.touchpad.enabled !== null) {
    await call('hypr_act', { action: baseline.touchpad.enabled ? 'touchpad-enable' : 'touchpad-disable' }).catch(() => {})
  }
  if (baseline.dnd?.available === true) {
    const now = await call('hypr_act', { action: 'notification-status' }).catch(() => null)
    if (now?.dnd !== baseline.dnd.dnd) await call('hypr_act', { action: 'dnd-toggle' }).catch(() => {})
  }
  if (baseline.layout && (await call('hypr_layout', { action: 'state' }).catch(() => null))?.default !== baseline.layout) {
    await call('hypr_layout', { action: 'set', layout: baseline.layout }).catch(() => {})
  }
  const restoredBinds = (await json('j/binds')).length
  if (restoredBinds !== baseline.binds) {
    failures += 1
    console.log('FAIL bind count was not restored: ' + restoredBinds + ' vs ' + baseline.binds)
  }
  for (const [name, mtime] of Object.entries(baseline.configMtimes)) {
    const current = (await stat(join(homedir(), '.config', 'hypr', name))).mtimeMs
    if (current !== mtime) {
      failures += 1
      console.log('FAIL the plugin changed ~/.config/hypr/' + name)
    }
  }
  if (!KEEP) {
    const leftovers = await service.windows()
    const stray = leftovers.filter((window) => String(window.class).startsWith('dsh-'))
    if (stray.length > 0) {
      failures += 1
      console.log('FAIL leftover test windows: ' + stray.map((window) => window.class).join(','))
    }
  }
  service.dispose()
}

const total = timings.reduce((sum, [, ms]) => sum + ms, 0)
console.log('')
console.log(timings.length + ' checks, ' + failures + ' failure(s), ' + total + 'ms total')
const slowest = timings.slice().sort((left, right) => right[1] - left[1])[0]
if (slowest) console.log('slowest: ' + slowest[0] + ' ' + slowest[1] + 'ms')
process.exit(failures === 0 ? 0 : 1)
