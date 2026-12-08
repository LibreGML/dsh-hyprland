/**
 * Putting a session back: relaunch the applications that are gone, then place the
 * windows that are there.
 *
 * A snapshot already carries where each window was; what it cannot do is bring an
 * application back, because a closed process is not a window to move. This module
 * adds that half: it records what each window's process WAS RUNNING (`/proc/pid/cmdline`
 * and its working directory, which is where a relative argument resolves), and on
 * a restore it starts only the applications that are missing.
 *
 * Measured on this machine: `hyprctl clients` names a `pid` and a `class` and
 * nothing that can be launched, and `/proc/<pid>/cmdline` is the only place the
 * command lives. A cmdline whose first word is gone from PATH is a command that
 * would fail, and it is reported instead of spawned.
 * @module dsh-hyprland/desktop/session-restore
 */
import { existsSync, readFileSync, readlinkSync } from 'node:fs'
import { Code, fail } from '../core/errors.js'

/**
 * One launchable application.
 * @typedef {{ pid: number|null, cmdline: string[], cwd: string|null, executable: string|null, available: boolean, class: string|null, title: string|null, workspace: string|null, address: string|null }} AppRecord
 */

/**
 * Split a `/proc/<pid>/cmdline` buffer into its arguments.
 *
 * The file is NUL separated and ends with a NUL, so the empty tail is dropped.
 * A process that rewrote its own argv can leave a zero-length argument in the
 * middle, and that one is kept: dropping empty arguments in the middle would
 * join two arguments into one.
 * @param {Buffer|Uint8Array|string} buffer
 */
export function parseCmdline(buffer) {
  // A value that is neither text nor bytes is a caller mistake: Buffer.from(0)
  // threw ERR_INVALID_ARG_TYPE out of a parser that answers a list.
  if (buffer !== undefined && buffer !== null && typeof buffer !== 'string' && Buffer.isBuffer(buffer) === false && (buffer instanceof Uint8Array) === false) {
    fail(Code.INVALID_ARGUMENT, 'parseCmdline needs text or bytes; got ' + typeof buffer + '.')
  }
  const text = typeof buffer === 'string' ? buffer : Buffer.from(buffer ?? []).toString('utf8')
  if (text === '') return []
  const parts = text.split('\u0000')
  // A trailing NUL leaves one empty element; a NUL in the middle leaves one that
  // is a real (empty) argument.
  while (parts.length > 0 && parts[parts.length - 1] === '') parts.pop()
  return parts
}

/**
 * Whether an application should be launched again.
 *
 * Three answers, and the middle one is the point: an application that is already
 * running is SKIPPED, because two copies of a browser is not what the snapshot
 * recorded.
 * @param {AppRecord} record
 * @param {{ running: boolean, reason?: string }} state
 * @returns {{ launch: boolean, reason: string }}
 */
export function shouldRelaunch(record, state) {
  if (state?.running === true) return { launch: false, reason: 'it is already running' }
  if (record === null || record === undefined) return { launch: false, reason: 'the record is missing' }
  if (Array.isArray(record.cmdline) === false || record.cmdline.length === 0) {
    return { launch: false, reason: 'the command line was unreadable when the session was captured' }
  }
  if (record.available !== true) {
    return { launch: false, reason: 'the executable "' + String(record.executable ?? '') + '" is not on PATH any more' }
  }
  return { launch: true, reason: 'it was running and is gone' }
}

/** One `/proc/<pid>/cmdline` read, as an argument list. */
function readCmdline(pid) {
  try {
    return parseCmdline(readFileSync('/proc/' + pid + '/cmdline'))
  } catch {
    return []
  }
}

/** One `/proc/<pid>/cwd` read, as a path. */
function readCwd(pid) {
  try {
    return readlinkSync('/proc/' + pid + '/cwd')
  } catch {
    return null
  }
}

/** Whether a program is on PATH, which is what decides `available`. */
function onPath(name, env = process.env) {
  const text = String(name ?? '')
  if (text === '') return false
  // An absolute or relative path is checked as a path; a bare name is searched.
  if (text.includes('/')) return existsSync(text)
  const path = String(env?.PATH ?? '/usr/local/bin:/usr/bin:/bin')
  for (const directory of path.split(':')) {
    if (directory === '') continue
    if (existsSync(directory + '/' + text)) return true
  }
  return false
}

/**
 * The launchable applications behind the windows of a snapshot.
 *
 * A window whose process is gone by the time it is read is kept with an empty
 * cmdline and `available:false`: the window WAS there, and dropping it would make
 * a restore silently forget it.
 * @param {any[]} windows the windows Hyprland reports
 * @param {Record<string, string|undefined>} [env]
 * @returns {{ count: number, apps: AppRecord[] }}
 */
export function captureApps(windows, env = process.env) {
  const apps = []
  const seen = new Set()
  for (const window of Array.isArray(windows) ? windows : []) {
    if (window === null || window === undefined) continue
    const pid = Number(window.pid)
    if (!Number.isFinite(pid) || pid <= 0) continue
    // One record per process: a browser with four windows is one launch, and four
    // records would start it four times.
    if (seen.has(pid)) continue
    seen.add(pid)
    const cmdline = readCmdline(pid)
    const executable = cmdline.length > 0 ? cmdline[0] : null
    apps.push({
      pid,
      cmdline,
      cwd: readCwd(pid),
      executable,
      available: executable === null ? false : onPath(executable, env),
      class: window.class === undefined ? null : window.class,
      title: window.title === undefined ? null : window.title,
      workspace: window.workspace === undefined ? null : String(window.workspace),
      address: window.address === undefined ? null : String(window.address),
    })
  }
  return { count: apps.length, apps }
}

/**
 * The application class a window of one process belongs to, which is how a
 * restore knows whether that process is still here.
 * @param {AppRecord} record
 * @param {any[]} windows the windows running now
 */
export function isRunning(record, windows) {
  const list = Array.isArray(windows) ? windows : []
  const pid = Number(record?.pid)
  if (Number.isFinite(pid) && pid > 0 && list.some((window) => Number(window?.pid) === pid)) {
    return { running: true, reason: 'its process is still here' }
  }
  // The pid changes across a restart, so the executable's basename is the next
  // identity: a second Firefox is the same application as the first.
  const name = baseName(record?.executable)
  if (name !== null && list.some((window) => baseName(classOfCommand(window)) === name)) {
    return { running: true, reason: 'an application with the same executable is running' }
  }
  return { running: false, reason: 'no window of this application is open' }
}

/** The command a window's class suggests, for a process that was not read. */
function classOfCommand(window) {
  const value = String(window?.class ?? '')
  return value === '' ? null : value.toLowerCase()
}

/** The last segment of a path. */
function baseName(path) {
  const text = String(path ?? '')
  if (text === '') return null
  const index = text.lastIndexOf('/')
  return index === -1 ? text : text.slice(index + 1)
}

/**
 * Start the applications a snapshot had and this session does not.
 *
 * Only the missing ones are started, each detached, and one failure does not stop
 * the rest: an application that cannot be found is reported beside the ones that
 * came back.
 * @param {AppRecord[]} records
 * @param {{ windows?: any[], env?: Record<string,string|undefined>, dryRun?: boolean, waitMs?: number }} [options]
 */
export async function restoreApps(records, options = {}) {
  const windows = Array.isArray(options.windows) ? options.windows : []
  const env = options.env ?? process.env
  const dryRun = options.dryRun === true
  const launched = []
  const skipped = []
  const failed = []
  const { spawn } = await import('node:child_process')
  for (const record of Array.isArray(records) ? records : []) {
    const running = isRunning(record, windows)
    const verdict = shouldRelaunch(record, running)
    if (verdict.launch !== true) {
      skipped.push({ executable: record?.executable ?? null, pid: record?.pid ?? null, reason: verdict.reason })
      continue
    }
    if (dryRun === true) {
      launched.push({ executable: record.executable, cmdline: record.cmdline, cwd: record.cwd, dryRun: true })
      continue
    }
    try {
      const [command, ...rest] = record.cmdline
      const child = spawn(command, rest, {
        cwd: record.cwd !== null && existsSync(record.cwd) ? record.cwd : undefined,
        detached: true,
        stdio: 'ignore',
        env,
      })
      // A window in the snapshot had a pid that is gone; the new process answers a
      // NEW pid, and the snapshot entry is not rewritten here because the caller
      // may want to restore the same snapshot twice.
      child.unref()
      launched.push({ executable: record.executable, cmdline: record.cmdline, cwd: record.cwd, pid: child.pid ?? null })
    } catch (error) {
      failed.push({ executable: record.executable ?? null, reason: String(error?.message ?? error).slice(0, 200) })
    }
  }
  return { launched, skipped, failed, dryRun }
}

/**
 * Wait until the windows a restore started are actually there.
 *
 * A launch returns a pid before the application has a window, so a restore that
 * reported success on the spawn alone would report windows that are not mapped.
 * @param {() => Promise<any[]>} readWindows
 * @param {{ expected?: number, timeoutMs?: number, intervalMs?: number }} [options]
 */
export async function waitForWindows(readWindows, options = {}) {
  const expected = Number(options.expected)
  const timeoutMs = Math.max(100, Number(options.timeoutMs) || 3000)
  const intervalMs = Math.max(50, Number(options.intervalMs) || 150)
  const deadline = Date.now() + timeoutMs
  let count = 0
  while (Date.now() < deadline) {
    try {
      const windows = await readWindows()
      count = Array.isArray(windows) ? windows.length : 0
      if (!Number.isFinite(expected) || count >= expected) return { reached: true, count }
    } catch {
      /* the compositor can refuse a read while a window maps */
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
  return { reached: false, count }
}

/** Fail with a stable code for a caller that restores into an empty snapshot. */
export function requireApps(snapshot) {
  const apps = Array.isArray(snapshot?.apps) ? snapshot.apps : []
  if (apps.length === 0) {
    fail(Code.INVALID_ARGUMENT, 'this snapshot carries no applications: capture it with apps:true.')
  }
  return apps
}
