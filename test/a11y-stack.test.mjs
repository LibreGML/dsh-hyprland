import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { STACK, stackOf } from '../lib/core/app-stack.js'

/**
 * The four real stacks, driven end to end.
 *
 * Each case launches the real application, reads its stack from what it loaded
 * and then reads its tree through the bridge. A stack that cannot be launched is
 * a failure, not a skip: a skipped case is how "the tree is empty" stays
 * unnoticed.
 */
/**
 * Clear OBS's crash sentinel.
 *
 * OBS writes one sentinel file per run and treats a leftover one as "the program
 * did not shut down", so the next start opens a Crash Detected dialog instead of
 * the main window: a test that killed the previous instance saw 14 nodes and no
 * controls. Removing the sentinels is what lets the dialog stay away.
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

const CASES = [
  { name: 'obs', command: 'obs', env: { QT_LINUX_ACCESSIBILITY_ALWAYS_ON: '1' }, stack: STACK.QT_WIDGETS, minNodes: 300, role: 'panel' },
  { name: 'wpsoffice', command: '/usr/bin/wps', env: { QT_LINUX_ACCESSIBILITY_ALWAYS_ON: '1' }, stack: STACK.QT_WIDGETS, minNodes: 30 },
  { name: 'clash-verge', command: 'clash-verge', env: {}, stack: STACK.TAURI, minNodes: 0, blocked: true },
  { name: 'thunar', command: 'thunar', env: { GTK_MODULES: 'gail:atk-bridge', GNOME_ACCESSIBILITY: '1' }, stack: STACK.GTK3, minNodes: 5 },
]

const SERVICE = String.raw`import sys, json
sys.path.insert(0, '/home/tzgml/Mycode/dsh-hyprland/lib/a11y')
import bridge
print(json.dumps(bridge.op_apps({})))
`

function python() {
  const result = spawnSync('python3', ['-c', SERVICE], { encoding: 'utf8', timeout: 60000 })
  return result.stdout ? JSON.parse(result.stdout) : { apps: [] }
}

function tree(app) {
  const code = String.raw`import sys, json
sys.path.insert(0, '/home/tzgml/Mycode/dsh-hyprland/lib/a11y')
import bridge
print(json.dumps(bridge.op_tree({'app': '` + app + String.raw`', 'depth': 10, 'maxNodes': 600})))
`
  const result = spawnSync('python3', ['-c', code], { encoding: 'utf8', timeout: 60000 })
  return result.stdout ? JSON.parse(result.stdout) : { nodes: 0, entries: [] }
}

for (const scenario of CASES) {
  test(scenario.name + ' is read through its own stack', async () => {
    if (scenario.stack === STACK.QT_WIDGETS && scenario.name === 'obs') clearObsSentinels()
    const child = spawn(scenario.command, [], {
      stdio: 'ignore',
      detached: true,
      env: { ...process.env, ...scenario.env },
    })
    try {
      // A window takes a few seconds to expose its tree.
      let app = null
      for (let attempt = 0; attempt < 60; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 300))
        app = python().apps.find((entry) => String(entry.name).toLowerCase().includes(scenario.name.split('-')[0]))
        if (app) break
      }
      assert.ok(app, scenario.name + ' never appeared on the accessibility bus')

      const derived = stackOf(app)
      assert.equal(derived.stack, scenario.stack, scenario.name + ' stack: ' + derived.stack + ' (' + derived.reason + ')')

      const menu = tree(scenario.name)
      if (scenario.blocked) {
        // A Tauri page has no tree, and pretending it has an empty one is the
        // exact failure this case exists to catch.
        assert.equal(menu.nodes, 0)
        assert.ok(Array.isArray(menu.blocked) && menu.blocked.length > 0, 'the page was not reported as blocked')
        assert.match(menu.note, /hypr_capture/)
        return
      }
      assert.ok(menu.nodes >= scenario.minNodes, scenario.name + ' read ' + menu.nodes + ' nodes, wanted >= ' + scenario.minNodes)
      if (scenario.role) {
        assert.ok(menu.entries.some((entry) => entry.role === scenario.role), scenario.name + ' has no ' + scenario.role)
      }
    } finally {
      try {
        process.kill(-child.pid, 'SIGTERM')
      } catch {
        child.kill('SIGTERM')
      }
      await new Promise((resolve) => setTimeout(resolve, 800))
    }
  })
}
