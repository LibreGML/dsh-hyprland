/**
 * Starting a Firefox that DevTools can reach, without touching the one in use.
 *
 * The backend must be asked for at launch: measured against Firefox 161, a
 * running instance cannot be made to listen afterwards, so a capture needs its
 * own instance and its own profile.
 *
 * Two preferences are not optional:
 * - `devtools.debugger.remote-enabled` makes the server start at all;
 * - `devtools.debugger.prompt-connection` set to false is what lets the
 *   connection be accepted: left at its default, Firefox waits for a person to
 *   approve every connection, so the port listens and answers nothing. Measured:
 *   the same script timed out on every request until this was written.
 * @module dsh-hyprland/devtools/launch
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Code, fail } from '../core/errors.js'

/** The preferences a reachable instance needs, in the order they are written. */
export const PREFS = [
  ['devtools.debugger.remote-enabled', true],
  ['devtools.chrome.enabled', true],
  // Without this the connection waits for an approval prompt that no one sees.
  ['devtools.debugger.prompt-connection', false],
  ['devtools.debugger.force-local', true],
  ['browser.shell.checkDefaultBrowser', false],
  ['browser.startup.homepage', 'about:blank'],
  ['datareporting.policy.dataSubmissionEnabled', false],
  ['toolkit.telemetry.enabled', false],
  ['browser.tabs.warnOnClose', false],
  ['browser.warnOnQuit', false],
]

/** Where a capture profile lives when the caller names no directory. */
export function defaultProfileDir(cacheDir) {
  return join(cacheDir, 'devtools-profile')
}

/**
 * Write the preferences of a capture profile.
 *
 * A profile that is reused keeps the preferences it has: writing them every time
 * would reset a profile a caller prepared, so an existing `prefs.js` is left
 * alone unless the caller asks for a reset.
 */
export function writePrefs(dir, options = {}) {
  mkdirSync(dir, { recursive: true })
  const file = join(dir, 'prefs.js')
  if (existsSync(file) && options.reset !== true) return { dir, file, written: false }
  const lines = PREFS.map(([name, value]) => 'user_pref(' + JSON.stringify(name) + ', ' + JSON.stringify(value) + ');')
  writeFileSync(file, lines.join('\n') + '\n')
  return { dir, file, written: true }
}

/**
 * Start one instance with the backend listening.
 *
 * The command is injectable, so the launch is tested without starting a browser.
 * @param {{ port?: number, profileDir?: string, binary?: string, spawn?: Function, homepage?: string, headless?: boolean }} [options]
 */
export async function launchDevtools(options = {}) {
  const port = Math.max(1024, Math.min(65535, Number(options.port) || 6000))
  const dir = String(options.profileDir ?? '')
  if (dir === '') fail(Code.INVALID_ARGUMENT, 'A launch needs a profile directory; set devtools.profile or let the plugin use its cache directory.')
  const binary = String(options.binary ?? 'firefox')
  const prefs = writePrefs(dir, { reset: options.reset === true })
  if (typeof options.homepage === 'string' && options.homepage !== '') {
    // The homepage is written beside the preferences so the first page is the one
    // a capture wants, instead of the default welcome page.
    const user = join(dir, 'user.js')
    writeFileSync(user, 'user_pref("browser.startup.homepage", ' + JSON.stringify(options.homepage) + ');\n')
  }
  const argv = ['--profile', dir, '--new-instance', '--start-debugger-server', String(port), '--no-remote']
  const start = typeof options.spawn === 'function' ? options.spawn : spawn
  let child
  try {
    child = start(binary, argv, { stdio: 'ignore', detached: false })
  } catch (error) {
    fail(Code.DEVTOOLS_UNAVAILABLE, 'Could not start ' + binary + ': ' + String(error?.message ?? error) + '.')
  }
  if (child === null || child === undefined || typeof child.pid !== 'number') {
    fail(Code.DEVTOOLS_UNAVAILABLE, 'Could not start ' + binary + ': it reported no process.')
  }
  return { port, profileDir: dir, pid: child.pid, argv, prefs, child }
}

/**
 * Stop a launched instance, and only that one.
 *
 * The process group is signalled first, because a browser starts children of its
 * own and killing only the parent left content processes running (measured: four
 * orphan processes after one SIGKILL to the parent). A caller that did not
 * launch an instance never reaches here, so the instance in use is not touched.
 */
export async function stopDevtools(handle, options = {}) {
  if (handle === null || handle === undefined) return { stopped: false, reason: 'nothing was launched' }
  const child = handle.child
  if (child === null || child === undefined || typeof child.pid !== 'number') return { stopped: false, reason: 'the launch handle has no process' }
  if (child.exitCode !== null && child.exitCode !== undefined) return { stopped: false, reason: 'the process already exited' }
  const signal = options.signal === 'SIGTERM' ? 'SIGTERM' : 'SIGKILL'
  try {
    process.kill(-child.pid, signal)
  } catch {
    try {
      child.kill(signal)
    } catch {
      /* already gone */
    }
  }
  const deadline = Date.now() + Math.max(500, Number(options.timeoutMs) || 5000)
  while (Date.now() < deadline) {
    if (child.exitCode !== null && child.exitCode !== undefined) break
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  return { stopped: true, port: handle.port, profileDir: handle.profileDir }
}

/**
 * Remove a capture profile.
 *
 * Only a directory this module created is removed: a caller that pointed the
 * plugin at a real profile would otherwise lose its data.
 */
export function removeProfile(dir, options = {}) {
  if (typeof dir !== 'string' || dir === '') fail(Code.INVALID_ARGUMENT, 'A profile removal needs a directory.')
  if (existsSync(join(dir, 'prefs.js')) === false && existsSync(dir) === false) return { removed: false, reason: 'the profile is not there' }
  if (options.confirm !== true) fail(Code.BLOCKED, 'Refusing to remove ' + dir + ': pass confirm:true, because a profile holds the browsing state of the instance that used it.')
  rmSync(dir, { recursive: true, force: true })
  return { removed: true, dir }
}
