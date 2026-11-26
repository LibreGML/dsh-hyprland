import test from 'node:test'
import assert from 'node:assert/strict'
import { HyprEvents } from '../lib/hypr/events.js'
import { makeRuntime, serveEvents } from './support.mjs'

test('events are parsed, buffered and answered by waiters', async () => {
  const runtime = await makeRuntime('EVENTS_1')
  let write
  const server = await serveEvents(runtime.eventSocketPath, (w) => {
    write = w
  })
  const events = new HyprEvents({ resolvePath: async () => runtime.eventSocketPath })
  try {
    events.start()
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.ok(write)
    write('openwindow>>0xabc,1,kitty,term')
    write('workspacev2>>1,1')
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.equal(events.recent({ limit: 10 }).length, 2)
    const matched = await events.wait((event) => event.name === 'workspacev2', { timeoutMs: 1000 })
    assert.equal(matched.matched, false)
    const pending = events.wait((event) => event.name === 'openwindow' && event.fields[2] === 'firefox', { timeoutMs: 1000 })
    write('openwindow>>0xdef,1,firefox,page')
    const outcome = await pending
    assert.equal(outcome.matched, true)
    assert.equal(outcome.event.fields[2], 'firefox')
  } finally {
    events.dispose()
    await server.close()
    await runtime.cleanup()
  }
})

test('wait times out with matched:false and abort rejects', async () => {
  const runtime = await makeRuntime('EVENTS_2')
  const server = await serveEvents(runtime.eventSocketPath, () => {})
  const events = new HyprEvents({ resolvePath: async () => runtime.eventSocketPath })
  try {
    events.start()
    const timed = await events.wait(() => false, { timeoutMs: 60 })
    assert.equal(timed.matched, false)
    const controller = new AbortController()
    const pending = events.wait(() => false, { timeoutMs: 5000, signal: controller.signal })
    controller.abort()
    await assert.rejects(pending, (error) => error.name === 'AbortError')
  } finally {
    events.dispose()
    await server.close()
    await runtime.cleanup()
  }
})
