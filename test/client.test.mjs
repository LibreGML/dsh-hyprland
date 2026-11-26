import test from 'node:test'
import assert from 'node:assert/strict'
import { HyprClient } from '../lib/hypr/client.js'
import { makeRuntime, serveRequests, serveSilent } from './support.mjs'

test('request and JSON parse on a fake S1 socket', async () => {
  const runtime = await makeRuntime('CLIENT_TEST')
  const server = await serveRequests(runtime.socketPath, (request) => {
    if (request === 'j/version') return JSON.stringify({ tag: 'v0.57.2' })
    if (request === 'j/broken') return 'not json'
    if (request === 'unknown') return 'unknown request'
    return 'ok'
  })
  const client = new HyprClient({ socketPath: runtime.socketPath, timeouts: { socket: 1000 } })
  try {
    assert.deepEqual(await client.json('j/version'), { tag: 'v0.57.2' })
    assert.equal(await client.request('something'), 'ok')
    await assert.rejects(client.request('unknown'), (error) => error.code === 'HYPRLAND_UNKNOWN_COMMAND')
    await assert.rejects(client.json('j/broken'), /Expected JSON/)
  } finally {
    client.dispose()
    await server.close()
    await runtime.cleanup()
  }
})

test('timeouts and aborts surface stable errors', async () => {
  const runtime = await makeRuntime('CLIENT_TIMEOUT')
  const server = await serveSilent(runtime.socketPath)
  const client = new HyprClient({ socketPath: runtime.socketPath, timeouts: { socket: 150 } })
  try {
    await assert.rejects(client.request('/repl return 1'), (error) => error.code === 'HYPRLAND_TIMEOUT')
    const controller = new AbortController()
    const pending = client.request('/repl return 1', { signal: controller.signal, timeoutMs: 2000 })
    controller.abort()
    await assert.rejects(pending, (error) => error.name === 'AbortError')
  } finally {
    client.dispose()
    await server.close()
    await runtime.cleanup()
  }
})

test('a missing socket reports HYPRLAND_REFUSED', async () => {
  const runtime = await makeRuntime('CLIENT_MISSING')
  const client = new HyprClient({ socketPath: runtime.socketPath, timeouts: { socket: 300 } })
  try {
    await assert.rejects(client.request('j/version'), (error) => error.code === 'HYPRLAND_REFUSED')
  } finally {
    client.dispose()
    await runtime.cleanup()
  }
})