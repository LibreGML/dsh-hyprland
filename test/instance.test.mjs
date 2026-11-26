import test from 'node:test'
import assert from 'node:assert/strict'
import { discoverInstance, listInstances, resolveWaylandSocket } from '../lib/hypr/instance.js'
import { makeRuntime, serveRequests } from './support.mjs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

test('discovery prefers an explicit instance, then the environment, then the newest socket', async () => {
  const runtime = await makeRuntime('DISCOVERY_A')
  const server = await serveRequests(runtime.socketPath, () => 'ok')
  try {
    const explicit = await discoverInstance({ runtimeDir: runtime.root, instance: 'DISCOVERY_A' })
    assert.equal(explicit.signature, 'DISCOVERY_A')
    const fromEnv = await discoverInstance({ runtimeDir: runtime.root }, { HYPRLAND_INSTANCE_SIGNATURE: 'DISCOVERY_A', XDG_RUNTIME_DIR: runtime.root })
    assert.equal(fromEnv.signature, 'DISCOVERY_A')
    const auto = await discoverInstance({ runtimeDir: runtime.root }, { XDG_RUNTIME_DIR: runtime.root })
    assert.equal(auto.signature, 'DISCOVERY_A')
    const listed = await listInstances({ runtimeDir: runtime.root }, { XDG_RUNTIME_DIR: runtime.root })
    assert.equal(listed.length, 1)
    assert.equal(listed[0].pid, 4242)
  } finally {
    await server.close()
    await runtime.cleanup()
  }
})

test('a stale instance directory without a socket is skipped', async () => {
  const runtime = await makeRuntime('DISCOVERY_STALE')
  const staleDir = join(runtime.root, 'hypr', 'STALE_SIG')
  await mkdir(staleDir, { recursive: true })
  await writeFile(join(staleDir, 'hyprland.lock'), '999\n')
  const server = await serveRequests(runtime.socketPath, () => 'ok')
  try {
    const found = await discoverInstance({ runtimeDir: runtime.root }, { XDG_RUNTIME_DIR: runtime.root })
    assert.equal(found.signature, 'DISCOVERY_STALE')
  } finally {
    await server.close()
    await runtime.cleanup()
  }
})

test('an absent compositor reports HYPRLAND_NOT_FOUND', async () => {
  const runtime = await makeRuntime('DISCOVERY_NONE')
  try {
    await assert.rejects(
      discoverInstance({ runtimeDir: runtime.root }, { XDG_RUNTIME_DIR: runtime.root }),
      (error) => error.code === 'HYPRLAND_NOT_FOUND',
    )
  } finally {
    await runtime.cleanup()
  }
})

test('a missing Wayland display reports INPUT_UNAVAILABLE', async () => {
  const runtime = await makeRuntime('WAYLAND_NONE')
  try {
    await assert.rejects(
      resolveWaylandSocket({ runtimeDir: runtime.root, waylandDisplay: 'wayland-9' }, { XDG_RUNTIME_DIR: runtime.root }),
      (error) => error.code === 'INPUT_UNAVAILABLE',
    )
  } finally {
    await runtime.cleanup()
  }
})