/**
 * The DevTools wire and the tab/target walk, driven by the packets this build
 * really sends (test/fixtures/rdp/packets.json).
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { Code } from '../lib/core/errors.js'
import { FrameDecoder, pack, probeRdp, RdpClient } from '../lib/browser/rdp.js'
import { RdpTarget, listTabs, pickTarget } from '../lib/browser/rdp-target.js'

const fixture = JSON.parse(readFileSync(new URL('./fixtures/rdp/packets.json', import.meta.url), 'utf8'))

/** One in-memory backend: a real duplex pair the client talks to. */
function fakeBackend(handler) {
  const listeners = new Map()
  // A real socket buffers what arrives before a reader is attached; without that
  // buffer the greeting was written before connect() attached its reader and the
  // handshake timed out on a fake backend that had already answered.
  const queued = []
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
      const messages = new FrameDecoder().push(chunk)
      for (const message of messages) {
        const reply = handler(message)
        if (reply === undefined || reply === null) continue
        for (const packet of Array.isArray(reply) ? reply : [reply]) emit(Buffer.from(pack(packet)))
      }
    },
    on(name, listener) {
      if (!listeners.has(name)) listeners.set(name, [])
      listeners.get(name).push(listener)
      if (name !== 'data') return
      // The buffered bytes are handed over on the first reader, which is what a
      // paused stream does.
      for (const chunk of queued.splice(0)) listener(chunk)
    },
    once(name, listener) {
      this.on(name, listener)
    },
    end() {},
    destroy() {},
    send(message) {
      this.write(pack(message))
    },
    // Firefox pushes events the client did not ask for; a test hands one over.
    dispatch(packet) {
      emit(Buffer.from(pack(packet)))
    },
  }
  return socket
}

/** A client over a socket that answers from a script. */
async function client(handler, options = {}) {
  const { RdpClient } = await import('../lib/browser/rdp.js')
  const socket = fakeBackend(handler)
  const instance = new RdpClient({ port: 6000, timeoutMs: options.timeoutMs ?? 500, connect: () => Promise.resolve(socket) })
  // The real backend writes its greeting as soon as the connection opens, so the
  // fake one is pushed before the wait starts.
  const connecting = instance.connect()
  socket.dispatch(fixture.greeting)
  const greeting = await connecting
  return { client: instance, greeting, socket }
}

test('a frame carries its byte length, not its character count', () => {
  // A Chinese title measured 132 bytes against 96 characters: a character count
  // made Firefox wait for bytes that never came.
  const text = '中文标题'
  const frame = pack({ name: text })
  assert.equal(frame.slice(0, frame.indexOf(':')), String(Buffer.byteLength(JSON.stringify({ name: text }), 'utf8')))
  assert.ok(Number(frame.slice(0, frame.indexOf(':'))) > text.length)
})

test('a decoder joins a frame split across chunks', () => {
  const frame = pack({ from: 'root', type: 'getRoot' })
  const decoder = new FrameDecoder()
  // One byte at a time is the worst split a stream can produce.
  const messages = []
  for (const character of frame) messages.push(...decoder.push(character))
  assert.equal(messages.length, 1)
  assert.equal(messages[0].from, 'root')
})

test('a decoder yields two frames from one chunk', () => {
  const decoder = new FrameDecoder()
  const messages = decoder.push(pack({ from: 'a' }) + pack({ from: 'b' }))
  assert.deepEqual(messages.map((message) => message.from), ['a', 'b'])
})

test('a frame split inside a Chinese title is not cut in half', () => {
  const frame = pack({ from: 'root', title: '中文标题' })
  const decoder = new FrameDecoder()
  const cut = frame.indexOf('中')
  const messages = [...decoder.push(frame.slice(0, cut)), ...decoder.push(frame.slice(cut))]
  assert.equal(messages.length, 1)
  assert.equal(messages[0].title, '中文标题')
})

test('a header that is not a length is reported instead of guessed', () => {
  const decoder = new FrameDecoder()
  const messages = decoder.push('abc:{"from":"root"}')
  assert.match(messages[0].__protocolError, /not a length/)
})

test('the greeting carries the root actor and its traits', async () => {
  const { greeting } = await client((message) => {
    if (message.type === 'getRoot') return fixture.greeting
    return null
  })
  assert.equal(greeting.from, 'root')
  assert.equal(greeting.traits.networkMonitor, true)
})

test('a request that is not answered times out instead of hanging', async () => {
  const { client: instance } = await client(() => null)
  await assert.rejects(() => instance.request({ to: 'root', type: 'listTabs' }), /did not answer/)
})

test('a request for an actor that is gone is refused', async () => {
  const { client: instance } = await client((message) => (message.type === 'getRoot' ? fixture.greeting : null))
  instance.close()
  await assert.rejects(() => instance.request({ to: 'root', type: 'listTabs' }), (error) => error.code === Code.DEVTOOLS_DISCONNECTED)
})

test('a request without a to or a type is refused before it is written', async () => {
  const { client: instance } = await client(() => null)
  await assert.rejects(() => instance.request({ type: 'listTabs' }), /needs a "to"/)
  await assert.rejects(() => instance.request({ to: 'root' }), /needs a "type"/)
})

test('a reply is matched by actor, so an event does not answer a request', async () => {
  const { client: instance } = await client((message) => {
    if (message.type === 'getRoot') return fixture.greeting
    if (message.type === 'getTarget') {
      // An unrelated event arrives first; it must not be taken as the reply.
      return [fixture.getWatcher, { ...fixture.getTarget, from: message.to }]
    }
    return null
  })
  const reply = await instance.request({ to: 'server1.conn4.tabDescriptor8', type: 'getTarget' }, (packet) => packet.frame !== undefined)
  assert.equal(reply.frame.targetType, 'frame')
  assert.equal(reply.frame.inspectorActor, 'server1.conn3.child9/inspectorActor4')
})

test('every signature actor is exposed by the target', async () => {
  const { client: instance } = await client((message) => {
    if (message.type === 'getRoot') return fixture.greeting
    if (message.type === 'listTabs') return fixture.listTabs
    if (message.type === 'getTarget') return fixture.getTarget
    return null
  })
  const tabs = await listTabs(instance)
  assert.equal(tabs.length, 1)
  const target = tabs[0].target
  await target.resolve()
  for (const name of ['consoleActor', 'inspectorActor', 'styleSheetsActor', 'networkContentActor', 'perfActor'.replace('perfActor', 'manifestActor')]) {
    assert.equal(typeof target.actor(name), 'string', name)
  }
})

test('an actor this target does not expose is refused with the ones that exist', async () => {
  const { client: instance } = await client((message) => {
    if (message.type === 'getRoot') return fixture.greeting
    if (message.type === 'listTabs') return fixture.listTabs
    if (message.type === 'getTarget') return fixture.getTarget
    return null
  })
  const tabs = await listTabs(instance)
  await tabs[0].target.resolve()
  assert.throws(() => tabs[0].target.actor('noSuchActor'), /This target has no noSuchActor/)
})

test('the watcher reports which resources it supports', async () => {
  const { client: instance } = await client((message) => {
    if (message.type === 'getRoot') return fixture.greeting
    if (message.type === 'listTabs') return fixture.listTabs
    if (message.type === 'getTarget') return fixture.getTarget
    if (message.type === 'getWatcher') return fixture.getWatcher
    if (message.type === 'watchTargets' || message.type === 'watchResources') return { from: message.to }
    return null
  })
  const tabs = await listTabs(instance)
  const target = tabs[0].target
  const result = await target.watch(['network-event', 'websocket', 'not-a-resource'])
  assert.deepEqual(result.watching, ['network-event', 'websocket'])
  // A resource this build does not report is reported as skipped, not watched
  // silently: "not-a-resource" is not in the traits list.
  assert.deepEqual(result.skipped, ['not-a-resource'])
  assert.equal(target.supported['network-event'], true)
  assert.equal(target.supported['shared-worker'], undefined)
})

test('a resources-available-array unwraps to one event per resource', async () => {
  const { client: instance, socket } = await client((message) => {
    if (message.type === 'getRoot') return fixture.greeting
    if (message.type === 'listTabs') return fixture.listTabs
    if (message.type === 'getTarget') return fixture.getTarget
    if (message.type === 'getWatcher') return fixture.getWatcher
    if (message.type === 'watchTargets' || message.type === 'watchResources') return { from: message.to }
    return null
  })
  const tabs = await listTabs(instance)
  const target = tabs[0].target
  await target.watch(['network-event'])
  const events = []
  target.onResource((event) => events.push(event))
  // Firefox sends the wrapper, not one packet per resource.
  socket.dispatch({ type: 'resources-available-array', array: [['network-event', fixture.networkAvailable]] })
  socket.dispatch({ type: 'resources-updated-array', array: [['network-event', fixture.networkUpdated]] })
  // One request produces one available event and several updates: Firefox sends
  // status, then security, then timings, then cache as separate updates, which
  // is why the network layer merges them by resourceId instead of treating each
  // update as a new request.
  assert.equal(events.length, 1 + fixture.networkUpdated.length)
  assert.equal(events[0].phase, 'available')
  assert.equal(events[0].resource.url, 'http://192.168.1.111:3001/UGB/ugb-android/pulls?probe=dsh')
  assert.equal(events[1].phase, 'updated')
  assert.equal(events[1].resource.resourceUpdates.status, '200')
  assert.equal(events[2].resource.resourceUpdates.securityState, 'insecure')
  assert.equal(events[3].resource.resourceUpdates.totalTime, 102)
  assert.equal(events[4].resource.resourceUpdates.fromCache, true)
})

test('a tab is picked by index, title or url and an unknown one lists the tabs', async () => {
  const tabs = [{ descriptor: { actor: 'a', title: 'One', url: 'https://one.test/' }, target: new RdpTarget(null, { actor: 'a', title: 'One', url: 'https://one.test/' }) }, { descriptor: { actor: 'b', title: 'Two', url: 'https://two.test/' }, target: new RdpTarget(null, { actor: 'b', title: 'Two', url: 'https://two.test/' }) }]
  assert.equal(pickTarget(tabs, 1).descriptor.actor, 'b')
  assert.equal(pickTarget(tabs, 'two').descriptor.actor, 'b')
  assert.equal(pickTarget(tabs, 'two.test').descriptor.actor, 'b')
  assert.equal(pickTarget(tabs, undefined).descriptor.actor, 'a')
  assert.throws(() => pickTarget(tabs, 'nope'), /No tab matches "nope"/)
  assert.throws(() => pickTarget([], 'nope'), /reports no open tab/)
})

test('a port with no backend answers listening:false instead of throwing', async () => {
  const result = await probeRdp(1, { timeoutMs: 300 })
  assert.equal(result.listening, false)
  assert.equal(typeof result.reason, 'string')
})

test('two requests on one actor run one at a time', async () => {
  // The protocol has no request id, so two exchanges on one actor raced and each
  // claimed the other's answer (measured: both timed out at 15s). `exclusive` is
  // the queue that makes concurrency correct, and this is what it must do.
  const client = new RdpClient({ port: 1, timeoutMs: 1000, connect: () => null })
  const order = []
  const run = (name) => client.exclusive('actor1', async () => {
    order.push('start:' + name)
    await new Promise((resolve) => setTimeout(resolve, 20))
    order.push('end:' + name)
    return name
  })
  const [a, b, c] = await Promise.all([run('a'), run('b'), run('c')])
  assert.deepEqual([a, b, c], ['a', 'b', 'c'])
  // No interleaving: each start is followed by its own end.
  assert.deepEqual(order, ['start:a', 'end:a', 'start:b', 'end:b', 'start:c', 'end:c'])
})

test('a failed exchange does not poison the actor queue', async () => {
  const client = new RdpClient({ port: 1, timeoutMs: 1000, connect: () => null })
  const first = client.exclusive('actor2', async () => {
    throw new Error('boom')
  })
  await assert.rejects(() => first, /boom/)
  // The next exchange on the same actor still runs.
  const after = await client.exclusive('actor2', async () => 'ok')
  assert.equal(after, 'ok')
})

test('two actors do not wait for each other', async () => {
  const client = new RdpClient({ port: 1, timeoutMs: 1000, connect: () => null })
  const started = []
  const one = client.exclusive('slow', async () => {
    started.push('slow')
    await new Promise((resolve) => setTimeout(resolve, 60))
    return 'slow'
  })
  const other = client.exclusive('fast', async () => {
    started.push('fast')
    return 'fast'
  })
  // The fast actor finishes while the slow one is still running.
  assert.equal(await other, 'fast')
  assert.deepEqual(started, ['slow', 'fast'])
  assert.equal(await one, 'slow')
})
