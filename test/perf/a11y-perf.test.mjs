import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'

/**
 * Stop every OBS this machine runs.
 *
 * OBS holds a single-instance lock: a second process exits at once, so a
 * test that spawns one reads the leftover window instead of a fresh one.
 */
function killObs() {
  try {
    execFileSync('pkill', ['-f', '^(/usr/bin/)?obs( |$)'], { stdio: 'ignore' })
  } catch {
    /* nothing was running */
  }
  // The single-instance lock is only released when the process is gone:
  // spawning while the old one still exits made this test pass or fail with
  // the same code, which is what a flaky test is. OBS shows its crash dialog
  // while it shuts down, so a bounded wait for SIGTERM is followed by a
  // SIGKILL rather than a failure: a leftover from an earlier run must never
  // be the reason a timer measurement cannot start.
  for (const [signal, attempts] of [['SIGTERM', 60], ['SIGKILL', 100]]) {
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      try {
        execFileSync('pgrep', ['-x', 'obs'], { stdio: 'ignore' })
      } catch {
        return
      }
      if (attempt === 0) {
        try {
          execFileSync('pkill', [signal === 'SIGKILL' ? '-9' : '-TERM', '-x', 'obs'], { stdio: 'ignore' })
        } catch {
          /* it exited between the two calls */
        }
      }
      try {
        execFileSync('sleep', ['0.1'], { stdio: 'ignore' })
      } catch {
        /* sleep is always there */
      }
    }
  }
  throw new Error('obs did not stop even after SIGKILL, so this test cannot start a fresh one')
}
import { existsSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { apply } from '../../lib/index.js'
import { closeBridges } from '../../lib/a11y/client.js'

// The resident python bridge is a child process: close every bridge once the
// file is done, so the test process can exit instead of waiting on a live pipe.
// Run this file with --test-force-exit, which ends a run whose bridges closed.
after(() => closeBridges())

/**
 * Performance of a real tree read.
 *
 * A tree of a few hundred nodes is one D-Bus round trip per node, and an agent
 * reads it repeatedly: the first read must stay under the bar, a repeat read
 * inside the cache window must not walk again, and a read past the window must
 * walk (so a change is not hidden). Every case runs against one launched OBS,
 * because a separately launched application per assertion is how a test file
 * takes longer than its own timeout.
 */
// 306 nodes × a D-Bus round trip per property measured 1.8 s here; the bar
// leaves room for a busy compositor.
const FULL_MS = 2600
// A cached read must not walk, and it is compared against the cold read below:
// an absolute budget would measure the tool call's own overhead, not the cache.
const CACHED_RATIO = 5
// The tree cache lives in the plugin (lib/a11y.js), and 200 ms was less
// than the plugin's own setup: the cache never answered. A caller's round
// trip is seconds, so the TTL is seconds, and this test waits it out.
const TTL_MS = 3000

/**
 * Clear OBS's crash sentinel before launching it.
 *
 * A leftover sentinel makes OBS open a Crash Detected dialog instead of its main
 * window, and the read then reports a handful of nodes with no controls. This is
 * what the previous killed instance left behind, not something the plugin does.
 */
function clearObsSentinels() {
  const directory = join(homedir(), '.config', 'obs-studio', '.sentinel')
  if (!existsSync(directory)) return
  for (const entry of readdirSync(directory)) {
    try {
      rmSync(join(directory, entry), { force: true })
    } catch {
      /* a sentinel that cannot be removed is left for the next run */
    }
  }
}

function tools() {
  const registered = new Map()
  apply(
    {
      logger: { info: () => {}, warn: () => {} },
      tools: { register: (definition) => registered.set(definition.name, definition) },
      inject: () => ({ dispose: () => {} }),
      effect: () => ({ dispose: () => {} }),
      attachments: undefined,
      llm: undefined,
    },
    { instance: '', viewer: { enabled: false } },
  )
  return registered
}

test('a tree read is fast, cached, and expires', async () => {
  const registered = tools()
  const tool = registered.get('hypr_a11y')
  const exec = { signal: new AbortController().signal }
  clearObsSentinels()
  // A running OBS wins the single-instance lock, so the new process exits
  // at once and the tree below is the leftover window, which is why the
  // count collapsed to 21. Stopping the leftovers makes this test
  // self-contained instead of depending on what the desktop happens to run.
  killObs()
  const child = spawn('obs', [], { stdio: 'ignore', detached: true, env: { ...process.env, QT_LINUX_ACCESSIBILITY_ALWAYS_ON: '1' } })
  // A detached child would keep the test process alive after the assertions:
  // unref drops it from the event loop, and the kill below stops the program.
  child.unref()
  try {
    // The application appears on the bus when it appears: poll instead of
    // waiting a guessed number of seconds.
    let appeared = false
    for (let attempt = 0; attempt < 80; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 300))
      const apps = await tool.execute({ action: 'apps' }, exec).catch(() => ({ apps: [] }))
      if ((apps.apps ?? []).some((app) => String(app.name).toLowerCase().includes('obs'))) {
        appeared = true
        break
      }
    }
    assert.ok(appeared, 'obs never appeared on the accessibility bus')
    await new Promise((resolve) => setTimeout(resolve, 600))

    const count = (value) => (value.apps ?? []).reduce((total, app) => total + (app.elements?.length ?? 0), 0)

    const cold = Date.now()
    const first = await tool.execute({ action: 'tree', app: 'obs', depth: 10 }, exec)
    const coldMs = Date.now() - cold
    const firstNodes = count(first)
    assert.ok(firstNodes >= 300, 'obs read ' + firstNodes + ' nodes')
    assert.equal(first.cached, undefined)
    assert.ok(coldMs <= FULL_MS, 'the first read took ' + coldMs + 'ms, over ' + FULL_MS)

    const warm = Date.now()
    const second = await tool.execute({ action: 'tree', app: 'obs', depth: 10 }, exec)
    const warmMs = Date.now() - warm
    assert.equal(second.cached, true)
    assert.equal(count(second), firstNodes)
    // The cache is what must show: a cached read cannot cost anywhere near a
    // walk of the same tree, and the ratio is what proves the cache ran.
    assert.ok(
      warmMs * CACHED_RATIO <= coldMs,
      'the cached read took ' + warmMs + 'ms against a cold ' + coldMs + 'ms, not ' + CACHED_RATIO + 'x faster',
    )

    // A different budget must not answer from the cache.
    const shallow = await tool.execute({ action: 'tree', app: 'obs', depth: 2 }, exec)
    assert.equal(shallow.cached, undefined, 'a different depth answered from the cache')
    assert.ok(count(shallow) <= firstNodes, 'a shallower read reported more nodes')

    // Past the TTL the walk runs again, so a change is visible.
    await new Promise((resolve) => setTimeout(resolve, TTL_MS + 60))
    const expired = await tool.execute({ action: 'tree', app: 'obs', depth: 10 }, exec)
    assert.equal(expired.cached, undefined, 'a read past the TTL was still cached')
    assert.equal(count(expired), firstNodes)
  } finally {
    try {
      process.kill(-child.pid, 'SIGTERM')
    } catch {
      child.kill('SIGTERM')
    }
    await new Promise((resolve) => setTimeout(resolve, 800))
    // The resident python bridge is a child process: closing it is what lets
    // the test process exit instead of waiting on a live pipe.
    closeBridges()
  }
})

test('a reader without geometry still reports every element', async () => {
  const registered = tools()
  const tool = registered.get('hypr_a11y')
  const exec = { signal: new AbortController().signal }
  clearObsSentinels()
  // A running OBS wins the single-instance lock, so the new process exits
  // at once and the tree below is the leftover window, which is why the
  // count collapsed to 21. Stopping the leftovers makes this test
  // self-contained instead of depending on what the desktop happens to run.
  killObs()
  const child = spawn('obs', [], { stdio: 'ignore', detached: true, env: { ...process.env, QT_LINUX_ACCESSIBILITY_ALWAYS_ON: '1' } })
  // A detached child would keep the test process alive after the assertions:
  // unref drops it from the event loop, and the kill below stops the program.
  child.unref()
  try {
    let appeared = false
    for (let attempt = 0; attempt < 80; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 300))
      const apps = await tool.execute({ action: 'apps' }, exec).catch(() => ({ apps: [] }))
      if ((apps.apps ?? []).some((app) => String(app.name).toLowerCase().includes('obs'))) {
        appeared = true
        break
      }
    }
    assert.ok(appeared, 'obs never appeared on the accessibility bus')
    await new Promise((resolve) => setTimeout(resolve, 600))

    // A cheap walk carries no rect: the elements must still be there, with the
    // role and name and without geometry, instead of an empty list.
    const value = await tool.execute({ action: 'tree', app: 'obs', depth: 10, withRect: false }, exec).catch((error) => ({ error: String(error.message) }))
    assert.equal(value.error, undefined, String(value.error))
    const elements = (value.apps ?? []).flatMap((app) => app.elements ?? [])
    assert.ok(elements.length >= 300, 'a reader without geometry read ' + elements.length + ' elements')
    assert.ok(elements.some((element) => element.role === 'panel'), 'no panel role without geometry')
    assert.ok(elements.every((element) => element.logical === null), 'geometry was reported without a rect read')
  } finally {
    try {
      process.kill(-child.pid, 'SIGTERM')
    } catch {
      child.kill('SIGTERM')
    }
    await new Promise((resolve) => setTimeout(resolve, 800))
    closeBridges()
  }
})
