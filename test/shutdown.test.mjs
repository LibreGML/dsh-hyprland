/**
 * Shutdown: a disposed plugin leaves nothing that keeps the process alive.
 *
 * A host that exits cleanly waited on a socket the plugin no longer used: the
 * event stream armed a reconnect timer from its own close handler, and a
 * request still on the wire kept its connection open. Both are checked here as
 * observable handles, because that is what a process exit waits on.
 *
 * The cases run one at a time and wait for the handles to drain: node closes a
 * destroyed socket asynchronously, so an assertion taken in the same tick
 * reports the socket that is already on its way out.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeConfig } from '../lib/core/config.js'
import { HyprlandService } from '../lib/service.js'

/** The plugin service on this machine. */
async function service() {
  const instance = new HyprlandService({ config: normalizeConfig({}), env: process.env, log: () => {} })
  await instance.init()
  return instance
}

/** Sockets that are still open, ignoring the process's own stdio. */
function openSockets() {
  return process
    ._getActiveHandles()
    .filter((handle) => handle.constructor?.name === 'Socket')
    // stdout, stderr and stdin belong to the process, not to the plugin: a
    // test runner captures them as pipes.
    .filter((handle) => ![0, 1, 2].includes(handle.fd))
    .filter((handle) => handle.destroyed !== true)
}

/** Wait until no plugin socket is left, up to a bound. */
async function drain(timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (openSockets().length === 0) return []
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  return openSockets()
}

test('a disposed service leaves no open socket behind', async () => {
  const instance = await service()
  await instance.windows({ fresh: true })
  await instance.dispose()
  // The close handler used to schedule a reconnect from dispose()'s own socket
  // destroy, and that timer kept the process alive.
  assert.deepEqual(await drain(), [])
})

test('a dispose during an in-flight request destroys its connection', async () => {
  const instance = await service()
  // Started and not awaited: the request owns a socket of its own, and a
  // dispose has to destroy it instead of waiting for the reply.
  const pending = instance.version().catch(() => null)
  await instance.dispose()
  await pending
  assert.deepEqual(await drain(), [])
})

test('a request after dispose fails fast instead of connecting', async () => {
  const instance = await service()
  await instance.dispose()
  await assert.rejects(async () => instance.version(), /disposed|not initialized/)
  assert.deepEqual(await drain(), [])
})

test('a second dispose is a no-op', async () => {
  const instance = await service()
  await instance.dispose()
  await instance.dispose()
  assert.deepEqual(await drain(), [])
})

test('the event stream does not reconnect after it is disposed', async () => {
  const instance = await service()
  assert.ok(instance.events, 'the service should own an event stream')
  await instance.dispose()
  // A reconnect would show up as a live socket after the drain window: nothing
  // may be left, and nothing may come back.
  assert.deepEqual(await drain(), [])
  await new Promise((resolve) => setTimeout(resolve, 250))
  assert.deepEqual(openSockets(), [])
})
