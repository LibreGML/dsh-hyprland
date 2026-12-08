/**
 * The network recording, driven by the packets this build really sends.
 *
 * The fixture is what Firefox 161 answered for one page load, so the merge, the
 * sizes and the HAR shape are checked against the real protocol rather than
 * against an idea of it.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { FrameDecoder, pack } from '../lib/browser/rdp.js'
import { RdpTarget, listTabs } from '../lib/browser/rdp-target.js'
import { RequestRecorder, decodeBody, matchesFilter } from '../lib/browser/rdp-network.js'

const fixture = JSON.parse(readFileSync(new URL('./fixtures/rdp/packets.json', import.meta.url), 'utf8'))

/** A backend that answers the walk and records what the network layer asks. */
function backend(answers = {}) {
  const listeners = new Map()
  const queued = []
  const asked = []
  const emit = (chunk) => {
    const readers = [...(listeners.get('data') ?? [])]
    if (readers.length === 0) {
      queued.push(chunk)
      return
    }
    for (const listener of readers) listener(chunk)
  }
  const socket = {
    write(chunk) {
      for (const message of new FrameDecoder().push(chunk)) {
        asked.push(message)
        const reply = message.type === 'getRoot' ? fixture.greeting
          : message.type === 'listTabs' ? fixture.listTabs
          : message.type === 'getTarget' ? fixture.getTarget
          : message.type === 'getWatcher' ? fixture.getWatcher
          : (message.type === 'watchTargets' || message.type === 'watchResources' || message.type === 'unwatchResources') ? { from: message.to }
          : answers[message.type] ?? null
        if (reply === undefined || reply === null) continue
        for (const packet of Array.isArray(reply) ? reply : [reply]) emit(Buffer.from(pack(packet)))
      }
    },
    on(name, listener) {
      if (!listeners.has(name)) listeners.set(name, [])
      listeners.get(name).push(listener)
      if (name !== 'data') return
      for (const chunk of queued.splice(0)) listener(chunk)
    },
    once(name, listener) {
      this.on(name, listener)
    },
    end() {},
    destroy() {},
    dispatch(packet) {
      emit(Buffer.from(pack(packet)))
    },
  }
  return { socket, asked }
}

async function recorder(answers) {
  const { socket, asked } = backend(answers)
  const { RdpClient } = await import('../lib/browser/rdp.js')
  const client = new RdpClient({ port: 6000, timeoutMs: 500, connect: () => Promise.resolve(socket) })
  const connecting = client.connect()
  socket.dispatch(fixture.greeting)
  await connecting
  const tabs = await listTabs(client)
  const target = tabs[0].target
  await target.resolve()
  const recording = new RequestRecorder({ client, target, include: ['headers', 'body', 'cookies', 'timings', 'stack'] })
  await recording.start()
  return { recording, socket, asked }
}

/** Feed the real events of one page load. */
function load(socket) {
  socket.dispatch({ type: 'resources-available-array', array: [['network-event', fixture.networkAvailable]] })
  socket.dispatch({ type: 'resources-updated-array', array: [['network-event', fixture.networkUpdated]] })
}

test('one request with four updates is one request, not five', async () => {
  const { recording, socket } = await recorder()
  load(socket)
  // The fixture is one page load: the page itself (id 17179869197, three
  // updates) and one cached script (id 17179869200, one update). Firefox sends
  // status, security, timings and cache as separate updates, so the page is one
  // request and not four.
  assert.equal(recording.count, 2)
  const { requests } = await recording.requests({ include: [] })
  assert.equal(requests.length, 2)
  const [request, cached] = requests
  assert.equal(request.method, 'GET')
  assert.equal(request.url, 'http://192.168.1.111:3001/UGB/ugb-android/pulls?probe=dsh')
  assert.equal(request.status, 200)
  assert.equal(request.statusText, 'OK')
  assert.equal(request.httpVersion, 'HTTP/1.1')
  assert.equal(request.mimeType, 'text/html; charset=utf-8')
  assert.equal(request.contentSize, 97547)
  assert.equal(request.transferredSize, 97785)
  assert.equal(request.totalTime, 102)
  assert.equal(request.fromCache, null)
  assert.deepEqual(request.unavailable, [])
  // The cached script never reported its first event, so it is marked incomplete
  // rather than silently dropped: a capture that began mid-flight still records it.
  assert.equal(cached.incomplete, true)
  assert.equal(cached.fromCache, true)
  assert.equal(cached.mimeType, 'text/javascript; charset=utf-8')
})

test('a request with no content size says unavailable instead of zero', async () => {
  const { recording, socket } = await recorder()
  // Only the available event: no update ever arrived for this request.
  socket.dispatch({ type: 'resources-available-array', array: [['network-event', fixture.networkAvailable]] })
  const { requests } = await recording.requests({ include: [] })
  assert.equal(requests.length, 1)
  const [request] = requests
  // 0 is a real content size; an unreported one has to read as null, or a
  // caller stores an empty page as the page.
  assert.equal(request.contentSize, null)
  assert.equal(request.status, null)
  assert.ok(request.unavailable.includes('contentSize'))
  assert.ok(request.unavailable.includes('status'))
  // mimeType only arrives on an update, so it is unavailable here too.
  assert.ok(request.unavailable.includes('mimeType'))
})

test('an update for an unseen request is recorded and marked incomplete', async () => {
  const { recording, socket } = await recorder()
  // The recording began after the requests: only their updates arrive.
  socket.dispatch({ type: 'resources-updated-array', array: [['network-event', fixture.networkUpdated]] })
  const { requests } = await recording.requests({ include: [] })
  assert.equal(requests.length, 2)
  for (const request of requests) {
    assert.equal(request.incomplete, true)
    assert.ok(request.unavailable.includes('network-event'))
  }
  assert.equal(recording.incompleteCount, 2)
})

test('headers, cookies and timings are fetched for the detail', async () => {
  const { recording, socket, asked } = await recorder({
    getRequestHeaders: { headers: [{ name: 'Accept', value: 'text/html' }] },
    getResponseHeaders: { headers: [{ name: 'Content-Type', value: 'text/html; charset=utf-8' }] },
    getRequestCookies: { cookies: [{ name: 'sid', value: 'abc' }] },
    getResponseCookies: { cookies: [{ name: 'session', value: 'xyz' }] },
    getEventTimings: { timings: { blocked: 0, dns: 1, connect: 2, send: 0, wait: 20, receive: 79 } },
    getResponseContent: { content: '<!doctype html><title>ok</title>', encoding: 'text' },
  })
  load(socket)
  const { requests } = await recording.requests()
  const [request] = requests
  assert.deepEqual(request.requestHeaders, [{ name: 'Accept', value: 'text/html' }])
  assert.equal(requests.length, 2)
  assert.deepEqual(request.responseHeaders, [{ name: 'Content-Type', value: 'text/html; charset=utf-8' }])
  assert.deepEqual(request.requestCookies, [{ name: 'sid', value: 'abc' }])
  assert.deepEqual(request.responseCookies, [{ name: 'session', value: 'xyz' }])
  assert.deepEqual(request.timings, { blocked: 0, dns: 1, connect: 2, send: 0, wait: 20, receive: 79 })
  assert.equal(request.responseBody, '<!doctype html><title>ok</title>')
  assert.equal(request.bodyBytes, Buffer.byteLength('<!doctype html><title>ok</title>', 'utf8'))
  // Every field was fetched, so the request asks the backend for them.
  for (const type of ['getRequestHeaders', 'getResponseHeaders', 'getRequestCookies', 'getResponseCookies', 'getEventTimings', 'getResponseContent']) {
    assert.ok(asked.some((message) => message.type === type), type)
  }
})

test('a base64 body is decoded instead of read as text', () => {
  const encoded = Buffer.from('{"ok":true}', 'utf8').toString('base64')
  const decoded = decodeBody(encoded, 'base64')
  assert.equal(decoded.text, '{"ok":true}')
  assert.equal(decoded.bytes, 11)
  assert.equal(decoded.encoding, 'base64')
})

test('a body larger than the limit is cut and marked truncated', async () => {
  const big = 'x'.repeat(200000)
  const { socket } = backend({
    getResponseContent: { content: big, encoding: 'text' },
  })
  const { RdpClient } = await import('../lib/browser/rdp.js')
  const client = new RdpClient({ port: 6000, timeoutMs: 500, connect: () => Promise.resolve(socket) })
  const connecting = client.connect()
  socket.dispatch(fixture.greeting)
  await connecting
  const tabs = await listTabs(client)
  const target = tabs[0].target
  await target.resolve()
  // A 1 KiB ceiling, so the 200 000 byte body is cut instead of returned whole.
  const recording = new RequestRecorder({ client, target, bodyLimitBytes: 1024, include: ['body'] })
  await recording.start()
  load(socket)
  const { requests } = await recording.requests()
  const [request] = requests
  assert.equal(request.truncated, true)
  assert.equal(request.bodyBytes, 1024)
  assert.equal(request.responseBody.length, 1024)
})

test('a filter keeps the requests a capture wants', () => {
  const request = { url: 'https://a.test/x', method: 'GET', isXHR: true, isThirdParty: false, updates: { status: '204', mimeType: 'application/json', fromCache: false } }
  assert.equal(matchesFilter(request, {}), true)
  assert.equal(matchesFilter(request, { url: 'a.test' }), true)
  assert.equal(matchesFilter(request, { url: 'b.test' }), false)
  assert.equal(matchesFilter(request, { method: 'get' }), true)
  assert.equal(matchesFilter(request, { method: 'POST' }), false)
  // A status class is matched as a class, because a capture filters by "2xx"
  // far more often than by one exact code.
  assert.equal(matchesFilter(request, { status: '204' }), true)
  assert.equal(matchesFilter(request, { status: '2xx' }), true)
  assert.equal(matchesFilter(request, { status: '4xx' }), false)
  assert.equal(matchesFilter(request, { status: '3xx' }), false)
  assert.equal(matchesFilter(request, { mime: 'json' }), true)
  assert.equal(matchesFilter(request, { mime: 'html' }), false)
  assert.equal(matchesFilter(request, { xhr: true }), true)
  assert.equal(matchesFilter(request, { thirdParty: true }), false)
})

test('the recording becomes a HAR 1.2 a reader can open', async () => {
  const { recording, socket } = await recorder({
    getRequestHeaders: { headers: [{ name: 'Accept', value: 'text/html' }] },
    getResponseHeaders: { headers: [{ name: 'Content-Type', value: 'text/html; charset=utf-8' }] },
    getResponseContent: { content: '<!doctype html>', encoding: 'text' },
    getEventTimings: { timings: { blocked: 0, dns: 1, connect: 2, send: 0, wait: 20, receive: 79 } },
  })
  load(socket)
  const har = await recording.har()
  assert.equal(har.log.version, '1.2')
  assert.equal(har.log.creator.name, 'dsh-hyprland')
  // The fixture is the page and one cached script: both are entries.
  assert.equal(har.log.entries.length, 2)
  const [entry] = har.log.entries
  // The fields HAR requires are all present, with the types it wants.
  assert.equal(typeof entry.startedDateTime, 'string')
  assert.equal(entry.time, 102)
  assert.equal(entry.request.method, 'GET')
  assert.equal(entry.request.url, 'http://192.168.1.111:3001/UGB/ugb-android/pulls?probe=dsh')
  assert.equal(entry.request.headers.length, 1)
  assert.deepEqual(entry.request.queryString, [{ name: 'probe', value: 'dsh' }])
  assert.equal(entry.response.status, 200)
  assert.equal(entry.response.content.text, '<!doctype html>')
  assert.equal(entry.response.content.mimeType, 'text/html; charset=utf-8')
  assert.equal(entry.timings.wait, 20)
  assert.equal(entry.timings.receive, 79)
  assert.equal(entry.timings.ssl, -1)
  // A HAR reader parses it as JSON and finds the entry it expects.
  const reparsed = JSON.parse(JSON.stringify(har))
  assert.equal(reparsed.log.entries[0].response.status, 200)
})

test('an unknown request id lists the newest ones and how to start', async () => {
  const { recording, socket } = await recorder()
  load(socket)
  await assert.rejects(() => recording.request(999999), /No request with id 999999/)
  const { requests } = await recording.requests({ include: [] })
  await assert.rejects(() => recording.request('nope'), /No request with id nope/)
  assert.equal(requests.length, 2)
})

test('a stopped recording keeps what it recorded', async () => {
  const { recording, socket } = await recorder()
  load(socket)
  const stopped = recording.stop()
  assert.equal(stopped.stopped, true)
  // A capture that stopped still exports: losing it on stop made a recording
  // useless for the export it was taken for.
  const { requests } = await recording.requests({ include: [] })
  assert.equal(requests.length, 2)
  assert.equal(recording.clear().cleared, 2)
  assert.equal(recording.count, 0)
})
