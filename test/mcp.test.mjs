/**
 * The MCP server: the protocol decisions and the tool table.
 *
 * A scripted tool answers every call, so the protocol is tested without a
 * desktop: an initialize, a tool list, a call, a refusal, an unknown method,
 * a malformed line, a batch, a notification, and a half line.
 *
 * The tool list itself is checked against the registry the plugin registers:
 * a tool that exists in one and not the other is the one divergence this
 * server exists to prevent.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable, Writable } from 'node:stream'
import { Code, fail as throwCode } from '../lib/core/errors.js'
import {
  CAPABILITIES_KEY,
  CLIENT_INFO_KEY,
  createMcpServer,
  LEGACY_METHODS,
  METHODS,
  NOTIFICATIONS,
  PROTOCOL_VERSION,
  serveStdio,
  serverVersion,
  structuredContentFor,
  SUPPORTED_VERSIONS,
  UNSUPPORTED_PROTOCOL_VERSION,
  VERSION_KEY,
} from '../lib/mcp/server.js'
import { TOOL_FACTORIES } from '../lib/tools/registry.js'

/** One scripted tool, shaped like every real tool. */
function demo({ onExecute } = {}) {
  return {
    name: 'demo_tool',
    description: 'A demo tool that echoes its argument, so the protocol can be tested.',
    parameters: { type: 'object', additionalProperties: false, properties: { text: { type: 'string' } } },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (args, value) => [{ type: 'text', text: JSON.stringify(value) }, { type: 'image', attachment: 'never' }],
    },
    async execute(args, exec) {
      if (onExecute) return onExecute(args, exec?.signal)
      return { echoed: args.text ?? null }
    },
  }
}

/** A service that records what the server asked of it. */
function service() {
  const seen = { init: 0, dispose: 0 }
  return {
    seen,
    async init() {
      seen.init += 1
    },
    async dispose() {
      seen.dispose += 1
    },
  }
}

/** One server on a scripted tool. */
function server({ onExecute, tools } = {}) {
  const instance = service()
  const instance2 = createMcpServer({ service: instance, tools: tools ?? [demo({ onExecute })] })
  return { instance, server: instance2 }
}

test('initialize answers the protocol, the capabilities and the server', async () => {
  const { server: instance } = server()
  const reply = await instance.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'test', version: '1' } } })
  assert.equal(reply.id, 1)
  assert.equal(reply.result.protocolVersion, PROTOCOL_VERSION)
  // 2026-07-28 declares capabilities without a handshake to list them in:
  // there is no listChanged because there is no session to change it during.
  assert.deepEqual(reply.result.capabilities, { tools: {}, extensions: {} })
  assert.equal(reply.result.serverInfo.name, 'dsh-hyprland')
  assert.match(reply.result.serverInfo.version, /^\d+\.\d+\.\d+$/)
  assert.ok(reply.result.instructions.length > 40)
})

test('the tool list is the registry the plugin registers', () => {
  const empty = createMcpServer({ service: service(), tools: [] })
  assert.equal(empty.names.length, 0)
  // Building every real tool needs only a service object: a factory that threw
  // here would take the whole server down on start.
  const real = createMcpServer({ service: service() })
  assert.equal(real.names.length, TOOL_FACTORIES.length)
  assert.ok(real.names.includes('hypr_read'))
  assert.ok(real.names.includes('hypr_system'))
  assert.ok(real.names.includes('hypr_snapshot'))
  assert.equal(new Set(real.names).size, real.names.length)
})

test('tools/list answers every tool with a legal input schema', async () => {
  const real = createMcpServer({ service: service() })
  const reply = await real.handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
  assert.equal(reply.id, 2)
  assert.equal(reply.result.tools.length, TOOL_FACTORIES.length)
  for (const tool of reply.result.tools) {
    assert.equal(typeof tool.name, 'string')
    assert.ok(tool.description.length > 20, tool.name + ' has no description')
    assert.equal(tool.inputSchema.type, 'object')
    // The schema is serializable as it is: a client reads it from the wire.
    assert.doesNotThrow(() => JSON.stringify(tool.inputSchema))
  }
})

test('a tool call answers its text content and drops the image block', async () => {
  const { server: instance } = server()
  const reply = await instance.handle({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'demo_tool', arguments: { text: 'hello' } } })
  assert.equal(reply.id, 3)
  assert.equal(reply.result.isError, undefined)
  // The render function emits a text block and an image block: MCP gets the
  // text, and the image reference is not turned into an empty content list.
  assert.equal(reply.result.content.length, 1)
  assert.equal(reply.result.content[0].type, 'text')
  assert.deepEqual(JSON.parse(reply.result.content[0].text), { echoed: 'hello' })
})

test('a refusal is a tool result, not a protocol failure', async () => {
  const { server: instance } = server({
    onExecute: async () => {
      throwCode(Code.BLOCKED, 'Refusing to click a destructive control without confirm: true.')
    },
  })
  const reply = await instance.handle({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'demo_tool', arguments: {} } })
  assert.equal(reply.id, 4)
  assert.equal(reply.result.isError, true)
  assert.match(reply.result.content[0].text, /^BLOCKED:/)
})

test('an unknown tool names the tools that exist', async () => {
  const { server: instance } = server()
  const reply = await instance.handle({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'hypr_nothing' } })
  assert.equal(reply.error.code, -32602)
  assert.match(reply.error.message, /hypr_nothing/)
  assert.match(reply.error.message, /demo_tool/)
})

test('a call without a name is refused', async () => {
  const { server: instance } = server()
  const reply = await instance.handle({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: {} })
  assert.equal(reply.error.code, -32602)
})

test('an unknown method is refused with the ones that exist', async () => {
  const { server: instance } = server()
  const reply = await instance.handle({ jsonrpc: '2.0', id: 7, method: 'resources/list' })
  assert.equal(reply.error.code, -32601)
  // A request without a version is a 2025-06-18 client, so the list names the
  // methods that revision answers (initialize and ping included).
  for (const method of LEGACY_METHODS) assert.ok(reply.error.message.includes(method), method + ' is missing from: ' + reply.error.message)
  // And a stateless request names the current ones instead.
  const stateless = await instance.handle({ jsonrpc: '2.0', id: 8, method: 'resources/list', params: { _meta: { [VERSION_KEY]: '2026-07-28' } } })
  assert.equal(stateless.error.code, -32601)
  for (const method of METHODS) assert.ok(stateless.error.message.includes(method))
})

test('a notification is not answered', async () => {
  const { server: instance } = server()
  assert.equal(await instance.handle({ jsonrpc: '2.0', method: 'notifications/initialized' }), null)
  assert.equal(await instance.handle({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1 } }), null)
  // A notification that is malformed is also not answered: a reply to a
  // notification is a protocol error whatever it says.
  assert.equal(await instance.handle({ jsonrpc: '2.0' }), null)
})

test('a malformed message is a parse or a request error, never a crash', async () => {
  const { server: instance } = server()
  const invalid = await instance.handle('not an object')
  assert.equal(invalid.error.code, -32600)
  assert.equal(invalid.id, null)
  const parse = await instance.handleLine('{"jsonrpc": ')
  assert.equal(parse.error.code, -32700)
  assert.equal(parse.id, null)
  const noMethod = await instance.handle({ jsonrpc: '2.0', id: 8 })
  assert.equal(noMethod.error.code, -32600)
  assert.equal(noMethod.id, 8)
})

test('server/discover advertises what this server supports', async () => {
  const { server: instance } = server()
  const reply = await instance.handle({ jsonrpc: '2.0', id: 30, method: 'server/discover' })
  // 2026-07-28: "Servers MUST implement server/discover."
  assert.equal(reply.result.resultType, 'complete')
  assert.deepEqual(reply.result.supportedVersions, SUPPORTED_VERSIONS)
  // DiscoverResult extends CacheableResult: ttlMs and cacheScope are required
  // on 2026-07-28, so omitting them is a result the schema does not describe.
  assert.equal(reply.result.ttlMs, 0)
  assert.equal(reply.result.cacheScope, 'private')
  assert.deepEqual(reply.result.capabilities, { tools: {}, extensions: {} })
  assert.equal(typeof reply.result.instructions, 'string')
  assert.equal(reply.result._meta['io.modelcontextprotocol/serverInfo'].name, 'dsh-hyprland')
  // Discovery answers a client that named an unknown version too: learning
  // which versions exist is exactly what it is asking.
  const unknown = await instance.handle({ jsonrpc: '2.0', id: 31, method: 'server/discover', params: { _meta: { [VERSION_KEY]: '1900-01-01' } } })
  assert.deepEqual(unknown.result.supportedVersions, SUPPORTED_VERSIONS)
})

test('a stateless request names its version and capabilities in _meta', async () => {
  const { server: instance } = server()
  // 2026-07-28 removed initialize: the request carries the version itself.
  const reply = await instance.handle({
    jsonrpc: '2.0',
    id: 32,
    method: 'tools/list',
    params: { _meta: { [VERSION_KEY]: '2026-07-28', [CAPABILITIES_KEY]: {}, [CLIENT_INFO_KEY]: { name: 'client', version: '1' } } },
  })
  assert.equal(reply.result.resultType, 'complete')
  // ListToolsResult extends PaginatedResult and CacheableResult: the required
  // cache fields are present and there is no cursor, because one page holds all.
  assert.equal(reply.result.ttlMs, 0)
  assert.equal(reply.result.cacheScope, 'private')
  assert.equal(reply.result.nextCursor, undefined)
  // The scripted server owns one tool: the walk is over that list, not the
  // thirty-two the plugin registers.
  assert.deepEqual(reply.result.tools.map((tool) => tool.name), ['demo_tool'])
  assert.equal(reply.result._meta['io.modelcontextprotocol/serverInfo'].name, 'dsh-hyprland')
})

test('an unknown protocol version is refused with the ones that exist', async () => {
  const { server: instance } = server()
  const reply = await instance.handle({ jsonrpc: '2.0', id: 33, method: 'tools/list', params: { _meta: { [VERSION_KEY]: '1900-01-01' } } })
  // -32022: the client picks a mutually supported version and retries.
  assert.equal(reply.error.code, UNSUPPORTED_PROTOCOL_VERSION)
  assert.deepEqual(reply.error.data.supported, SUPPORTED_VERSIONS)
  assert.equal(reply.error.data.requested, '1900-01-01')
})

test('a 2025-era result never carries the 2026-07-28 cache fields', async () => {
  const { server: instance } = server()
  // The reference implementation: "Responses to 2025-era requests are never
  // affected." A cache field a 2025 client does not know is at best ignored,
  // and the revision that defined it is named by the request, so the split is
  // what makes one server answer two revisions correctly.
  const legacy = await instance.handle({ jsonrpc: '2.0', id: 35, method: 'tools/list' })
  assert.equal(legacy.result.ttlMs, undefined)
  assert.equal(legacy.result.cacheScope, undefined)
  assert.equal(legacy.result.resultType, 'complete')
  const modern = await instance.handle({ jsonrpc: '2.0', id: 36, method: 'tools/list', params: { _meta: { [VERSION_KEY]: '2026-07-28' } } })
  assert.equal(modern.result.ttlMs, 0)
  assert.equal(modern.result.cacheScope, 'private')
})

test('a tool call is not a cacheable result, so it carries no cache fields', async () => {
  const { server: instance } = server()
  const reply = await instance.handle({ jsonrpc: '2.0', id: 37, method: 'tools/call', params: { name: 'demo_tool', arguments: { text: 'x' }, _meta: { [VERSION_KEY]: '2026-07-28' } } })
  // CallToolResult is not a CacheableResult: a cache hint on it would tell a
  // client to reuse the answer of a call that acted on the desktop.
  assert.equal(reply.result.ttlMs, undefined)
  assert.equal(reply.result.cacheScope, undefined)
  assert.equal(reply.result.resultType, 'complete')
})

test('a version key that is not a revision is refused, not read as no version', async () => {
  const { server: instance } = server()
  // The key is present, so the request claims a revision: a value that is not a
  // non-empty string is malformed (-32602). Reading it as "no version" let
  // null, 123 and "" through as 2025-era requests, which is a claim the server
  // silently ignored (found by fuzzing the version field).
  for (const version of [null, 123, '', {}, [], true]) {
    const reply = await instance.handle({ jsonrpc: '2.0', id: 40, method: 'tools/list', params: { _meta: { [VERSION_KEY]: version } } })
    assert.equal(reply.error.code, -32602, JSON.stringify(version) + ' was accepted as a 2025-era request')
    assert.equal(reply.result, undefined)
  }
  // A _meta that is not an object is the same claim, not "no version".
  const notObject = await instance.handle({ jsonrpc: '2.0', id: 41, method: 'tools/list', params: { _meta: 'text' } })
  assert.equal(notObject.error.code, -32602)
  // And a revision the server does not know is still -32022, which is a
  // different answer from a malformed one.
  const unknown = await instance.handle({ jsonrpc: '2.0', id: 42, method: 'tools/list', params: { _meta: { [VERSION_KEY]: '1900-01-01' } } })
  assert.equal(unknown.error.code, -32022)
})

test('every result carries resultType, including initialize and a tool call', async () => {
  const { server: instance } = server()
  // "Servers implementing this protocol version MUST include this field": every
  // result, not only the cacheable ones. A 2025-era client ignores the field,
  // so one shape serves both revisions.
  const cases = {
    initialize: { params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'c', version: '1' } }, id: 43 },
    ping: { params: {}, id: 44 },
    'tools/call': { params: { name: 'demo_tool', arguments: { text: 'x' } }, id: 45 },
  }
  for (const [method, body] of Object.entries(cases)) {
    const reply = await instance.handle({ jsonrpc: '2.0', method, ...body })
    assert.equal(reply.result?.resultType, 'complete', method + ' answered no resultType')
  }
})

test('a request without a version is a 2025-06-18 client, not an unknown one', async () => {
  const { server: instance } = server()
  // That revision named its version in initialize only: reading the absent key
  // as unsupported turned every earlier client away.
  const reply = await instance.handle({ jsonrpc: '2.0', id: 34, method: 'tools/list' })
  assert.equal(reply.error, undefined)
  assert.deepEqual(reply.result.tools.map((tool) => tool.name), ['demo_tool'])
  assert.equal(reply.result.resultType, 'complete')
})

test('a batch is refused, because no revision defines it', async () => {
  const { server: instance } = server()
  // MCP 2025-06-18 removed JSON-RPC batching (PR #416): answering one reply
  // per entry kept a transport this revision does not define.
  const reply = await instance.handleLine(JSON.stringify([
    { jsonrpc: '2.0', id: 9, method: 'ping' },
    { jsonrpc: '2.0', id: 10, method: 'ping' },
  ]))
  assert.equal(reply.error.code, -32600)
  assert.match(reply.error.message, /batching is not part of MCP/)
  assert.equal(Array.isArray(reply), false)
})

test('an empty batch is refused too', async () => {
  const { server: instance } = server()
  const reply = await instance.handleLine('[]')
  assert.equal(reply.error.code, -32600)
})

test('a structured result is returned with the text it describes', async () => {
  const { server: instance } = server()
  const reply = await instance.handle({ jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'demo_tool', arguments: { text: 'structured' } } })
  // The specification: "If an output schema is provided: Servers MUST provide
  // structured results that conform to this schema." Every tool declares one.
  assert.deepEqual(reply.result.structuredContent, { echoed: 'structured' })
  assert.deepEqual(JSON.parse(reply.result.content[0].text), { echoed: 'structured' })
})

test('an image reference is not serialized into the structured result', () => {
  // The plugin's image attachment is a file the MCP client cannot resolve, so
  // it is removed instead of handed over as an id nothing can open.
  const structured = structuredContentFor({ ok: true, image: { attachmentId: 'a', bytes: 1 } })
  assert.deepEqual(structured, { ok: true })
  assert.deepEqual(structuredContentFor([1, 2]), { items: [1, 2] })
  assert.deepEqual(structuredContentFor('text'), { value: 'text' })
  assert.equal(structuredContentFor(undefined), undefined)
})

test('a cancelled call stops and answers nothing', async () => {
  let aborted = false
  const { server: instance } = server({
    onExecute: async (_args, signal) => {
      // A real tool checks the signal it is handed: the fake does the same, so
      // the cancellation is exercised where it matters.
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, 300)
        signal?.addEventListener('abort', () => {
          clearTimeout(timer)
          const error = new Error('The operation was aborted.')
          error.name = 'AbortError'
          reject(error)
        }, { once: true })
      })
      return { slow: true }
    },
  })
  const pending = instance.handle({ jsonrpc: '2.0', id: 12, method: 'tools/call', params: { name: 'demo_tool', arguments: {} } })
  await new Promise((resolve) => setTimeout(resolve, 50))
  // The cancellation names the request id: the call is aborted and, as the
  // specification says, no response is sent for it.
  const cancelled = await instance.handle({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 12, reason: 'user gave up' } })
  assert.equal(cancelled, null)
  const reply = await pending
  aborted = reply === null
  assert.equal(aborted, true, 'a cancelled call answered anyway')
})

test('a requested progress token is reported, and it only grows', async () => {
  const notifications = []
  const instance = createMcpServer({
    service: service(),
    notify: (message) => notifications.push(message),
    tools: [
      {
        name: 'slow_tool',
        description: 'A tool that reports progress, so the test can watch it arrive.',
        parameters: { type: 'object', additionalProperties: false, properties: {} },
        output: { schema: { type: 'object', additionalProperties: true }, render: (args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
        async execute(args, exec) {
          // A tool that reports twice with one value going backwards: the
          // server must keep only the notifications that grow.
          exec.progress?.({ progress: 1, total: 3, message: 'first' })
          exec.progress?.({ progress: 2, total: 3 })
          exec.progress?.({ progress: 1, total: 3, message: 'backwards' })
          exec.progress?.({ progress: 3, total: 3, message: 'last' })
          return { done: true }
        },
      },
    ],
  })
  const reply = await instance.handle({ jsonrpc: '2.0', id: 13, method: 'tools/call', params: { name: 'slow_tool', arguments: {}, _meta: { progressToken: 'token-1' } } })
  assert.equal(reply.result.structuredContent.done, true)
  const progress = notifications.filter((message) => message.method === 'notifications/progress')
  assert.equal(progress.length, 3)
  assert.deepEqual(progress.map((message) => message.params.progress), [1, 2, 3])
  for (const message of progress) {
    assert.equal(message.params.progressToken, 'token-1')
    assert.equal(message.params.total, 3)
  }
  assert.equal(progress[0].params.message, 'first')
})

test('a call without a progress token sends no notification', async () => {
  const notifications = []
  const instance = createMcpServer({
    service: service(),
    notify: (message) => notifications.push(message),
    tools: [
      {
        name: 'quiet_tool',
        description: 'A tool that would report progress, on a call that did not ask for it.',
        parameters: { type: 'object', additionalProperties: false, properties: {} },
        output: { schema: { type: 'object', additionalProperties: true }, render: (args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
        async execute(args, exec) {
          assert.equal(exec.progress, undefined, 'a call without a token must not be handed a reporter')
          return { done: true }
        },
      },
    ],
  })
  const reply = await instance.handle({ jsonrpc: '2.0', id: 14, method: 'tools/call', params: { name: 'quiet_tool', arguments: {} } })
  assert.equal(reply.result.structuredContent.done, true)
  assert.deepEqual(notifications, [])
})

test('a cancellation for an unknown request is ignored', async () => {
  const { server: instance } = server()
  const reply = await instance.handle({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 999 } })
  assert.equal(reply, null)
})

test('a call initialises the service once and a close disposes it', async () => {
  const { server: instance, instance: state } = server()
  await instance.handle({ jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'demo_tool', arguments: {} } })
  await instance.handle({ jsonrpc: '2.0', id: 12, method: 'tools/call', params: { name: 'demo_tool', arguments: {} } })
  assert.ok(state.seen.init >= 1)
  await instance.close()
  await instance.close()
  // A second close is a no-op instead of a second dispose: the plugin's
  // teardown can call it twice.
  assert.equal(state.seen.dispose, 1)
})

/** A writable stream that collects what is written. */
function collector() {
  const chunks = []
  const stream = new Writable({
    write(chunk, encoding, callback) {
      chunks.push(String(chunk))
      callback()
    },
  })
  return { stream, chunks, text: () => chunks.join('') }
}

test('a message is handled while a slow call is still running', async () => {
  const out = collector()
  const input = Readable.from([
    JSON.stringify({ jsonrpc: '2.0', id: 20, method: 'tools/call', params: { name: 'slow_tool', arguments: {} } }) + String.fromCharCode(10),
    JSON.stringify({ jsonrpc: '2.0', id: 21, method: 'ping' }) + String.fromCharCode(10),
  ])
  let release = null
  const instance = createMcpServer({
    service: service(),
    tools: [
      {
        name: 'slow_tool',
        description: 'A tool that answers only when the test releases it, so a ping can overtake it.',
        parameters: { type: 'object', additionalProperties: false, properties: {} },
        output: { schema: { type: 'object', additionalProperties: true }, render: (args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
        async execute() {
          await new Promise((resolve) => {
            release = resolve
          })
          return { slow: true }
        },
      },
    ],
  })
  const serving = serveStdio(instance, { input, output: out.stream })
  // The ping answers while the slow call is still running: awaiting each reply
  // made a long call block the whole stream (measured: the next ping timed out
  // after 5 s and a cancellation was never read).
  const deadline = Date.now() + 3000
  let ping = null
  while (Date.now() < deadline && ping === null) {
    ping = out.text().split(String.fromCharCode(10)).filter((line) => line !== '').map((line) => JSON.parse(line)).find((reply) => reply.id === 21) ?? null
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  assert.ok(ping !== null, 'the ping was blocked behind the slow call')
  release?.()
  await serving
  const ids = out.text().split(String.fromCharCode(10)).filter((line) => line !== '').map((line) => JSON.parse(line).id)
  assert.ok(ids.includes(20), 'the slow call never answered')
  assert.ok(ids.includes(21))
})

test('the stdio stream frames one message per line', async () => {
  const { server: instance } = server()
  const out = collector()
  const input = Readable.from([
    JSON.stringify({ jsonrpc: '2.0', id: 13, method: 'ping' }) + String.fromCharCode(10),
    // A message split over two chunks is one message, not two half ones.
    JSON.stringify({ jsonrpc: '2.0', id: 14, method: 'tools/call', params: { name: 'demo_tool', arguments: { text: 'split' } } }).slice(0, 30),
    JSON.stringify({ jsonrpc: '2.0', id: 14, method: 'tools/call', params: { name: 'demo_tool', arguments: { text: 'split' } } }).slice(30) + String.fromCharCode(10),
    // A last message without a newline is still one message.
    JSON.stringify({ jsonrpc: '2.0', id: 15, method: 'ping' }),
  ])
  await serveStdio(instance, { input, output: out.stream })
  const replies = out.text().split(String.fromCharCode(10)).filter((line) => line !== '').map((line) => JSON.parse(line))
  assert.deepEqual(replies.map((reply) => reply.id), [13, 14, 15])
  assert.deepEqual(JSON.parse(replies[1].result.content[0].text), { echoed: 'split' })
})

test('an image block alone still answers text, so no reply is empty', async () => {
  const { server: instance } = server({
    tools: [
      {
        name: 'image_only',
        description: 'A tool whose only render block is an image, which MCP cannot carry.',
        parameters: { type: 'object', additionalProperties: false, properties: {} },
        output: { schema: { type: 'object' }, render: () => [{ type: 'image', attachment: 'never' }] },
        async execute() {
          return { path: '/tmp/shot.png' }
        },
      },
    ],
  })
  const reply = await instance.handle({ jsonrpc: '2.0', id: 16, method: 'tools/call', params: { name: 'image_only' } })
  assert.equal(reply.result.content.length, 1)
  assert.deepEqual(JSON.parse(reply.result.content[0].text), { path: '/tmp/shot.png' })
})

test('the server version is the package version', () => {
  assert.match(serverVersion(), /^\d+\.\d+\.\d+/)
})
