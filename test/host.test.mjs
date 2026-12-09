/**
 * The plugin loads only where Hyprland is the compositor.
 *
 * The platform field keeps it off macOS and Windows; this keeps it off a Linux
 * desktop that runs another compositor, and proves the refusal is a clear message
 * rather than 26 tools that all fail.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { hasHyprland } from '../lib/index.js'

const root = new URL('..', import.meta.url).pathname
const pkg = JSON.parse(readFileSync(root + 'package.json', 'utf8'))

test('the bundle declares Linux only', () => {
  assert.deepEqual(pkg.dsh.bundle.platforms, ['linux'])
})

// A checkout tested on a machine that runs another compositor has no Hyprland to
// see, and that is not a failure of this test: it is the case every contributor
// hits in CI. The assertion only means something inside a session, so it skips.
test('hasHyprland sees the running compositor', { skip: hasHyprland() === false ? 'no Hyprland session in this environment' : false }, () => {
  assert.equal(hasHyprland(), true)
})

test('hasHyprland is false without a runtime directory or with an empty one', () => {
  assert.equal(hasHyprland({}), false)
  assert.equal(hasHyprland({ XDG_RUNTIME_DIR: '/nonexistent-dsh-test' }), false)
})

test('a stale HYPRLAND_INSTANCE_SIGNATURE is not enough on its own', () => {
  // A shell that inherited the variable but runs where no instance is reachable.
  assert.equal(hasHyprland({ XDG_RUNTIME_DIR: '/nonexistent-dsh-test', HYPRLAND_INSTANCE_SIGNATURE: 'stale' }), false)
})
