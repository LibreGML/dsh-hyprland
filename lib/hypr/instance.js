/**
 * Hyprland instance and Wayland display discovery.
 *
 * Hyprland identifies one running compositor by the HYPRLAND_INSTANCE_SIGNATURE
 * directory under $XDG_RUNTIME_DIR/hypr. The directory holds hyprland.lock (the
 * compositor pid), .socket.sock (hyprctl-style requests) and .socket2.sock
 * (events). The Wayland display socket needed for input injection and grim is
 * a sibling "wayland-N" socket whose name is normally in the environment.
 * @module dsh-hyprland/hypr/instance
 */
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { resolveRuntimeRoot } from '../core/config.js'
import { Code, fail } from '../core/errors.js'

/** @typedef {{
 *   signature: string,
 *   dir: string,
 *   socketPath: string,
 *   eventSocketPath: string,
 *   lockPath: string,
 *   pid: number | null,
 *   mtimeMs: number,
 * }} HyprInstance */

/**
 * List every Hyprland instance directory under the runtime root, newest first.
 * @param {{ runtimeDir?: string }} config
 * @returns {Promise<HyprInstance[]>}
 */
export async function listInstances(config, env = process.env) {
  const root = resolveRuntimeRoot(config, env)
  let entries
  try {
    entries = await readdir(root, { withFileTypes: true })
  } catch {
    return []
  }
  const hyprRoot = join(root, 'hypr')
  let dirs
  try {
    dirs = await readdir(hyprRoot, { withFileTypes: true })
  } catch {
    return []
  }
  const instances = []
  for (const entry of dirs) {
    if (!entry.isDirectory()) continue
    const dir = join(hyprRoot, entry.name)
    const lockPath = join(dir, 'hyprland.lock')
    let info
    try {
      info = await stat(lockPath)
    } catch {
      continue
    }
    let pid = null
    try {
      const raw = (await readFile(lockPath, 'utf8')).trim()
      if (raw !== '' && /^[0-9]+$/.test(raw)) pid = Number(raw)
    } catch {
      /* the pid is diagnostics only */
    }
    instances.push({
      signature: entry.name,
      dir,
      socketPath: join(dir, '.socket.sock'),
      eventSocketPath: join(dir, '.socket2.sock'),
      lockPath,
      pid,
      mtimeMs: info.mtimeMs,
    })
  }
  instances.sort((a, b) => b.mtimeMs - a.mtimeMs)
  return instances
}

/**
 * Pick the Hyprland instance this plugin should drive.
 *
 * Order: explicit config, environment, then the newest live socket. A stale
 * directory whose sockets are gone is skipped so a crashed previous session
 * never wins over the live one.
 * @param {{ runtimeDir?: string, instance?: string }} config
 * @returns {Promise<HyprInstance>}
 */
export async function discoverInstance(config, env = process.env) {
  const explicit = config?.instance || env.HYPRLAND_INSTANCE_SIGNATURE || ''
  if (explicit) {
    const root = resolveRuntimeRoot(config, env)
    const dir = join(root, 'hypr', explicit)
    const instance = {
      signature: explicit,
      dir,
      socketPath: join(dir, '.socket.sock'),
      eventSocketPath: join(dir, '.socket2.sock'),
      lockPath: join(dir, 'hyprland.lock'),
      pid: null,
      mtimeMs: 0,
    }
    if (await socketExists(instance.socketPath)) return instance
    // An explicit signature that is gone usually means the compositor restarted:
    // fall through to discovery rather than leaving every tool broken.
  }
  const all = await listInstances(config, env)
  for (const instance of all) {
    if (await socketExists(instance.socketPath)) return instance
  }
  fail(
    Code.HYPRLAND_NOT_FOUND,
    'Hyprland is not running or its IPC socket is unreachable. ' +
      'Start Hyprland, or set the "instance" option to the HYPRLAND_INSTANCE_SIGNATURE value printed by "echo $HYPRLAND_INSTANCE_SIGNATURE".',
  )
}

/**
 * Resolve the Wayland display socket path used by input injection and grim.
 * @param {{ runtimeDir?: string, waylandDisplay?: string }} config
 * @returns {Promise<string>}
 */
export async function resolveWaylandSocket(config, env = process.env) {
  const root = resolveRuntimeRoot(config, env)
  const explicit = config?.waylandDisplay || env.WAYLAND_DISPLAY || ''
  if (explicit) {
    const path = explicit.startsWith('/') ? explicit : join(root, explicit)
    if (await socketExists(path)) return path
  }
  let names = []
  try {
    names = await readdir(root)
  } catch {
    names = []
  }
  const candidates = names
    .filter((name) => /^wayland-[0-9]+$/.test(name))
    .sort((a, b) => Number(a.slice(8)) - Number(b.slice(8)))
  for (const name of candidates) {
    const path = join(root, name)
    if (await socketExists(path)) return path
  }
  fail(
    Code.INPUT_UNAVAILABLE,
    'Cannot find the Wayland display socket. Set the "waylandDisplay" option (for example "wayland-1") or start the harness inside a Hyprland session.',
  )
}

/** Whether a path exists and is a socket. */
export async function socketExists(path) {
  try {
    const info = await stat(path)
    return info.isSocket()
  } catch {
    return false
  }
}
