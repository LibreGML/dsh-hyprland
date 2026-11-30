/**
 * The BiDi transport: session creation, request routing, errors, events.
 * A fake socket means the protocol is tested without a browser.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { BidiTransport, probe } from '../lib/browser/transport.js'

function fakeSocket(options = {}) {
  const listeners = new Map()
  let opened = false
  const socket = {
    sent: [],
    closed: false,
    readyState: 0,
    autoReply: options.autoReply ?? null,
    addEventListener(name, handler) {
      if (!listeners.has(name)) listeners.set(name, [])
      listeners.get(name).push(handler)
      if (name === 'open' && !opened) {
        opened = true
        setImmediate(() => {
          socket.readyState = 1
          socket.emit('open', {})
        })
      }
    },
    send(text) {
      const envelope = JSON.parse(text)
      socket.sent.push(envelope)
      if (typeof socket.autoReply === 'function') {
        setImmediate(() => socket.autoReply(envelope, socket))
      }
    },
    close() {
      socket.closed = true
    },
    emit(name, event) {
      for (const handler of listeners.get(name) ?? []) handler(event)
    },
    reply(payload) {
      socket.emit('message', { data: JSON.stringify(payload) })
    },
  }
  return socket
}

function sessionSocket() {
  return fakeSocket({
    autoReply(envelope, socket) {
      if (envelope.method === 'session.new') {
        socket.reply({ id: envelope.id, type: 'success', result: { sessionId: 's1', capabilities: {} } })
      }
    },
  })
}

const failingFetch = async () => {
  throw new Error('ECONNREFUSED')
}

test('attach() creates the session inside the socket', async () => {
  const socket = sessionSocket()
  const transport = new BidiTransport({ port: 9222, fetch: failingFetch, socketFactory: () => socket })
  await transport.attach()
  assert.equal(transport.connected, true)
  assert.equal(transport.sessionId, 's1')
  assert.equal(transport.mode, 'websocket')
  assert.equal(socket.sent[0].method, 'session.new')
})

test('a socket that never answers session.new reports why it could not attach', async () => {
  const transport = new BidiTransport({
    port: 9222,
    fetch: failingFetch,
    socketFactory: () => fakeSocket(),
    timeoutMs: 300,
  })
  await assert.rejects(() => transport.attach(), /Could not start a browser session/)
})

test('send() correlates by id and returns the result', async () => {
  const socket = sessionSocket()
  const transport = new BidiTransport({ port: 9222, fetch: failingFetch, socketFactory: () => socket })
  await transport.attach()
  const replyPromise = transport.send('browsingContext.getTree', { maxDepth: 1 })
  await new Promise((resolve) => setTimeout(resolve, 5))
  const sent = socket.sent[socket.sent.length - 1]
  assert.equal(sent.method, 'browsingContext.getTree')
  assert.equal(sent.params.maxDepth, 1)
  socket.reply({ id: sent.id, type: 'success', result: { contexts: [] } })
  const result = await replyPromise
  assert.deepEqual(result.contexts, [])
})

test('a protocol error rejects with its message', async () => {
  const socket = sessionSocket()
  const transport = new BidiTransport({ port: 9222, fetch: failingFetch, socketFactory: () => socket })
  await transport.attach()
  const replyPromise = transport.send('script.callFunction', {})
  await new Promise((resolve) => setTimeout(resolve, 5))
  const sent = socket.sent[socket.sent.length - 1]
  socket.reply({ id: sent.id, type: 'error', error: 'no such node' })
  await assert.rejects(() => replyPromise, /no such node/)
})

test('a command that never answers times out', async () => {
  const socket = sessionSocket()
  const transport = new BidiTransport({ port: 9222, fetch: failingFetch, socketFactory: () => socket, timeoutMs: 1000 })
  await transport.attach()
  await assert.rejects(() => transport.send('browsingContext.getTree', {}, { timeoutMs: 120 }), /did not answer/)
})

test('events reach a listener once, a reply does not', async () => {
  const socket = sessionSocket()
  const transport = new BidiTransport({ port: 9222, fetch: failingFetch, socketFactory: () => socket })
  await transport.attach()
  const seen = []
  transport.onEvent((event) => seen.push(event))
  socket.reply({ method: 'browsingContext.load', params: { context: 'c1' } })
  socket.reply({ id: 999, type: 'success', result: {} })
  assert.equal(seen.length, 1)
  assert.equal(seen[0].method, 'browsingContext.load')
})

test('closing the socket rejects everything in flight', async () => {
  const socket = sessionSocket()
  const transport = new BidiTransport({ port: 9222, fetch: failingFetch, socketFactory: () => socket })
  await transport.attach()
  const replyPromise = transport.send('browsingContext.getTree', {})
  await new Promise((resolve) => setTimeout(resolve, 5))
  socket.emit('close', {})
  await assert.rejects(() => replyPromise, /closed/)
  assert.equal(transport.connected, false)
})

test('probe() reports a missing agent without throwing', async () => {
  const result = await probe(9222, {
    socketFactory: () => {
      throw new Error('ECONNREFUSED')
    },
  })
  assert.equal(result.listening, false)
  assert.match(result.hint, /remote-debugging-port/)
})

test('probe() closes its socket and starts no session', async () => {
  const sockets = []
  const result = await probe(9222, {
    socketFactory: () => {
      const socket = fakeSocket()
      sockets.push(socket)
      return socket
    },
  })
  assert.equal(result.listening, true)
  assert.equal(sockets[0].closed, true)
  assert.equal(sockets[0].sent.length, 0)
})

test('detach() ends the session before it closes the socket', async () => {
  const socket = sessionSocket()
  const seen = []
  socket.autoReply = (envelope, self) => {
    seen.push(envelope.method)
    if (envelope.method === 'session.new') self.reply({ id: envelope.id, type: 'success', result: { sessionId: 's1', capabilities: {} } })
    if (envelope.method === 'session.end') self.reply({ id: envelope.id, type: 'success', result: {} })
  }
  const transport = new BidiTransport({ port: 9222, fetch: failingFetch, socketFactory: () => socket })
  await transport.attach()
  await transport.detach()
  assert.equal(transport.connected, false)
  assert.equal(socket.closed, true)
  // Firefox frees its single session slot when it reads session.end. Closing the
  // socket first dropped that frame, the slot stayed taken, and the next client
  // got BROWSER_BUSY — the order is the whole contract here.
  assert.deepEqual(seen, ['session.new', 'session.end'])
})
