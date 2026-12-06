/**
 * The same tools over MCP, for a client that is not this plugin.
 *
 * The tool table is the one the plugin registers (lib/tools/registry.js), so a
 * tool cannot exist in one and be missing in the other. The transport is stdio
 * with one JSON-RPC message per line, which is what MCP's stdio transport is:
 * nothing is spawned, no port is opened, and no permission is needed beyond
 * running the process.
 *
 * Two revisions are spoken. **2026-07-28** is the current one and it is
 * stateless: a request names its protocol version and client capabilities in
 * `_meta`, and `server/discover` advertises what the server supports.
 * **2025-06-18** is kept for the clients that still open a session with
 * `initialize`, so a client that predates the stateless revision is not turned
 * away. A version the server does not know is refused with -32022 and the list
 * of the ones it does know, which is what the specification asks for.
 *
 * A tool that refuses a destructive control still refuses it here: the calls go
 * through the same execute() and the same guard(), so a confirmation and the
 * safety switches cannot be bypassed by speaking MCP instead of DSH.
 * @module dsh-hyprland/mcp/server
 */
import { readFileSync } from 'node:fs'
import { normalizeConfig } from '../core/config.js'
import { formatError } from '../core/errors.js'
import { HyprlandService } from '../service.js'
import { createTools } from '../tools/registry.js'

/**
 * The protocol revisions this server speaks, newest first.
 *
 * 2026-07-28 removed the `initialize` handshake (SEP-2575): a request carries
 * its version and capabilities in `_meta`, so a session that was never
 * established cannot be the thing that names them.
 */
export const SUPPORTED_VERSIONS = ['2026-07-28', '2025-11-25', '2025-06-18']

/** The revision this server answers with when it chooses one itself. */
export const PROTOCOL_VERSION = SUPPORTED_VERSIONS[0]

/** Every request method of the current revision. */
export const METHODS = ['server/discover', 'tools/list', 'tools/call']

/** Every request method of the previous revision, kept for its clients. */
export const LEGACY_METHODS = ['initialize', 'ping', 'tools/list', 'tools/call']

/** Every notification either revision sends. */
export const NOTIFICATIONS = [
  'notifications/cancelled',
  // 2026-07-28 removed the handshake, so this one only reaches a 2025-06-18
  // client; it is accepted and ignored rather than answered as unknown.
  'notifications/initialized',
]

/** The error code an unknown protocol version answers (-32022). */
export const UNSUPPORTED_PROTOCOL_VERSION = -32022

/** The error code a missing client capability answers (-32021). */
export const MISSING_REQUIRED_CLIENT_CAPABILITY = -32021

/** The key a request names its revision with (2026-07-28). */
export const VERSION_KEY = 'io.modelcontextprotocol/protocolVersion'

/** The key a request names its capabilities with (2026-07-28). */
export const CAPABILITIES_KEY = 'io.modelcontextprotocol/clientCapabilities'

/** The key a request names its client with (2026-07-28). */
export const CLIENT_INFO_KEY = 'io.modelcontextprotocol/clientInfo'

/** The key a result names its server with (2026-07-28). */
export const SERVER_INFO_KEY = 'io.modelcontextprotocol/serverInfo'

/** The server version, read from the package, or 0.0.0 when it is not there. */
export function serverVersion() {
  try {
    return JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version ?? '0.0.0'
  } catch {
    return '0.0.0'
  }
}

/** One JSON-RPC error reply. */
function rpcError(id, code, message, data) {
  return {
    jsonrpc: '2.0',
    id: id === undefined ? null : id,
    error: { code, message, ...(data === undefined ? {} : { data }) },
  }
}

/** One JSON-RPC result reply. */
function rpcResult(id, result) {
  return { jsonrpc: '2.0', id, result }
}

/**
 * A result every revision accepts.
 *
 * 2026-07-28 makes `resultType` required ("Servers implementing this protocol
 * version MUST include this field") and tells a client to treat an absent one from
 * an earlier server as "complete". Sending it to a 2025-06-18 client is harmless
 * because an unknown field is ignored, so one shape serves both revisions
 * instead of two shapes that can drift apart.
 * @param {unknown} id
 * @param {Record<string, unknown>} result
 * @param {string} version the revision the request named
 */
function resultReply(id, result, version, cacheable = false) {
  const body = { resultType: 'complete', ...result }
  // The specification asks a server to identify itself in each result's _meta
  // (SHOULD, 2026-07-28) and a 2025-era client ignores the field.
  const meta = body._meta && typeof body._meta === 'object' ? body._meta : {}
  const reply = { ...body, _meta: { ...meta, [SERVER_INFO_KEY]: { name: 'dsh-hyprland', version: serverVersion() } } }
  // tools/list and server/discover extend CacheableResult, whose ttlMs and
  // cacheScope are required on 2026-07-28, so omitting them is a result the
  // schema does not describe. The reference implementation emits ttlMs: 0 and
  // cacheScope: 'private' when a server gives no hint, and a 2025-era response
  // never carries them — which is why they are added for this revision only.
  if (cacheable && version === '2026-07-28') {
    if (reply.ttlMs === undefined) reply.ttlMs = 0
    if (reply.cacheScope === undefined) reply.cacheScope = 'private'
  }
  return rpcResult(id, reply)
}

/**
 * The structured result of one tool call, in the shape an output schema wants.
 *
 * `structuredContent` is a JSON object, so a value that is not an object is
 * wrapped rather than dropped. The plugin's own image attachment is a reference
 * to a file this server cannot hand over, so it is removed instead of being
 * serialized as an id the client cannot resolve.
 * @param {unknown} value
 * @returns {Record<string, unknown> | undefined}
 */
export function structuredContentFor(value) {
  if (value === undefined) return undefined
  let json
  try {
    json = JSON.parse(JSON.stringify(value ?? null))
  } catch {
    return undefined
  }
  if (json === null || typeof json !== 'object') return { value: json }
  if (Array.isArray(json)) return { items: json }
  if (typeof json.image === 'object' && json.image !== null) delete json.image
  return json
}

/**
 * The revision one request names, or null when it names none.
 *
 * A request without the key is a 2025-06-18 client: that revision named its
 * version in `initialize` only, so reading the key as "unsupported" would turn
 * every earlier client away.
 * @param {any} message
 * @returns {string | null}
 */
export function requestVersion(message) {
  const meta = message?.params?._meta
  if (meta === undefined) return { present: false, value: null }
  // A _meta that is present but not an object is still a claim: reading it as
  // "no version" let "_meta": "text" pass as a 2025-era request, which is a
  // claim the server silently ignored.
  if (meta === null || typeof meta !== 'object' || Array.isArray(meta)) return { present: true, value: null }
  if (!Object.hasOwn(meta, VERSION_KEY)) return { present: false, value: null }
  // The key is present, so the request claims a revision: a value that is not
  // a non-empty string is a malformed claim (-32602), not an earlier client.
  // Treating it as "no version" made "null", 123 and "" pass as 2025-06-18
  // requests, which is a claim the server silently ignored.
  const version = meta[VERSION_KEY]
  if (typeof version !== 'string' || version === '') return { present: true, value: null }
  return { present: true, value: version }
}

/**
 * Build one server.
 *
 * The service and the tool list are injectable, so every protocol decision is
 * tested against a scripted tool instead of a live desktop: a test that drives
 * Hyprland is a test that fails on a machine without it.
 * @param {{ config?: any, env?: Record<string,string>, log?: (message: string) => void, attachments?: any, service?: any, tools?: any[], llm?: any, notify?: (message: any) => void }} [options]
 */
export function createMcpServer(options = {}) {
  const config = options.config ?? normalizeConfig({})
  const env = options.env ?? process.env
  const log = options.log ?? (() => {})
  const service = options.service ?? new HyprlandService({ config, env, log, attachments: options.attachments })
  const tools = Array.isArray(options.tools) ? options.tools : createTools({ service, llm: options.llm ?? null, config })
  const byName = new Map()
  for (const tool of tools) byName.set(tool.name, tool)
  let closed = false
  // A call that is still running, keyed by its request id: the cancelled
  // notification names one of these and the work has to stop, otherwise a
  // hypr_wait that asked for 60 s keeps running after the client gave up.
  const running = new Map()
  // Where a server-originated notification is written: a long tool reports its
  // progress through notifications/progress, which is not a reply to any request
  // and therefore cannot travel back through handle(). The transport sets it
  // (serveStdio), so a server created without one does not report progress.
  let notify = typeof options.notify === 'function' ? options.notify : null

  /** The capabilities a revision declares; 2026-07-28 has no handshake to list. */
  const capabilities = { tools: {}, extensions: {} }

  /** One tool description, in the shape tools/list answers. */
  function describeTool(tool) {
    return {
      name: tool.name,
      description: tool.description,
      inputSchema: tool.parameters ?? { type: 'object', additionalProperties: false },
      ...(tool.output?.schema ? { outputSchema: tool.output.schema } : {}),
    }
  }

  /** The discovery result: versions, capabilities, identity and guidance. */
  function discoverResult() {
    return {
      supportedVersions: [...SUPPORTED_VERSIONS],
      capabilities,
      instructions:
        'These tools drive the local Hyprland desktop. Start with hypr_read, act on an element id rather than a ' +
        'coordinate, and pass confirm:true only after the user agreed to a destructive control.',
    }
  }

  /** One tool call, with the same confirmation and safety the plugin applies. */
  async function callTool(id, params, version) {
    if (!params || typeof params !== 'object') return rpcError(id, -32602, 'tools/call needs parameters.')
    if (typeof params.name !== 'string' || params.name === '') {
      return rpcError(id, -32602, 'tools/call needs a tool name.')
    }
    const tool = byName.get(params.name)
    if (!tool) {
      return rpcError(id, -32602, 'No tool named "' + params.name + '". Use ' + [...byName.keys()].join(', ') + '.')
    }
    const args = params.arguments && typeof params.arguments === 'object' ? params.arguments : {}
    const controller = new AbortController()
    // A caller that wants progress updates puts a token in the request
    // metadata; the tool reports through it, and the value must increase with
    // every notification, which the counter below guarantees.
    const token = params._meta?.progressToken
    let lastProgress = 0
    const progress =
      token === undefined || token === null || notify === null
        ? undefined
        : (next) => {
            const value = Number(next?.progress)
            if (!Number.isFinite(value) || value <= lastProgress) return
            lastProgress = value
            const paramsNext = { progressToken: token, progress: value }
            if (typeof next?.total === 'number' && Number.isFinite(next.total)) paramsNext.total = next.total
            if (typeof next?.message === 'string' && next.message !== '') paramsNext.message = next.message
            try {
              notify({ jsonrpc: '2.0', method: 'notifications/progress', params: paramsNext })
            } catch {
              /* a notification that cannot be written must not fail the call */
            }
          }
    // Registered so a notifications/cancelled for this id aborts the work.
    if (id !== undefined && id !== null) running.set(String(id), controller)
    try {
      await service.init()
      const value = await tool.execute(args, { signal: controller.signal, agent: null, ...(progress === undefined ? {} : { progress }) })
      const blocks = typeof tool.output?.render === 'function' ? tool.output.render(args, value) : [{ type: 'text', text: JSON.stringify(value) }]
      const output = []
      for (const block of Array.isArray(blocks) ? blocks : []) {
        if (!block || block.type !== 'text' || typeof block.text !== 'string') continue
        output.push({ type: 'text', text: block.text })
      }
      // An image the plugin would attach to a vision model has no MCP form: the
      // path is already in the text, and the answer is the text instead of an
      // empty content list.
      if (output.length === 0) output.push({ type: 'text', text: JSON.stringify(value) })
      // A tool that finished after its cancellation arrived still answers
      // nothing: the specification says a cancelled request gets no response.
      if (controller.signal.aborted) return null
      const structured = structuredContentFor(value)
      // "If an output schema is provided: Servers MUST provide structured
      // results that conform to this schema." Declaring outputSchema and
      // answering only text is a protocol violation, so the structured result is
      // returned beside the text block (the text is the backwards-compatible
      // copy the same section asks for).
      const result = { content: output }
      if (structured !== undefined) result.structuredContent = structured
      return resultReply(id, result, version)
    } catch (error) {
      // The specification says a receiver of a cancellation SHOULD stop the work
      // and SHOULD NOT send a response for it: an aborted call answers
      // nothing, instead of a reply the client has already stopped reading.
      if (controller.signal.aborted) return null
      // A refusal is a tool result, not a protocol failure: the client shows
      // the reason and keeps the conversation, which is what isError means.
      return resultReply(id, { content: [{ type: 'text', text: formatError(error) }], isError: true }, version)
    } finally {
      if (id !== undefined && id !== null) running.delete(String(id))
    }
  }

  /**
   * Handle one message.
   *
   * A notification (no id) answers null: replying to it is a protocol error.
   * A version the server does not know answers -32022 with the list it does
   * know, which is what a client needs to pick a mutually supported one.
   */
  async function handle(message) {
    if (!message || typeof message !== 'object' || Array.isArray(message)) {
      return rpcError(null, -32600, 'a JSON-RPC message must be an object.')
    }
    const id = message.id
    const notification = id === undefined || id === null
    if (typeof message.method !== 'string') {
      return notification ? null : rpcError(id, -32600, 'a JSON-RPC message needs a method.')
    }
    if (notification) {
      // notifications/cancelled: the referenced call stops and answers nothing.
      // A notification for an unknown or finished request is ignored, which is
      // what the specification allows (the reply may already be on its way).
      if (message.method === 'notifications/cancelled') {
        const wanted = message.params?.requestId
        const controller = wanted === undefined || wanted === null ? null : running.get(String(wanted))
        if (controller) controller.abort()
      }
      return null
    }
    const claimed = requestVersion(message)
    // A claim that is present but not a usable revision is a malformed request:
    // reading it as "no version" let null, 123 and "" through as 2025-era
    // clients, which is a claim the server silently ignored.
    if (claimed.present && claimed.value === null) {
      return rpcError(id, -32602, 'the request named a protocol version that is not a non-empty string.')
    }
    const version = claimed.value
    if (message.method === 'server/discover') {
      // Discovery is how a client learns which revisions exist, so it cannot
      // require one first, and a client that named an unknown version is still
      // answered, because that is exactly the question it is asking. The result
      // is the current revision's shape (DiscoverResult extends
      // CacheableResult, whose ttlMs and cacheScope are required), so it is
      // built for PROTOCOL_VERSION rather than for a version it may not carry.
      return resultReply(id, discoverResult(), PROTOCOL_VERSION, true)
    }
    if (version !== null && !SUPPORTED_VERSIONS.includes(version)) {
      return rpcError(id, UNSUPPORTED_PROTOCOL_VERSION, 'Unsupported protocol version', {
        supported: [...SUPPORTED_VERSIONS],
        requested: version,
      })
    }
    // A request that named no version is a 2025-era client: that revision
    // named it in initialize only, and the results it reads carry no cache
    // fields. A request that named a revision gets that revision's shape.
    if (version === null && message.method !== 'initialize' && message.method !== 'ping') {
      // fall through with version kept as null, which resultReply treats as a
      // 2025-era result
    }
    if (message.method === 'initialize') {
      // 2025-06-18 only: 2026-07-28 removed the handshake, and answering it
      // would suggest a session the current revision does not have.
      const requested = message.params?.protocolVersion
      const chosen =
        typeof requested === 'string' && SUPPORTED_VERSIONS.includes(requested) ? requested : PROTOCOL_VERSION
      // "The result MUST include a resultType field" — every result, including
      // the one a 2025-era client reads (it ignores the unknown field).
      return resultReply(id, {
        protocolVersion: chosen,
        capabilities,
        serverInfo: { name: 'dsh-hyprland', version: serverVersion() },
        instructions: discoverResult().instructions,
      }, '2025-06-18')
    }
    if (message.method === 'ping') {
      // A 2025-06-18 heartbeat; 2026-07-28 removed it, and a client that
      // still sends it gets the empty answer the old revision defined.
      return resultReply(id, {}, '2025-06-18')
    }
    if (message.method === 'tools/list') {
      return resultReply(id, { tools: [...byName.values()].map(describeTool) }, version, true)
    }
    if (message.method === 'tools/call') return callTool(id, message.params ?? {}, version)
    const known = version === null ? LEGACY_METHODS : METHODS
    return rpcError(id, -32601, 'Unknown method "' + message.method + '". This server answers ' + known.join(', ') + '.')
  }

  /**
   * Parse and handle one line of JSON-RPC.
   *
   * MCP 2025-06-18 removed JSON-RPC batching (PR #416) and 2026-07-28 did not
   * bring it back, so an array is an invalid request: answering one reply per
   * entry kept a transport neither revision defines.
   */
  async function handleLine(text) {
    let message
    try {
      message = JSON.parse(text)
    } catch (error) {
      return rpcError(null, -32700, 'the message is not JSON: ' + String(error?.message ?? error))
    }
    if (Array.isArray(message)) {
      return rpcError(null, -32600, 'JSON-RPC batching is not part of MCP: send one message per line.')
    }
    return handle(message)
  }

  return {
    service,
    tools,
    names: [...byName.keys()],
    capabilities,
    handle,
    handleLine,
    /** The transport hands over where a server-originated notification goes. */
    attachNotifier(writer) {
      notify = typeof writer === 'function' ? writer : null
    },
    async close() {
      if (closed) return
      closed = true
      await service.dispose()
    },
  }
}

/**
 * Serve one server over a line-delimited stream.
 *
 * The stream is injectable, so the transport is tested with two pairs of plain
 * streams instead of the process's own stdin and stdout.
 * @param {any} server
 * @param {{ input?: any, output?: any }} [streams]
 */
export async function serveStdio(server, streams = {}) {
  const input = streams.input ?? process.stdin
  const output = streams.output ?? process.stdout
  const newline = String.fromCharCode(10)
  let buffer = ''
  const write = (reply) => {
    if (reply === null || reply === undefined) return
    output.write(JSON.stringify(reply) + newline)
  }
  // The same writer carries the progress notifications a long tool reports.
  if (typeof server.attachNotifier === 'function') server.attachNotifier(write)
  // Every message is handled without waiting for the previous one: a stdio
  // stream carries a cancellation (and a ping) while a slow call is running,
  // and awaiting each reply made a long hypr_wait block the whole server —
  // measured: a cancelled call kept reporting progress and the next ping timed
  // out after 5 s. JSON-RPC matches a reply to its id, so the replies may be
  // written out of order.
  const inflight = new Set()
  const dispatch = (line) => {
    let task
    try {
      task = Promise.resolve(server.handleLine(line)).then(write)
    } catch (error) {
      task = Promise.resolve().then(() => write(rpcError(null, -32603, String(error?.message ?? error))))
    }
    const settled = task.catch(() => {}).then(() => inflight.delete(settled))
    inflight.add(settled)
  }
  for await (const chunk of input) {
    buffer += String(chunk)
    while (buffer.includes(newline)) {
      const index = buffer.indexOf(newline)
      const line = buffer.slice(0, index).trim()
      buffer = buffer.slice(index + 1)
      if (line === '') continue
      dispatch(line)
    }
  }
  // A final line without a newline is still one message.
  const tail = buffer.trim()
  if (tail !== '') dispatch(tail)
  // The calls that are still running finish before the stream returns, so a
  // host that closed stdin waits for its last reply.
  while (inflight.size > 0) await Promise.all([...inflight])
}
