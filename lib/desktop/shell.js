/**
 * The desktop shell around the windows: bars and the session lock.
 *
 * Waybar has no query protocol on Hyprland (its IPC client speaks sway's
 * protocol only), so the bar is read through AT-SPI, which exposes every module
 * label with a rectangle, and controlled through its documented signals:
 * SIGUSR1 toggles the bar by default, SIGUSR2 reloads it.
 * @module dsh-hyprland/desktop/shell
 */
import { readdir, readFile } from 'node:fs/promises'
import { Code, fail } from '../core/errors.js'
import { a11y } from '../a11y.js'

/** Signals Waybar documents for its bars. */
export const BAR_SIGNAL_TOGGLE = 'SIGUSR1'
export const BAR_SIGNAL_RELOAD = 'SIGUSR2'

/** Layer surfaces whose namespace is a bar. */
export function barLayers(layers) {
  const found = []
  for (const [monitor, info] of Object.entries(layers ?? {})) {
    for (const [level, items] of Object.entries(info?.levels ?? {})) {
      for (const item of items ?? []) {
        const namespace = String(item.namespace ?? '')
        if (/waybar|polybar|nwg-panel|swaybar/i.test(namespace)) {
          found.push({ namespace, monitor, level, x: item.x, y: item.y, w: item.w, h: item.h, pid: item.pid })
        }
      }
    }
  }
  return found
}

/** Every process whose executable name matches one of the given names. */
async function findProcesses(names) {
  const wanted = new Set(names.map((name) => String(name).toLowerCase()))
  const found = []
  let entries
  try {
    entries = await readdir('/proc')
  } catch {
    return found
  }
  for (const entry of entries) {
    if (!/^[0-9]+$/.test(entry)) continue
    const pid = Number(entry)
    let comm = ''
    try {
      comm = (await readFile('/proc/' + pid + '/comm', 'utf8')).trim()
    } catch {
      continue
    }
    if (wanted.has(comm.toLowerCase())) found.push({ pid, name: comm })
  }
  return found
}

/** Read the bars and their module labels through AT-SPI. */
export async function readBars(service, options = {}) {
  const layers = await service.layers({ signal: options.signal }).catch(() => ({}))
  const bars = barLayers(layers)
  // A bar is an AT-SPI application. The whole tree is read once and shared by
  // every bar layer: a per-namespace read plus a fallback cost more than the
  // single walk it replaced (measured 675 ms against 520 ms).
  const tree = await a11y(service, { action: 'tree', depth: 8, maxNodes: 600, signal: options.signal }).catch((error) => ({
    error: String(error?.message ?? error),
    apps: [],
  }))
  const result = []
  for (const bar of bars) {
    const app = (tree.apps ?? []).find(
      (entry) =>
        String(entry.app).toLowerCase() === String(bar.namespace).toLowerCase() ||
        String(entry.layer?.namespace ?? '').toLowerCase() === String(bar.namespace).toLowerCase(),
    )
    const modules = []
    for (const frame of app?.frames ?? []) {
      for (const element of frame.elements ?? []) {
        if (element.role === 'frame' || element.role === 'filler') continue
        const label = String(element.name ?? '').trim()
        const text = String(element.text ?? '').trim()
        if (label === '' && text === '') continue
        modules.push({
          role: element.role,
          label: label || text,
          ...(element.description ? { description: element.description } : {}),
          rect: element.logical,
          center: element.center,
          actions: element.actions ?? [],
        })
      }
    }
    result.push({ ...bar, modules, accessible: app !== undefined })
  }
  return { bars: result, accessibility: tree.error ? { error: tree.error } : { apps: (tree.apps ?? []).length } }
}

/** Send one signal to every bar process and report what happened. */
export async function signalBars(signalName = BAR_SIGNAL_TOGGLE, options = {}) {
  const pids = new Set()
  for (const process of await findProcesses(['waybar', 'polybar', 'nwg-panel'])) pids.add(process.pid)
  if (pids.size === 0) fail(Code.INVALID_ARGUMENT, 'No bar process is running (looked for waybar, polybar, nwg-panel).')
  const signalled = []
  for (const pid of pids) {
    try {
      process.kill(pid, signalName)
      signalled.push(pid)
    } catch {
      /* a bar that exited mid-call is skipped */
    }
  }
  if (signalled.length === 0) fail(Code.INTERNAL, 'Could not signal any bar process.')
  return { signal: signalName, pids: signalled }
}

/** Whether at least one bar layer is currently mapped. */
export async function barsVisible(service, options = {}) {
  const layers = await service.layers({ signal: options.signal }).catch(() => ({}))
  return barLayers(layers).length > 0
}

/**
 * Hide every bar, run one action, then restore the previous visibility.
 * Waybar's default SIGUSR1 action is a toggle, so the state is verified by
 * re-reading the layer list instead of assuming the signal worked.
 */
export async function withBarsHidden(service, body, options = {}) {
  const before = await barsVisible(service, options)
  if (!before) return body({ hidden: false, restored: true })
  await signalBars(BAR_SIGNAL_TOGGLE, options)
  await new Promise((resolve) => setTimeout(resolve, 260))
  const hidden = !(await barsVisible(service, options))
  let restored = true
  try {
    return await body({ hidden, restored })
  } finally {
    if (hidden) {
      await signalBars(BAR_SIGNAL_TOGGLE, options).catch(() => {})
      await new Promise((resolve) => setTimeout(resolve, 220))
      restored = await barsVisible(service, options)
    }
  }
}

/** Explain a bar that ignored the toggle signal. */
export const BAR_TOGGLE_HINT =
  'The bar did not change visibility. Waybar toggles on SIGUSR1 only when the bar config does not override it: set "on-sigusr1": "toggle" (default) in the bar block, or hide it yourself. Window captures already exclude the bar.'

/** Session-lock status and the processes that hold it. */
export async function lockStatus(service, options = {}) {
  const locked = await service.locked(options)
  const layers = await service.layers({ signal: options.signal }).catch(() => ({}))
  const lockSurfaces = []
  for (const [monitor, info] of Object.entries(layers ?? {})) {
    for (const [level, items] of Object.entries(info?.levels ?? {})) {
      for (const item of items ?? []) lockSurfaces.push({ monitor, level, namespace: String(item.namespace ?? '') })
    }
  }
  const processes = await findProcesses(['hyprlock', 'swaylock', 'gtklock', 'hypridle'])
  return {
    locked,
    locks: processes.filter((entry) => entry.name !== 'hypridle'),
    idlers: processes.filter((entry) => entry.name === 'hypridle'),
    lockSurfaces,
  }
}

/**
 * Clear a crashed lockscreen. Hyprland refuses this while a lock client holds
 * the seat, which is the boundary that keeps it from unlocking a live session.
 */
export async function clearCrashedLock(service, options = {}) {
  const reply = await service.lua('hl.clear_crashed_lockscreen() return { ok = true }', { signal: options.signal })
  if (!reply.ok) fail(Code.BLOCKED, reply.error ?? 'Hyprland refused to clear the lockscreen.')
  return { cleared: true }
}

/** Launch the lock client to lock the session (optionally with a grace period). */
export async function lockSession(service, { grace, command } = {}, options = {}) {
  const args = ['hyprlock']
  if (Number.isFinite(grace)) args.push('--grace', String(Math.max(0, Math.round(grace))))
  const run = command ?? args.join(' ')
  const result = await service.dispatchExpression('hl.dsp.exec_raw(' + JSON.stringify(run) + ')', {
    signal: options.signal,
  })
  if (result.ok !== true) fail(Code.HYPRLAND_ACTION_FAILED, result.error ?? 'Could not launch the lock client.')
  return { launched: true, command: run }
}
