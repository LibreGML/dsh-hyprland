/**
 * Accessibility session: the switch, the toolkit table and safe relaunching.
 *
 * org.a11y.Status IsEnabled is a read-write D-Bus property (at-spi2-core
 * bus/at-spi-bus-launcher.c), so accessibility can be turned on at runtime
 * without touching any configuration file. A toolkit only bridges when it is
 * given the right environment **at process start**, which is why this module
 * reports the exact env an application needs and can relaunch it with that env.
 * @module dsh-hyprland/a11y/session
 */
import { spawn } from 'node:child_process'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Code, fail } from '../core/errors.js'
import { record } from '../hypr/ledger.js'
import { bridgeFor } from './client.js'

/** Environment each toolkit needs at start-up, with the reason. */
export const TOOLKIT_ENV = {
  gtk3: {
    env: { GTK_MODULES: 'gail:atk-bridge', NO_AT_BRIDGE: '0' },
    reason: 'GTK3 loads gail:atk-bridge through GTK_MODULES; without it the ATK tree is never published.',
  },
  gtk4: {
    env: { GTK_MODULES: 'gail:atk-bridge', NO_AT_BRIDGE: '0' },
    reason: 'GTK4 implements AT-SPI itself and honours the same GTK_MODULES and NO_AT_BRIDGE switches.',
  },
  qt5: {
    env: { QT_LINUX_ACCESSIBILITY_ALWAYS_ON: '1' },
    reason: 'Qt5 activates the QSpiAccessibleBridge only with QT_LINUX_ACCESSIBILITY_ALWAYS_ON=1.',
  },
  qt6: {
    env: { QT_LINUX_ACCESSIBILITY_ALWAYS_ON: '1' },
    reason: 'Qt6 activates the QSpiAccessibleBridge only with QT_LINUX_ACCESSIBILITY_ALWAYS_ON=1.',
  },
  firefox: {
    env: { GNOME_ACCESSIBILITY: '1', MOZ_ENABLE_WAYLAND: '1' },
    reason:
      'Firefox reads GNOME_ACCESSIBILITY (accessible/atk/Platform.cpp ShouldA11yBeEnabled) at start-up; a running instance cannot be switched on, it must be relaunched.',
  },
  webkitgtk: {
    env: { GTK_MODULES: 'gail:atk-bridge', NO_AT_BRIDGE: '0' },
    reason:
      'WebKitGTK publishes its GTK chrome through gail:atk-bridge; the web content itself is not published over AT-SPI in this build (no WebKitWebDriver, and the inspector needs a client handshake).',
  },
  gecko: {
    env: { GNOME_ACCESSIBILITY: '1', MOZ_ENABLE_WAYLAND: '1' },
    reason: 'Gecko toolkits (Firefox, Thunderbird) read GNOME_ACCESSIBILITY at start-up.',
  },
}

/** Map a reported toolkit name and version onto a key of TOOLKIT_ENV. */
export function toolkitKey(toolkit, name = '', version = '') {
  const value = String(toolkit ?? '').toLowerCase()
  const numbers = String(version ?? '') + ' ' + String(name ?? '')
  if (value.includes('gecko')) return 'gecko'
  if (value.includes('webkit')) return 'webkitgtk'
  if (value.includes('gtk')) return /(^|\D)4\./.test(numbers) ? 'gtk4' : 'gtk3'
  if (value.includes('qt')) return /(^|\D)5\./.test(numbers) || value.includes('qt5') ? 'qt5' : 'qt6'
  return null
}

/** Run one D-Bus or helper command without a shell. */
function run(command, args, { env = process.env, timeoutMs = 5000 } = {}) {
  return new Promise((resolve) => {
    let child
    try {
      child = spawn(command, args, { env, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (error) {
      resolve({ ok: false, out: '', err: String(error?.message ?? error) })
      return
    }
    const out = []
    const err = []
    let settled = false
    const finish = (result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      finish({ ok: false, out: Buffer.concat(out).toString('utf8'), err: 'timeout' })
    }, timeoutMs)
    child.stdout.on('data', (chunk) => out.push(chunk))
    child.stderr.on('data', (chunk) => err.push(chunk))
    child.on('error', (error) => finish({ ok: false, out: '', err: String(error?.message ?? error) }))
    child.on('close', (code) =>
      finish({ ok: code === 0, code, out: Buffer.concat(out).toString('utf8'), err: Buffer.concat(err).toString('utf8') }),
    )
  })
}

/** Read the accessibility bus address (org.a11y.Bus.GetAddress). */
export async function busAddress(env = process.env) {
  const result = await run('gdbus', ['call', '--session', '--dest', 'org.a11y.Bus', '--object-path', '/org/a11y/bus', '--method', 'org.a11y.Bus.GetAddress'], { env })
  if (!result.ok) return null
  const match = result.out.match(/\(\'(.*)\'?,\s*\)?/)
  return match ? match[1] : null
}

/**
 * Read the live accessibility switch.
 *
 * The resident bridge already owns a D-Bus connection, so it answers this
 * itself; busctl remains the fallback for a caller without a bridge (a script,
 * or the very first call before the bridge started). Spawning busctl twice per
 * hypr_a11y call was the bulk of the latency.
 * @param {Record<string,string>} [env]
 * @param {{ request: Function } | null} [bridge]
 */
export async function isEnabled(env = process.env, bridge = null) {
  if (bridge) {
    try {
      const state = await bridge.request('status', {}, { timeoutMs: 3000 })
      if (state && typeof state.enabled === 'boolean') return { enabled: state.enabled, available: true, source: 'bridge' }
      if (state && state.available === false) return { enabled: false, available: false, source: 'bridge', error: 'no session bus' }
    } catch {
      /* the bridge is unavailable: fall through to busctl */
    }
  }
  const result = await run('busctl', ['--user', 'get-property', 'org.a11y.Bus', '/org/a11y/bus', 'org.a11y.Status', 'IsEnabled'], { env })
  if (!result.ok) return { enabled: false, available: false, error: result.err.trim().slice(0, 160) }
  return { enabled: result.out.trim().endsWith('true'), available: true, raw: result.out.trim() }
}

/** Turn accessibility on (or off) and remember the previous value. */
export async function setEnabled(service, enabled, bridge = null) {
  const before = await isEnabled(service.env, bridge)
  if (bridge) {
    try {
      const changed = await bridge.request('set-status', { enabled: enabled === true }, { timeoutMs: 3000 })
      const after = await isEnabled(service.env, bridge)
      if (before.available && before.enabled !== after.enabled) {
        record({
          kind: 'a11y',
          detail: 'IsEnabled ' + before.enabled + ' -> ' + after.enabled,
          state: { type: 'a11y', enabled: before.enabled === true },
          undo: () => bridge.request('set-status', { enabled: before.enabled === true }, { timeoutMs: 3000 }),
        })
      }
      return { before: before.enabled, enabled: after.enabled, changed: before.enabled !== after.enabled, source: 'bridge', via: changed }
    } catch {
      /* fall through to busctl */
    }
  }
  const result = await run(
    'busctl',
    ['--user', 'set-property', 'org.a11y.Bus', '/org/a11y/bus', 'org.a11y.Status', 'IsEnabled', 'b', enabled ? 'true' : 'false'],
    { env: service.env },
  )
  if (!result.ok) {
    fail(Code.A11Y_UNAVAILABLE, 'Could not set org.a11y.Status IsEnabled: ' + (result.err.trim() || 'busctl failed'))
  }
  if (before.available && before.enabled !== enabled) {
    record({
      kind: 'a11y',
      detail: 'IsEnabled ' + before.enabled + ' -> ' + enabled,
      state: { type: 'a11y', enabled: before.enabled === true },
      undo: () =>
        run('busctl', ['--user', 'set-property', 'org.a11y.Bus', '/org/a11y/bus', 'org.a11y.Status', 'IsEnabled', 'b', before.enabled ? 'true' : 'false'], {
          env: service.env,
        }),
    })
  }
  const after = await isEnabled(service.env)
  return { before: before.enabled, enabled: after.enabled, changed: before.enabled !== after.enabled }
}

/** The applications the bridge can see, enriched with toolkit and needs. */
export async function applications(service, { autoEnable } = {}) {
  const bridge = bridgeFor(service)
  let state = await isEnabled(service.env, bridge)
  const allowAuto = autoEnable ?? service.config.a11y.autoEnable === true
  if (state.available && state.enabled !== true && allowAuto) {
    await setEnabled(service, true, bridge)
    state = await isEnabled(service.env, bridge)
  }
  const result = await bridge.request('apps', {}, { timeoutMs: service.config.a11y.timeoutMs })
  const apps = (result.apps ?? []).map((app) => {
    const key = toolkitKey(app.toolkit, app.name, app.toolkitVersion)
    const support = key ? TOOLKIT_ENV[key] : null
    const bridged = (app.children ?? 0) > 0
    return {
      ...app,
      bridged,
      needs: bridged ? null : support ? { env: support.env, reason: support.reason } : null,
      webContent: key === 'webkitgtk' || String(app.toolkit ?? '').toLowerCase().includes('webkit') ? false : undefined,
    }
  })
  return {
    enabled: state.enabled,
    available: state.available,
    bus: await busAddress(service.env),
    count: apps.length,
    apps,
  }
}

/** The environment one application needs to bridge, with the reason. */
export function needsFor(toolkit, name = '') {
  const key = toolkitKey(toolkit, name)
  if (!key) return null
  return { toolkit: key, ...TOOLKIT_ENV[key] }
}

/** Find a process by exact name or by a command-line substring. */
export async function findProcesses(name) {
  const wanted = String(name ?? '')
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
    let cmdline = ''
    try {
      comm = (await readFile(join('/proc', entry, 'comm'), 'utf8')).trim()
    } catch {
      continue
    }
    if (wanted !== '' && !comm.toLowerCase().includes(wanted.toLowerCase())) {
      try {
        cmdline = (await readFile(join('/proc', entry, 'cmdline'), 'utf8')).replace(/\0/g, ' ')
      } catch {
        continue
      }
      if (!cmdline.toLowerCase().includes(wanted.toLowerCase())) continue
    }
    found.push({ pid, comm, cmdline })
  }
  return found
}

/**
 * Kill one application and start it again with the accessibility environment.
 * Returns the old and the new pid; the restart itself is recorded for the user.
 */
export async function relaunch(service, { name, env, args, waitForExit = false } = {}) {
  if (service.config.a11y.allowRelaunch !== true) {
    fail(Code.BLOCKED, 'Refusing to relaunch an application: set a11y.allowRelaunch to permit it.')
  }
  const wanted = String(name ?? '').trim()
  if (wanted === '') fail(Code.INVALID_ARGUMENT, 'relaunch needs the process name, e.g. "firefox".')
  const processes = await findProcesses(wanted)
  if (processes.length === 0) fail(Code.INVALID_ARGUMENT, 'No process matched "' + wanted + '".')
  const target = processes[0]
  const command = args && args.length > 0 ? args : target.cmdline.split(' ').filter(Boolean)
  const binary = command[0]
  const rest = command.slice(1)
  if (!binary) fail(Code.INVALID_ARGUMENT, 'Could not read the command line of pid ' + target.pid + '.')
  const pids = processes.map((entry) => entry.pid)
  for (const pid of pids) await run('kill', ['-TERM', String(pid)], { env: service.env, timeoutMs: 3000 })
  // A browser that is still alive becomes the single instance the new command
  // hands its URL to, and the new flags are never applied, so the wait has to
  // cover every process and end with a hard kill.
  const deadline = Date.now() + (waitForExit ? 12000 : 5000)
  while (Date.now() < deadline) {
    const alive = await findProcesses(wanted)
    if (alive.length === 0) break
    if (Date.now() > deadline - 3000) {
      for (const entry of alive) await run('kill', ['-KILL', String(entry.pid)], { env: service.env, timeoutMs: 2000 })
    }
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  const spawned = spawn(binary, rest, {
    env: { ...service.env, ...(env ?? {}) },
    stdio: 'ignore',
    detached: true,
  })
  spawned.unref()
  return {
    name: wanted,
    oldPid: target.pid,
    pid: spawned.pid ?? null,
    command: [binary, ...rest].join(' ').slice(0, 300),
    env: env ?? {},
  }
}
