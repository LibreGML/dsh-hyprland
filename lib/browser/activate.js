/**
 * Turning the Remote Agent on, and giving the user their tabs back.
 *
 * A running Firefox cannot start the agent; it must be restarted with
 * --remote-debugging-port. Firefox also allows a single BiDi session at a time
 * and keeps a closed client's slot until the session times out, so "the port
 * answers" is not the same as "a session can be created": this module keeps
 * probing *and* attaching until a session really exists, and only then reports
 * success. The restart is explicit (confirm: true), it records the visible tab
 * first, and it reopens that tab. Nothing is written to prefs.js.
 * @module dsh-hyprland/browser/activate
 */
import { readdir, readFile } from 'node:fs/promises'
import { Code, fail } from '../core/errors.js'
import { findProfile, profileTabs } from './sessionstore.js'
import { probe } from './transport.js'

/** Every running Firefox pid. */
async function firefoxPids() {
  const entries = await readdir('/proc').catch(() => [])
  const pids = []
  for (const entry of entries) {
    if (!/^[0-9]+$/.test(entry)) continue
    const name = await readFile('/proc/' + entry + '/comm', 'utf8').catch(() => '')
    if (name.trim() === 'firefox') pids.push(Number(entry))
  }
  return pids
}

/** The argv of one pid, split on the null separators /proc uses. */
async function commandOf(pid) {
  const raw = await readFile('/proc/' + pid + '/cmdline', 'utf8').catch(() => '')
  return raw.split('\0').filter(Boolean)
}

/**
 * Report whether the browser can be driven, and what stands in the way.
 * @param {{ port?: number, profile?: string, home?: string }} [options]
 */
export async function status(options = {}) {
  const port = Number(options.port) || 9222
  const agent = await probe(port)
  const pids = await firefoxPids()
  const flags = pids[0] ? await commandOf(pids[0]) : []
  const home = options.home ?? process.env.HOME ?? ''
  const found = options.profile ? { path: options.profile, tabs: (await profileTabs(options.profile)).tabs } : await findProfile(home)
  return {
    port,
    agent: agent.listening ? { listening: true, endpoint: agent.endpoint } : { listening: false, hint: agent.hint, error: agent.error },
    firefox: {
      running: pids.length > 0,
      pids,
      debugging: flags.some((flag) => flag.startsWith('--remote-debugging-port')),
      flags: flags.filter((flag) => flag.startsWith('--remote')),
    },
    profile: found.path,
    tabs: found.tabs.slice(0, 40),
    tabCount: found.tabs.length,
    ready: agent.listening === true,
    needs: agent.listening
      ? null
      : 'restart Firefox with --remote-debugging-port=' + port + ' (hypr_browser action:"enable" with confirm:true)',
  }
}

/**
 * Ensure a *usable* session: attach if possible, restart if not.
 *
 * @param {any} service the Hyprland service (it owns the relaunch helper)
 * @param {{ port?: number, profile?: string, home?: string, confirm?: boolean, force?: boolean, url?: string,
 *           timeoutMs?: number, attach?: () => Promise<boolean>, signal?: AbortSignal }} [options]
 */
export async function enable(service, options = {}) {
  if (options.confirm !== true) {
    fail(
      Code.BLOCKED,
      'Enabling the Remote Agent restarts Firefox when it has to. Nothing was changed. Re-run with confirm: true; the page that is visible will be reopened.',
    )
  }
  if (service.config.browser?.allowRestart !== true) {
    fail(Code.BLOCKED, 'Refusing to restart Firefox: set browser.allowRestart to permit it.')
  }
  const port = Number(options.port) || 9222
  const home = options.home ?? process.env.HOME ?? ''
  const found = options.profile ? { path: options.profile, tabs: (await profileTabs(options.profile)).tabs } : await findProfile(home)
  const visible = options.url ? { url: String(options.url) } : found.tabs[0] ?? null

  // 1. A working session already? Then there is nothing to restart.
  if (options.force !== true) {
    const agent = await probe(port)
    if (agent.listening && typeof options.attach === 'function') {
      const ok = await options.attach().catch(() => false)
      if (ok) {
        return { attached: true, port, restarted: false, agent, profile: found.path, restored: null }
      }
    }
  }

  // 2. Restart Firefox. Every instance has to go, or the new one just hands
  //    the URL to the old process and the flag is never applied.
  const pids = await firefoxPids()
  const previousFlags = pids[0] ? (await commandOf(pids[0])).filter((flag) => flag.startsWith('--remote')) : []
  const { relaunch } = await import('../a11y/session.js')
  await relaunch(service, {
    name: 'firefox',
    args: [
      '/usr/lib/firefox/firefox',
      ...(visible?.url ? [visible.url] : []),
      '--remote-debugging-port=' + port,
      '--remote-allow-hosts=127.0.0.1,localhost',
    ],
    waitForExit: true,
  })
  const deadline = Date.now() + Math.max(4000, Math.min(40000, Number(options.timeoutMs) || 25000))
  let agent = null
  let attached = false
  while (Date.now() < deadline) {
    const result = await probe(port)
    if (result.listening) {
      agent = result
      if (typeof options.attach === 'function') {
        attached = await options.attach().catch(() => false)
      } else {
        attached = true
      }
      if (attached) break
    }
    await new Promise((resolve) => setTimeout(resolve, 400))
  }
  if (!agent) {
    return {
      attached: false,
      port,
      restarted: true,
      previousFlags,
      visible,
      error: 'Firefox restarted but the Remote Agent did not answer on 127.0.0.1:' + port + ' within the deadline.',
      needs: 'check that this Firefox build ships the Remote Agent (about:support lists it)',
    }
  }
  if (!attached) {
    return {
      attached: false,
      port,
      restarted: true,
      agent,
      visible,
      error: 'The agent answers but no session could be created, so another client holds it.',
      needs: 'close the other WebDriver client, or retry with force:true',
    }
  }
  return { attached: true, port, restarted: true, agent, restored: visible?.url ? { url: visible.url } : null, profile: found.path }
}
