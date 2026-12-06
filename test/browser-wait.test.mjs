/**
 * Waiting for a page to navigate or to load.
 *
 * The session already subscribes navigationStarted, load and domContentLoaded,
 * so a wait on them is an event, not a poll: a navigation that starts and
 * finishes between two polls is invisible to a wait that reads the URL, and a
 * poll also answers "it loaded" only after the page settled.
 *
 * Every case runs against a scripted transport, so the wait is deterministic:
 * another tab's event (Firefox reports every tab on one socket), an unrelated
 * event, a timeout, an abort, and two waits at once.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { BrowserSession } from '../lib/browser/session.js'

/** A transport that answers a script call and lets a test emit events. */
function scripted({ page = { url: 'https://example.com/', title: 'Example', readyState: 'complete' } } = {}) {
  const listeners = new Set()
  const calls = []
  const transport = {
    listeners,
    calls,
    connected: true,
    sessionId: 'session-1',
    async send(method, params) {
      calls.push({ method, params })
      if (method === 'script.callFunction') {
        return { type: 'success', result: { type: 'object', value: [['url', { type: 'string', value: page.url }], ['title', { type: 'string', value: page.title }], ['readyState', { type: 'string', value: page.readyState }], ['lines', { type: 'array', value: [] }], ['elements', { type: 'array', value: [] }], ['tables', { type: 'array', value: [] }]] } }
      }
      return {}
    },
    onEvent(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    emit(event) {
      for (const listener of [...listeners]) listener(event)
    },
  }
  return transport
}

/** One session on a known tab, so the context filter is exercised. */
function session(transport, context = 'tab-1') {
  return new BrowserSession({ config: { browser: { port: 9222, timeoutMs: 400 } }, transport, context })
}

test('a load event answers with what loaded', async () => {
  const transport = scripted()
  const instance = session(transport)
  const waiting = instance.waitEvent(['browsingContext.load', 'browsingContext.domContentLoaded'], { timeoutMs: 2000 })
  transport.emit({ method: 'browsingContext.load', params: { context: 'tab-1', url: 'https://example.com/', timestamp: 1 } })
  const result = await waiting
  assert.equal(result.method, 'browsingContext.load')
  assert.equal(result.params.url, 'https://example.com/')
  assert.equal(typeof result.elapsedMs, 'number')
})

test('a navigation event answers the moment it starts', async () => {
  const transport = scripted()
  const instance = session(transport)
  const waiting = instance.waitEvent(['browsingContext.navigationStarted'], { timeoutMs: 2000 })
  transport.emit({ method: 'browsingContext.navigationStarted', params: { context: 'tab-1', navigation: null, url: 'https://example.com/next' } })
  const result = await waiting
  assert.equal(result.method, 'browsingContext.navigationStarted')
  assert.equal(result.params.url, 'https://example.com/next')
})

test('another tab is not this tab', async () => {
  // Firefox reports every tab on one socket: an unscoped wait resolved on a
  // navigation in whichever tab came first, which is the wrong page.
  const transport = scripted()
  const instance = session(transport, 'tab-1')
  const waiting = instance.waitEvent(['browsingContext.load'], { timeoutMs: 250 })
  transport.emit({ method: 'browsingContext.load', params: { context: 'tab-2' } })
  const result = await waiting
  assert.equal(result, null)
})

test('an unrelated event does not answer the wait', async () => {
  const transport = scripted()
  const instance = session(transport)
  const waiting = instance.waitEvent(['browsingContext.load'], { timeoutMs: 250 })
  transport.emit({ method: 'browsingContext.userPromptOpened', params: { context: 'tab-1' } })
  transport.emit({ method: 'log.entryAdded', params: { level: 'info' } })
  assert.equal(await waiting, null)
})

test('a timeout is an answer, not an error, and the listener is gone', async () => {
  const transport = scripted()
  const instance = session(transport)
  const before = transport.listeners.size
  const result = await instance.waitEvent(['browsingContext.load'], { timeoutMs: 150 })
  assert.equal(result, null)
  // A wait that left its listener behind made every later wait do the work
  // of a listener that can never answer again.
  assert.equal(transport.listeners.size, before)
})

test('an event answers one wait exactly once', async () => {
  const transport = scripted()
  const instance = session(transport)
  let answered = 0
  const waiting = instance.waitEvent(['browsingContext.load'], { timeoutMs: 2000 }).then((value) => {
    answered += 1
    return value
  })
  transport.emit({ method: 'browsingContext.load', params: { context: 'tab-1' } })
  transport.emit({ method: 'browsingContext.load', params: { context: 'tab-1' } })
  const result = await waiting
  assert.equal(result.method, 'browsingContext.load')
  assert.equal(answered, 1)
  assert.equal(transport.listeners.size, 0)
})

test('an abort ends the wait and removes the listener', async () => {
  const transport = scripted()
  const instance = session(transport)
  const controller = new AbortController()
  const waiting = instance.waitEvent(['browsingContext.load'], { timeoutMs: 5000, signal: controller.signal })
  setTimeout(() => controller.abort(), 30)
  await assert.rejects(async () => waiting, /aborted/)
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(transport.listeners.size, 0)
})

test('an already aborted signal is refused at once', async () => {
  const transport = scripted()
  const instance = session(transport)
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(async () => instance.waitEvent(['browsingContext.load'], { timeoutMs: 5000, signal: controller.signal }), /aborted/)
  assert.equal(transport.listeners.size, 0)
})

test('two waits on the same event both answer', async () => {
  const transport = scripted()
  const instance = session(transport)
  const first = instance.waitEvent(['browsingContext.load'], { timeoutMs: 2000 })
  const second = instance.waitEvent(['browsingContext.load'], { timeoutMs: 2000 })
  transport.emit({ method: 'browsingContext.load', params: { context: 'tab-1' } })
  const results = await Promise.all([first, second])
  assert.equal(results[0].method, 'browsingContext.load')
  assert.equal(results[1].method, 'browsingContext.load')
  assert.equal(transport.listeners.size, 0)
})

test('a page describe is the answer a load wait reports', async () => {
  const transport = scripted({ page: { url: 'https://example.com/after', title: 'After', readyState: 'complete' } })
  const instance = session(transport)
  const waiting = instance.waitEvent(['browsingContext.load'], { timeoutMs: 2000 })
  transport.emit({ method: 'browsingContext.load', params: { context: 'tab-1' } })
  await waiting
  const page = await instance.describe({ maxLines: 0, maxElements: 0 })
  assert.equal(page.url, 'https://example.com/after')
  assert.equal(page.title, 'After')
  assert.equal(page.readyState, 'complete')
})
