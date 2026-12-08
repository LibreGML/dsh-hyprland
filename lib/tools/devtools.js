/**
 * hypr_devtools: the DevTools backend of Firefox, over its own protocol.
 *
 * This is the observation side of the browser: what the page really is and what
 * it really asked for, rather than what its accessibility tree happens to
 * expose. A capture is usable as a HAR, so the recording is as complete as the
 * DevTools Network panel's own export.
 *
 * The rich reads are the point: `network` records every request with its
 * headers, body, cookies, timings, cache state, redirect chain and initiator
 * stack, and `har` writes it as HAR 1.2. A field the backend did not report is
 * `null` and named in `unavailable`, never 0 — a zero content size is a real
 * answer and a caller must not read it as an empty body.
 * @module dsh-hyprland/tools/devtools
 */
import { Code, fail } from '../core/errors.js'
import { guard, optionalBoolean, optionalInteger, OUTPUT_SCHEMA, renderValue, toolParameters } from './helpers.js'
import { probeRdp } from '../browser/rdp.js'
import { CookieJar, describePage, normalizeHeaders, sendRequest } from '../browser/http.js'
import { launchDevtools, stopDevtools, defaultProfileDir } from '../devtools/launch.js'
import { writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'

export const ACTIONS = ['status', 'tabs', 'target', 'network', 'request', 'har', 'console', 'evaluate', 'cookies', 'replay', 'debug', 'sys', 'storage', 'clear', 'start', 'stop']

export const DESCRIPTION =
  'Read and drive the Firefox DevTools backend over its own remote protocol (RDP, port 6000): the complete ' +
  'network capture of a page AND the complete DOM with its computed styles. "status" reports whether a backend ' +
  'is reachable and what it supports; "start" launches one with its own profile (the instance in use cannot be ' +
  'made debuggable afterwards); "network" records every request — url, method, request and response headers, ' +
  'bodies, cookies, timings, sizes, cache and ServiceWorker state, redirect, initiator and stack — and "har" ' +
  'writes the recording as HAR 1.2, which any capture tool opens. A field the backend did not report is null ' +
  'and listed in unavailable, never 0. "cookies" reads the page cookie jar as the page itself sees ' +
  'it; "replay" re-sends a recorded request with the fields you override, either as raw HTTP from ' +
  'this machine or inside the page so the live session is attached.'

export const INCLUDE = ['headers', 'body', 'cookies', 'timings', 'stack']

export function createDevtoolsTool({ service }) {
  return {
    name: 'hypr_devtools',
    description: DESCRIPTION,
    parameters: toolParameters({
      action: { type: 'string', enum: ACTIONS, required: true, description: 'The operation to perform.' },
      port: { type: 'integer', description: 'The RDP port of the backend (default 6000).' },
      tab: { type: 'string', description: 'target: a tab index, or a title or URL substring (default: the first tab).' },
      profile: { type: 'string', description: 'start: the profile directory to use (default: the plugin cache).' },
      homepage: { type: 'string', description: 'start: the first page to open.' },
      mode: { type: 'string', enum: ['start', 'stop', 'dump'], description: 'network: begin recording, end it, or list what it recorded (default dump).' },
      url: { type: 'string', description: 'network: keep only requests whose URL contains this text.' },
      method: { type: 'string', description: 'network: keep only this HTTP method.' },
      status: { type: 'string', description: 'network: keep only this status, or a class such as 2xx.' },
      mime: { type: 'string', description: 'network: keep only this MIME type fragment.' },
      xhr: { type: 'boolean', description: 'network: keep only XHR/fetch requests.' },
      thirdParty: { type: 'boolean', description: 'network: keep only third-party requests.' },
      cached: { type: 'boolean', description: 'network: keep only requests answered from cache.' },
      include: { type: 'string', description: 'network: what to read per request, comma separated: headers, body, cookies, timings, stack (default all).' },
      limit: { type: 'integer', description: 'network/har/console: how many entries to return (1-5000).' },
      id: { type: 'integer', description: 'request: the resource id of one recorded request.' },
      path: { type: 'string', description: 'har: the file to write (default: the plugin cache).' },
      text: { type: 'string', description: 'evaluate: the expression to run in the page.' },
      waitMs: { type: 'integer', description: 'network: after start, wait this long for new requests before answering; debug wait-for-pause: how long to wait (0-120000).' },
      decoded: { type: 'boolean', description: 'network: include decoded bodies (default true).' },
      inPage: { type: 'boolean', description: 'replay: send inside the page (the live session and its cookies are attached, same-origin only) instead of as raw HTTP from this machine.' },
      cookie: { type: 'boolean', description: 'replay: attach the plugin session jar from hypr_http, e.g. a session cookie a login saved.' },
      insecure: { type: 'boolean', description: 'replay: accept a self-signed TLS certificate.' },
      redirect: { type: 'string', enum: ['manual', 'follow', 'error'], description: 'replay: redirect policy (default manual).' },
      maxRedirects: { type: 'integer', description: 'replay: how many redirects to follow (0-20, default 5).' },
      overwriteHeaders: { type: 'boolean', description: 'replay: replace every header with "headers" instead of merging into the recorded ones (default false).' },
      debugAction: {
        type: 'string',
        enum: ['attach', 'detach', 'interrupt', 'resume', 'sources', 'source', 'frames', 'frame', 'bindings', 'variable', 'breakpoint-set', 'breakpoint-remove', 'xhr-breakpoint-set', 'xhr-breakpoint-remove', 'pause-on-exceptions', 'event-logging', 'event-breakpoints', 'wait-for-pause'],
        description: 'debug: the debugging step. attach, then sources and source read the script; a breakpoint-set holds a location; interrupt stops the page; frames read the pause (this backend answers none — see its "unsupported").',
      },
      actor: { type: 'string', description: 'debug: the actor a step addresses (a source for source, a breakpoint for breakpoint-remove, a scope for bindings).' },
      xhrPath: { type: 'string', description: 'debug xhr-breakpoint-set: the URL a request must match; omitted means every request.' },
      line: { type: 'integer', description: 'debug: the 1-based line of a breakpoint-set.' },
      column: { type: 'integer', description: 'debug: the 0-based column of a breakpoint-set (default 0).' },
      condition: { type: 'string', description: 'debug: a breakpoint-set condition, evaluated as JavaScript.' },
      maxLines: { type: 'integer', description: 'debug: source: how many lines to list (default 400).' },
      maxBytes: { type: 'integer', description: 'debug: source: how many bytes to return (default 512 KiB).' },
      maxVariables: { type: 'integer', description: 'debug: bindings: how many variables to return (default 2000).' },
      name: { type: 'string', description: 'debug: variable: the variable name to read from a scope.' },
      enabled: { type: 'boolean', description: 'debug: event-logging and event-breakpoints: whether to turn it on.' },
      ids: { type: 'string', description: 'debug: event-breakpoints: comma separated event names to turn on.' },
      when: { type: 'string', enum: ['next', 'step', 'finish', 'pause'], description: 'debug: interrupt: where to stop (default next).' },
      scopeActor: { type: 'string', description: 'debug: bindings/variable: the scope actor from "frame".' },
      sysAction: {
        type: 'string',
        enum: ['memory', 'memory-measure', 'memory-resident', 'memory-census', 'memory-gc', 'memory-cycle', 'memory-heap-snapshot', 'memory-alloc-start', 'memory-alloc-stop', 'memory-alloc-settings', 'processes', 'workers', 'addons', 'service-workers', 'prepare-capture', 'autocomplete', 'clear-console-cache', 'image', 'css-properties', 'a11y-traits', 'a11y-tree', 'a11y-controls', 'a11y-hydrate', 'a11y-audit', 'a11y-relations', 'fonts', 'manifest', 'simulate', 'query-selector', 'supports-highlighters', 'document-element', 'resolve-url', 'compatibility', 'pick-color', 'cancel-pick-color', 'a11y-pick', 'a11y-cancel-pick', 'a11y-highlight', 'a11y-unhighlight', 'a11y-tabbing-order', 'a11y-accessible-for', 'a11y-start-audit', 'console-listen', 'console-unlisten', 'trace-start', 'trace-stop'],
        description: 'sys: what the browser is doing around the page. "memory" reports the breakdown and its shares; "processes"/"workers"/"addons" list what it runs; "prepare-capture" is the geometry of an element capture; "autocomplete" discovers a page API by prefix; "image" reads a URL back as a data URL; "css-properties" is the whole CSS database; "trace-start"/"trace-stop" write a performance profile.',
      },
      property: { type: 'string', description: 'sys css-properties: one property instead of the whole database, e.g. "color".' },
      node: { type: 'string', description: 'sys prepare-capture: the node actor to measure (this backend answers no rect for one).' },
      cursor: { type: 'integer', description: 'sys autocomplete: the position in the text (default: its length).' },
      completeText: { type: 'string', description: 'sys autocomplete: the text to complete, e.g. "document." or "window.nav".' },
      storageAction: {
        type: 'string',
        enum: ['read', 'get', 'write', 'remove', 'clear', 'databases', 'indexeddb', 'caches', 'cache', 'snapshot'],
        description: 'storage: what the page keeps. "read" lists one store (local or session); "get"/"write"/"remove"/"clear" take one key; "databases"/"indexeddb" read IndexedDB (a token a single-page app holds); "caches"/"cache" read a Service Worker cache; "snapshot" answers every store in one call. This build has NO storageActor, so the read goes through the page evaluator.',
      },
      store: { type: 'string', enum: ['local', 'session'], description: 'storage: which store (default local).' },
      key: { type: 'string', description: 'storage get/write/remove: the key.' },
      value: { type: 'string', description: 'storage write: the value, as text.' },
      database: { type: 'string', description: 'storage indexeddb: the database name from "databases".' },
      objectStore: { type: 'string', description: 'storage indexeddb: one object store instead of the store list.' },
      cacheName: { type: 'string', description: 'storage cache: the cache name from "caches".' },
      maxDim: { type: 'integer', description: 'sys image: the longest edge of the result (default 512).' },
      maxNodes: { type: 'integer', description: 'sys a11y-tree/a11y-controls: how many nodes to walk (default 2000).' },
      depth: { type: 'integer', description: 'sys a11y-tree/a11y-controls: how deep to walk (default 32).' },
      manifestUrl: { type: 'string', description: 'sys manifest: the manifest URL to fetch.' },
      base: { type: 'string', description: 'sys resolve-url: the base URL to resolve against.' },
      relative: { type: 'string', description: 'sys resolve-url: the relative URL to resolve.' },
      cssProperty: { type: 'string', description: 'sys compatibility: the CSS property name to check.' },
      cssValue: { type: 'string', description: 'sys compatibility: the CSS value to check (grid, flex, backdrop-filter).' },
      checks: { type: 'string', description: 'sys simulate: comma separated checks (CONTRAST, TEXT_LABEL, KEYBOARD); omitted means all three.' },
      selector: { type: 'string', description: 'sys query-selector: the CSS selector to match through the walker.' },
      listeners: { type: 'string', description: 'sys console-listen/console-unlisten: comma separated types (ConsoleAPI, PageError); omitted means both. NetworkActivity is refused on this build.' },
      traces: { type: 'object', additionalProperties: true, description: 'sys trace-start: the traces to record (default one DOMEvent trace).' },
      body: { type: 'string', description: 'replay: replace the recorded request body.' },
    }),
    output: { schema: OUTPUT_SCHEMA, render: renderValue },
    async execute(args, exec) {
      return guard(async () => {
        if (service.config.dryRun === true) {
          return { action: args.action, dryRun: true, note: 'a dry run answers the plan, not the desktop' }
        }
        const action = String(args.action ?? '')
        if (!ACTIONS.includes(action)) fail(Code.INVALID_ARGUMENT, 'Unknown action "' + action + '". Use ' + ACTIONS.join(', ') + '.')
        const port = optionalInteger(args.port, service.config.devtools?.port ?? 6000, 'port', 65535)
        const include = parseInclude(args.include)
        if (action === 'status') {
          const probe = await probeRdp(port, { timeoutMs: 1500 })
          if (!probe.listening) {
            return {
              action, port, listening: false, reason: probe.reason,
              hint: 'Start a debuggable instance with action:"start", or run: firefox --start-debugger-server ' + port + ' --new-instance',
            }
          }
          const client = await service.devtools({ timeoutMs: service.config.devtools?.requestTimeoutMs ?? 10000 })
          return {
            action, port, listening: true,
            applicationType: client.root?.applicationType ?? null,
            networkMonitor: client.root?.traits?.networkMonitor ?? null,
            resources: client.root?.traits?.resources ?? null,
            watching: service.devtoolsWatching ?? null,
          }
        }
        if (action === 'start') {
          if (service.config.devtools?.allowLaunch !== true) {
            fail(Code.BLOCKED, 'Starting a debuggable Firefox needs devtools.allowLaunch:true. Set it, or start one yourself with --start-debugger-server ' + port + '.')
          }
          const profileDir = String(args.profile ?? '') || defaultProfileDir(service.config.devtools?.dir ?? service.cacheDir ?? '.')
          const handle = await launchDevtools({ port, profileDir, binary: service.config.devtools?.binary ?? 'firefox', homepage: args.homepage })
          service.devtoolsHandle = handle
          return { action, port, pid: handle.pid, profileDir: handle.profileDir, argv: handle.argv, prefs: handle.prefs }
        }
        if (action === 'stop') {
          const handle = service.devtoolsHandle
          if (!handle) fail(Code.DEVTOOLS_NOT_ATTACHED, 'This plugin did not launch an instance, so there is nothing for it to stop. Close the one you started yourself.')
          const stopped = await stopDevtools(handle)
          service.devtoolsHandle = null
          return { action, ...stopped }
        }
        if (action === 'tabs') {
          const client = await service.devtools()
          const { listTabs } = await import('../browser/rdp-target.js')
          const tabs = await listTabs(client)
          return {
            action,
            count: tabs.length,
            tabs: tabs.map((tab, index) => ({
              index, title: tab.target.title, url: tab.target.url,
              descriptor: tab.descriptor.actor,
              actors: Object.fromEntries(Object.entries(tab.target.actors).filter(([key]) => key.endsWith('Actor'))),
            })),
          }
        }
        if (action === 'target') {
          const selector = args.tab ?? undefined
          const target = await service.devtoolsTarget(typeof selector === 'string' && /^\d+$/.test(selector) ? Number(selector) : selector)
          return { action, title: target.title, url: target.url, actors: Object.fromEntries(Object.entries(target.actors).filter(([key]) => key.endsWith('Actor'))) }
        }
        if (action === 'network') {
          const mode = String(args.mode ?? 'dump')
          const recorder = await service.devtoolsRecorder()
          if (mode === 'start') {
            const started = await recorder.start()
            const waitMs = optionalInteger(args.waitMs, 0, 'waitMs', 120000)
            if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs))
            return { action, mode, ...started, recorded: recorder.count }
          }
          if (mode === 'stop') return { action, mode, ...recorder.stop(), recorded: recorder.count }
          if (mode !== 'dump') fail(Code.INVALID_ARGUMENT, 'Unknown network mode "' + mode + '". Use start, stop or dump.')
          const filter = { url: args.url, method: args.method, status: args.status, mime: args.mime, xhr: args.xhr, thirdParty: args.thirdParty, cached: args.cached }
          const dump = await recorder.requests({
            filter,
            include,
            limit: optionalInteger(args.limit, service.config.devtools?.keepRequests ?? 500, 'limit', 5000),
            // "decoded": false keeps a base64 body as the backend sent it, which
            // is what a caller storing the raw bytes wants; the default decodes
            // it to text so a page body reads as the page.
            decoded: optionalBoolean(args.decoded, true),
            signal: exec.signal,
          })
          return { action, mode, port, ...dump, incomplete: recorder.incompleteCount }
        }
        if (action === 'request') {
          const id = optionalInteger(args.id, -1, 'id', Number.MAX_SAFE_INTEGER)
          if (id < 0) fail(Code.INVALID_ARGUMENT, 'request needs the id of a recorded request; "network" lists them.')
          const recorder = await service.devtoolsRecorder()
          const request = await recorder.request(id, { include, signal: exec.signal })
          return { action, request }
        }
        if (action === 'har') {
          const recorder = await service.devtoolsRecorder()
          const har = await recorder.har({ include, filter: { url: args.url, method: args.method, status: args.status, mime: args.mime } })
          const target = resolveHarPath(service, args.path)
          mkdirSync(dirname(target), { recursive: true })
          const body = JSON.stringify(har, null, 2)
          writeFileSync(target, body)
          return { action, path: target, entries: har.log.entries.length, bytes: Buffer.byteLength(body, 'utf8'), version: har.log.version }
        }
        if (action === 'console') {
          const client = await service.devtools()
          const target = await service.devtoolsTarget()
          const actor = target.actor('consoleActor')
          const reply = await client.request(
            { to: actor, type: 'getCachedMessages', messageTypes: ['ConsoleAPI', 'PageError'] },
            (packet) => packet.messages !== undefined || packet.error !== undefined,
            { signal: exec.signal },
          )
          if (reply.error !== undefined) fail(Code.DEVTOOLS_PROTOCOL, 'getCachedMessages failed: ' + String(reply.message ?? reply.error))
          const limit = optionalInteger(args.limit, 200, 'limit', 5000)
          const messages = (Array.isArray(reply.messages) ? reply.messages : []).slice(-limit).map((message) => ({
            level: String(message.level ?? message.type ?? ''),
            text: String(message.arguments?.[0]?.value ?? message.text ?? ''),
            url: message.filename ?? null,
            line: message.lineNumber ?? null,
            column: message.columnNumber ?? null,
            time: message.timeStamp ?? null,
            type: String(message.messageType ?? ''),
          }))
          return { action, count: messages.length, total: (reply.messages ?? []).length, messages }
        }
        if (action === 'evaluate') {
          if (service.config.devtools?.allowEval !== true) {
            fail(Code.NOT_SUPPORTED, 'Running page JavaScript over DevTools needs devtools.allowEval:true.')
          }
          const text = String(args.text ?? '').trim()
          if (text === '') fail(Code.INVALID_ARGUMENT, 'evaluate needs an expression in "text".')
          const client = await service.devtools()
          const target = await service.devtoolsTarget()
          const outcome = await evaluateInPage(client, target.actor('consoleActor'), text, { signal: exec.signal })
          return { action, ...outcome }
        }
        if (action === 'cookies') {
          const client = await service.devtools()
          const target = await service.devtoolsTarget()
          // document.cookie is the jar the page itself can read: an HttpOnly
          // cookie is deliberately absent, and the note says so instead of
          // reporting an empty jar as "no cookies".
          const outcome = await evaluateInPage(client, target.actor('consoleActor'), 'document.cookie', { signal: exec.signal })
          const raw = outcome.value?.type === 'string' ? String(outcome.value.value ?? '') : ''
          const cookies = []
          for (const part of raw.split(';')) {
            const at = part.indexOf('=')
            if (at < 1) continue
            cookies.push({ name: part.slice(0, at).trim(), value: part.slice(at + 1).trim() })
          }
          return {
            action,
            url: target.url,
            count: cookies.length,
            cookies,
            readable: raw,
            note: 'document.cookie omits HttpOnly cookies by design; "network" mode:"dump" reads the Set-Cookie the server sent.',
          }
        }
        if (action === 'replay') {
          const client = await service.devtools()
          const target = await service.devtoolsTarget()
          return { action, ...(await replayRequest({ service, client, target, args, exec })) }
        }
        if (action === 'storage') {
          const reader = await service.devtoolsStorage({ signal: exec.signal })
          return { action, ...(await runStorageStep(reader, args, exec)) }
        }
        if (action === 'sys') {
          const reader = await service.devtoolsSystem({ signal: exec.signal })
          const pageA11y = await service.devtoolsA11y({ signal: exec.signal })
          const pageExtra = await service.devtoolsExtra({ signal: exec.signal })
          const picker = await service.devtoolsPicker({ signal: exec.signal })
          const listener = await service.devtoolsConsoleListener({ signal: exec.signal })
          return { action, ...(await runSysStep(reader, args, exec, pageA11y, pageExtra, { devtoolsPicker: picker, devtoolsConsoleListener: listener })) }
        }
        if (action === 'debug') {
          const session = await service.debugger({ signal: exec.signal })
          return { action, ...(await runDebugStep(session, args, exec)) }
        }
        if (action === 'clear') {
          const recorder = await service.devtoolsRecorder()
          return { action, ...recorder.clear() }
        }
        fail(Code.INVALID_ARGUMENT, 'Unknown action "' + action + '".')
      })
    },
  }
}

/** The include list of a dump, from a comma separated argument. */
export function parseInclude(value) {
  if (value === undefined || value === null) return INCLUDE
  const parts = String(value).split(',').map((part) => part.trim()).filter(Boolean)
  // "none" is the way to ask for the plain fields only, because an empty string
  // would read as "not specified" and fall back to every field.
  if (parts.length === 1 && parts[0].toLowerCase() === 'none') return []
  return parts
}

/** Where a HAR is written. */
function resolveHarPath(service, wanted) {
  const given = String(wanted ?? '')
  if (given !== '') return given
  const dir = service.config.devtools?.harDir ?? join(service.config.devtools?.dir ?? service.cacheDir ?? '.', 'har')
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  return join(dir, 'capture-' + stamp + '.har')
}

/**
 * Evaluate one expression in the page and read its value back.
 *
 * `evaluateJSAsync` answers twice: the first packet carries a resultID, and the
 * value arrives later as `evaluationResult`. Returning the id alone, which the
 * public evaluate used to do, is a call that cannot answer "what is
 * document.cookie" — the value has to be awaited.
 * @param {import('../browser/rdp.js').RdpClient} client
 * @param {string} actor the consoleActor of the target
 * @param {string} text the expression
 * @param {{ signal?: AbortSignal, timeoutMs?: number }} [options]
 */
export async function evaluateInPage(client, actor, text, options = {}) {
  // Two evaluates in flight raced: the first packet of `evaluateJSAsync` carries
  // no id that ties it to the request, so each one claimed the other's answer
  // and both timed out (measured on 161). The exchange runs alone for its actor.
  const answer = typeof client.exclusive === 'function'
    ? await client.exclusive(actor, () => evaluateInPageOnce(client, actor, text, options))
    : await evaluateInPageOnce(client, actor, text, options)
  // The long string is completed OUTSIDE the per-actor queue: its `substring`
  // request goes to the longString actor, and asking for it while holding the
  // console actor's queue deadlocked the exchange (measured: the substring timed
  // out because it was waiting behind the evaluate that asked for it).
  if (answer.value?.type === 'longString' && answer.value.truncated === true) {
    const complete = await completeLongString(client, answer.grip, options)
    return { ...answer, value: complete }
  }
  return answer
}

/**
 * One evaluate, with no other request on the same actor in flight.
 * @param {import('../browser/rdp.js').RdpClient} client
 * @param {string} actor
 * @param {string} text
 * @param {{ signal?: AbortSignal, timeoutMs?: number, awaitPromise?: boolean, mapped?: Record<string, any> }} [options]
 */
async function evaluateInPageOnce(client, actor, text, options = {}) {
  const body = { to: actor, type: 'evaluateJSAsync', text }
  // An expression that answers a PROMISE (an IndexedDB open, a cache read) is
  // answered as `{state:"pending"}` without this, which is why every
  // asynchronous read came back as a pending grip instead of its value.
  if (options.awaitPromise !== false) body.awaitPromise = true
  if (typeof options.mapped === 'object' && options.mapped !== null) body.mapped = options.mapped
  const started = await client.request(
    body,
    (packet) => packet.resultID !== undefined || packet.input !== undefined || packet.error !== undefined,
    options,
  )
  if (started.error !== undefined) fail(Code.DEVTOOLS_PROTOCOL, 'evaluate failed: ' + String(started.message ?? started.error))
  const resultID = started.resultID
  let packet = started
  if (resultID !== undefined && resultID !== null) {
    // The value can arrive before this listener exists, which is why the wait
    // goes through the client's early buffer instead of a fresh subscription.
    packet = await client.waitFor(
      (candidate) =>
        candidate.type === 'evaluationResult' &&
        candidate.result !== undefined &&
        (candidate.resultID === resultID || candidate.resultID === undefined),
      options,
    )
  }
  // A long string arrives as a GRIP: `{type:"longString", actor, length, initial}`
  // with only the first 1000 characters in `initial` (measured on 161). The grip
  // is kept here and completed by the caller, outside this actor's queue.
  const value = summarizeResult(packet.result)
  return {
    grip: packet.result,
    resultID: resultID ?? null,
    input: packet.input ?? null,
    error: packet.error === undefined ? null : String(packet.message ?? packet.error),
    hasException: packet.hasException === true,
    exception: packet.exception === undefined || packet.exception === null ? null : summarizeResult(packet.exception),
    value,
  }
}

/**
 * Read a long string whole, and a grip that is not one as it came.
 *
 * The grip names a `longString` actor and its full length; the text itself is one
 * `substring` request. Without this a caller read 1000 of 200 000 characters and
 * the result looked complete (measured on 161).
 * @param {import('../browser/rdp.js').RdpClient} client
 * @param {Record<string, any>|undefined|null} result
 * @param {{ signal?: AbortSignal, timeoutMs?: number }} [options]
 */
async function completeLongString(client, result, options = {}) {
  const summary = summarizeResult(result)
  if (summary === null || summary.type !== 'longString') return summary
  const actor = String(result.actor ?? '')
  const length = Number(result.length ?? 0)
  // A string already whole needs no second request, and a grip with no actor
  // cannot be completed: reporting what arrived is better than a silent cut.
  if (actor === '' || length <= String(result.initial ?? '').length) return summary
  const reply = await client
    .request({ to: actor, type: 'substring', start: 0, end: length }, (packet) => packet.substring !== undefined || packet.error !== undefined, { timeoutMs: Math.max(5000, Number(options.timeoutMs) || 30000), signal: options.signal })
    .catch(() => null)
  const text = reply?.substring
  if (typeof text !== 'string') return summary
  return { type: 'longString', value: text, length, truncated: text.length < length }
}

/**
 * One protocol value, as a plain value a caller can read.
 *
 * A long string arrives in chunks and an object arrives as a preview or a grip,
 * so each shape is reported as what it is instead of being dropped: a caller
 * that reads only `value` got nothing for a five-kilobyte cookie header.
 * @param {Record<string, any>|undefined|null} result
 */
export function summarizeResult(result) {
  if (result === undefined || result === null) return null
  // The result of a plain expression IS the value: this backend answers
  // `{result: "v1"}` for `localStorage.getItem('t')` and
  // `{result: "{\"a\":1}"}` for a stringify (measured on 161), so a
  // primitive is read as itself. Reading `.type` of a string answered '' and
  // every primitive came back as `{type:""}` with the value lost.
  if (typeof result === 'string' || typeof result === 'number' || typeof result === 'boolean') {
    return { type: typeof result, value: result }
  }
  const type = String(result.type ?? '')
  if (type === 'longString') {
    const initial = String(result.initial ?? '')
    const length = Number(result.length ?? initial.length)
    return { type, value: initial, length, truncated: length > initial.length }
  }
  if (result.value !== undefined) return { type: type || typeof result.value, value: result.value }
  // A settled Promise carries its value in the preview: `{<state>:"fulfilled",
  // <value>:{value:"..."}}` is what this backend answers for `(async()=>…)()`
  // (measured), so the fulfilled value is read from there instead of being
  // reported as an opaque object.
  const settled = result.preview?.ownProperties?.['<value>']?.value
  if (settled !== undefined && result.preview?.ownProperties?.['<state>']?.value === 'fulfilled') {
    return { type: 'promise', settled: true, value: settled, grip: result.actor ?? null }
  }
  if (result.preview !== undefined) return { type: type || 'object', preview: result.preview, grip: result.actor ?? null }
  if (result.actor !== undefined) return { type: type || 'object', grip: result.actor }
  return { type }
}

/** Headers a replay must not copy: Node recomputes them, or they belong to the old connection. */
const HOP_HEADERS = new Set(['host', 'content-length', 'connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade'])

/**
 * Re-send one recorded request, either as raw HTTP or inside the page.
 *
 * Two ways exist because they answer different questions. Raw HTTP from this
 * machine is the byte-level replay: any header, any body, and the result is
 * exactly what the server answered. Inside the page is the session replay: the
 * live cookie jar including HttpOnly cookies, which raw HTTP cannot read, at
 * the cost of the same-origin policy.
 */
async function replayRequest(options) {
  const { service, client, target, args, exec } = options
  const id = optionalInteger(args.id, -1, 'id', Number.MAX_SAFE_INTEGER)
  let source = null
  if (id >= 0) {
    const recorder = await service.devtoolsRecorder()
    source = await recorder.request(id, { include: 'headers,body,cookies', signal: exec.signal })
  }
  const url = typeof args.url === 'string' && args.url !== '' ? args.url : source?.url ?? ''
  if (url === '') fail(Code.INVALID_ARGUMENT, 'replay needs a recorded request ("id") or a "url".')
  const method = String(args.method ?? source?.method ?? 'GET').toUpperCase()
  const recorded = []
  for (const header of source?.requestHeaders ?? []) {
    const name = String(header?.name ?? '')
    if (name === '' || HOP_HEADERS.has(name.toLowerCase())) continue
    recorded.push([name, String(header?.value ?? '')])
  }
  const given = normalizeHeaders(args.headers)
  const headers = {}
  if (args.overwriteHeaders !== true) for (const [name, value] of recorded) headers[name] = value
  for (const [name, value] of Object.entries(given)) headers[name] = value
  const body = typeof args.body === 'string' ? args.body : source?.requestBody ?? null
  const inPage = args.inPage === true
  if (inPage) {
    const outcome = await evaluateInPage(client, target.actor('consoleActor'), buildFetchSource({ url, method, headers, body }), {
      signal: exec.signal,
    })
    const value = outcome.value?.value ?? outcome.value?.preview ?? null
    if (outcome.hasException === true) {
      fail(Code.DEVTOOLS_PROTOCOL, 'The page could not send the replay: ' + String(outcome.exception?.value ?? 'the expression threw') + '.')
    }
    const page = value !== null && typeof value === 'object' ? value : { raw: value }
    if (page?.error !== undefined && page.error !== null) {
      fail(Code.DEVTOOLS_PROTOCOL, 'The page could not send the replay: ' + String(page.error) + '. Same-origin only; use inPage:false for another origin.')
    }
    return {
      mode: 'inPage',
      source: id >= 0 ? id : null,
      url,
      method,
      status: Number(page?.status ?? 0),
      statusText: String(page?.statusText ?? ''),
      finalUrl: String(page?.url ?? url),
      redirected: page?.redirected === true,
      bytes: Number(page?.bytes ?? 0),
      text: String(page?.text ?? ''),
      headers: Array.isArray(page?.headers) ? page.headers : [],
    }
  }
  const jar = args.cookie === true ? service.httpJar : new CookieJar()
  const response = await sendRequest({
    url,
    method,
    headers,
    body,
    timeoutMs: optionalInteger(args.timeoutMs ?? 0, service.config.devtools?.requestTimeoutMs ?? 10000, 'timeoutMs', 300000),
    redirect: args.redirect ?? 'manual',
    maxRedirects: optionalInteger(args.maxRedirects, 5, 'maxRedirects', 20),
    insecure: args.insecure === true,
    cookieJar: jar,
    signal: exec.signal,
  })
  return {
    mode: 'direct',
    source: id >= 0 ? id : null,
    url: response.url,
    method: response.method,
    status: response.status,
    statusText: response.statusText,
    finalUrl: response.finalUrl,
    bytes: response.bytes,
    digest: response.digest,
    durationMs: response.durationMs,
    headers: response.headers,
    setCookies: response.setCookies,
    redirects: response.hops,
    page: describePage(response.text),
    text: response.text.slice(0, optionalInteger(args.limit, 4000, 'limit', 200000)),
  }
}

/** The page expression that sends one request with the live session attached. */
function buildFetchSource(spec) {
  const payload = JSON.stringify({
    url: spec.url,
    method: spec.method,
    headers: spec.headers,
    body: spec.body,
  })
  return `(async () => {
  const spec = ${payload};
  try {
    const response = await fetch(spec.url, {
      method: spec.method,
      headers: spec.headers,
      body: spec.body === null ? undefined : spec.body,
      credentials: 'include',
      redirect: 'follow',
      cache: 'no-store',
    });
    const text = await response.text();
    return {
      status: response.status,
      statusText: response.statusText,
      url: response.url,
      redirected: response.redirected,
      bytes: text.length,
      text: text.slice(0, 200000),
      headers: Array.from(response.headers.entries()),
    };
  } catch (error) {
    return { error: String((error && error.message) || error) };
  }
})()`
}

/**
 * One debugging step, dispatched on `debugAction`.
 *
 * Every step answers with `supported` and, for a read this backend cannot do, the
 * reason: the frames of a pause are empty on this build, so a caller reads
 * `unsupported` and the reason instead of concluding the page has no frames.
 * @param {import('../browser/rdp-debugger.js').DebuggerSession} session
 * @param {Record<string, any>} args
 * @param {{ signal?: AbortSignal }} exec
 */
export async function runDebugStep(session, args, exec = {}) {
  const step = String(args.debugAction ?? '')
  const signal = exec.signal
  const timeoutMs = optionalInteger(args.timeoutMs, 10000, 'timeoutMs', 120000)
  const base = { debugAction: step, attached: session.attached, paused: session.isPaused }
  if (step === 'attach') {
    const attached = await session.attach({ pause: args.pause === true, timeoutMs, signal })
    return { ...base, ...attached }
  }
  if (step === 'detach') return { ...base, ...(await session.detach({ timeoutMs, signal })) }
  if (step === 'interrupt') return { ...base, ...(await session.interrupt({ when: args.when ?? undefined, timeoutMs, signal })) }
  if (step === 'resume') {
    const resumed = await session.resume({ timeoutMs: Math.max(timeoutMs, 8000), frame: args.actor ?? undefined, signal })
    return { ...base, ...resumed }
  }
  if (step === 'sources') {
    const sources = await session.sources({ query: args.query ?? undefined, url: args.url ?? undefined, count: optionalInteger(args.limit, 500, 'limit', 2000), signal })
    return { ...base, ...sources }
  }
  if (step === 'source') {
    const actor = String(args.actor ?? '')
    if (actor === '') fail(Code.INVALID_ARGUMENT, 'debug source needs "actor": a source actor from "sources".')
    const source = await session.source(actor, {
      maxBytes: optionalInteger(args.maxBytes, 512 * 1024, 'maxBytes', 64 * 1024 * 1024),
      maxLines: optionalInteger(args.maxLines, 400, 'maxLines', 100000),
      timeoutMs,
      signal,
    })
    return { ...base, ...source }
  }
  if (step === 'frames') {
    const frames = await session.frames({ start: optionalInteger(args.start, 0, 'start', 100000), count: optionalInteger(args.limit, 200, 'limit', 1000), timeoutMs, signal })
    return { ...base, ...frames }
  }
  if (step === 'frame') {
    const actor = String(args.actor ?? '')
    if (actor === '') fail(Code.INVALID_ARGUMENT, 'debug frame needs "actor": a frame actor from "frames".')
    return { ...base, ...(await session.frame(actor, { timeoutMs, signal })) }
  }
  if (step === 'bindings') {
    const actor = String(args.scopeActor ?? args.actor ?? '')
    if (actor === '') fail(Code.INVALID_ARGUMENT, 'debug bindings needs "scopeActor": a scope actor from "frame".')
    return { ...base, ...(await session.bindings(actor, { maxVariables: optionalInteger(args.maxVariables, 2000, 'maxVariables', 100000), timeoutMs, signal })) }
  }
  if (step === 'variable') {
    const actor = String(args.scopeActor ?? args.actor ?? '')
    const name = String(args.name ?? '')
    if (actor === '' || name === '') fail(Code.INVALID_ARGUMENT, 'debug variable needs "scopeActor" and "name".')
    return { ...base, ...(await session.variable(actor, name, { timeoutMs, signal })) }
  }
  if (step === 'breakpoint-set') {
    const location = { sourceActor: args.sourceActor ?? args.actor, line: args.line, column: args.column }
    const breakpoint = await session.setBreakpoint(location, { condition: args.condition ?? undefined })
    return { ...base, ...breakpoint }
  }
  if (step === 'breakpoint-remove') {
    const actor = String(args.actor ?? '')
    if (actor === '') fail(Code.INVALID_ARGUMENT, 'breakpoint-remove needs "actor": the actor a breakpoint-set answered.')
    return { ...base, ...(await session.removeBreakpoint(actor, { timeoutMs, signal })) }
  }
  if (step === 'xhr-breakpoint-set') {
    return { ...base, ...(await session.setXHRBreakpoint(args.xhrPath, { method: args.method ?? undefined, timeoutMs, signal })) }
  }
  if (step === 'xhr-breakpoint-remove') {
    const actor = String(args.actor ?? '')
    if (actor === '') fail(Code.INVALID_ARGUMENT, 'xhr-breakpoint-remove needs "actor".')
    return { ...base, ...(await session.removeXHRBreakpoint(actor, { timeoutMs, signal })) }
  }
  if (step === 'pause-on-exceptions') {
    return { ...base, ...(await session.pauseOnExceptions(args.pauseOnExceptions !== false, args.ignoreCaughtExceptions === true, { timeoutMs, signal })) }
  }
  if (step === 'event-logging') {
    return { ...base, ...(await session.toggleEventLogging(args.enabled !== false, { timeoutMs, signal })) }
  }
  if (step === 'event-breakpoints') {
    if (typeof args.ids === 'string' && args.ids !== '') {
      const ids = args.ids.split(',').map((id) => id.trim()).filter(Boolean)
      return { ...base, ...(await session.setActiveEventBreakpoints(ids, { timeoutMs, signal })) }
    }
    if (args.enabled === false) return { ...base, ...(await session.setActiveEventBreakpoints([], { timeoutMs, signal })) }
    return { ...base, available: await session.availableEventBreakpoints({ timeoutMs, signal }), active: await session.activeEventBreakpoints({ timeoutMs, signal }) }
  }
  if (step === 'wait-for-pause') {
    return { ...base, ...(await session.waitForPause({ timeoutMs: optionalInteger(args.waitMs, 10000, 'waitMs', 120000), signal })) }
  }
  fail(Code.INVALID_ARGUMENT, 'Unknown debugAction "' + step + '".')
}

/**
 * One system read, dispatched on `sysAction`.
 *
 * Every step is a different actor, so the dispatch names the one it needs: a
 * caller that reads memory never attaches a debugger.
 * @param {import('../browser/rdp-system.js').SystemReader} reader
 * @param {Record<string, any>} args
 * @param {{ signal?: AbortSignal }} exec
 */
export async function runSysStep(reader, args, exec = {}, a11y = null, extra = null, deps = {}) {
  const step = String(args.sysAction ?? 'memory')
  const signal = exec.signal
  const timeoutMs = optionalInteger(args.timeoutMs, 15000, 'timeoutMs', 300000)
  const limit = optionalInteger(args.limit, 200, 'limit', 1000)
  const base = { sysAction: step }
  // 这些读各自有 reader：没有它说明调用处没传，不能假装读到。
  const need = (name) => {
    const value = deps !== null && typeof deps === 'object' ? deps[name] : undefined
    if (value !== undefined && value !== null) return value
    if (extra !== null && typeof extra === 'object' && name === 'devtoolsExtra') return extra
    fail(Code.NOT_SUPPORTED, 'This step needs the "' + name + '" reader, which the tool passes for sys reads.')
  }
  if (step === 'memory' || step === 'memory-measure') {
    await reader.memoryAttach({ timeoutMs, signal }).catch(() => null)
    return { ...base, ...(await reader.memoryMeasure({ timeoutMs, signal })) }
  }
  if (step === 'memory-resident') return { ...base, ...(await reader.memoryResident({ timeoutMs, signal })) }
  if (step === 'memory-census') return { ...base, ...(await reader.memoryCensus({ timeoutMs, signal })) }
  if (step === 'memory-gc') return { ...base, ...(await reader.memoryGC({ timeoutMs, signal })) }
  if (step === 'memory-cycle') return { ...base, ...(await reader.memoryCycleCollection({ timeoutMs, signal })) }
  if (step === 'memory-heap-snapshot') return { ...base, ...(await reader.memoryHeapSnapshot({ timeoutMs, signal })) }
  if (step === 'memory-alloc-start') return { ...base, ...(await reader.memoryStartAllocations({ timeoutMs, signal })) }
  if (step === 'memory-alloc-stop') return { ...base, ...(await reader.memoryStopAllocations({ timeoutMs, signal })) }
  if (step === 'memory-alloc-settings') return { ...base, ...(await reader.memoryAllocationsSettings({ timeoutMs, signal })) }
  if (step === 'processes') return { ...base, ...(await reader.processes({ limit, signal })) }
  if (step === 'workers') return { ...base, ...(await reader.workers({ limit, signal })) }
  if (step === 'addons') return { ...base, ...(await reader.addons({ limit, type: args.query ?? undefined, signal })) }
  if (step === 'service-workers') return { ...base, ...(await reader.serviceWorkerRegistrations({ signal })) }
  if (step === 'prepare-capture') {
    return {
      ...base,
      ...(await reader.prepareCapture({ node: args.node ?? undefined, width: args.width ?? undefined, height: args.height ?? undefined, timeoutMs, signal })),
    }
  }
  if (step === 'autocomplete') {
    const text = String(args.completeText ?? args.text ?? '')
    return { ...base, ...(await reader.autocomplete(text, { cursor: args.cursor ?? undefined, timeoutMs, signal })) }
  }
  if (step === 'clear-console-cache') return { ...base, ...(await reader.clearConsoleCache({ timeoutMs, signal })) }
  if (step === 'image') {
    return { ...base, ...(await reader.imageData(args.url, { maxDim: optionalInteger(args.maxDim, 512, 'maxDim', 4096), timeoutMs, signal })) }
  }
  if (step === 'css-properties') {
    return { ...base, ...(await reader.cssProperties({ property: args.property ?? undefined, timeoutMs, signal })) }
  }
  if (step === 'a11y-traits') return { ...base, ...(await reader.accessibilityTraits({ timeoutMs, signal })) }
  if (step === 'a11y-tree' || step === 'a11y-controls') {
    // 页面的 a11y 树是另一个 actor：hypr_a11y 读的是桌面的 AT-SPI。
    if (a11y === null) fail(Code.NOT_SUPPORTED, 'This session has no page accessibility reader.')
    const pageA11y = a11y
    await pageA11y.bootstrap({ timeoutMs, signal }).catch(() => null)
    const shape = { maxNodes: optionalInteger(args.maxNodes, 2000, 'maxNodes', 20000), depth: optionalInteger(args.depth, 32, 'depth', 64), timeoutMs, signal }
    return { ...base, ...(step === 'a11y-controls' ? await pageA11y.controls(shape) : await pageA11y.tree(shape)) }
  }
  if (step === 'a11y-hydrate') {
    if (a11y === null) fail(Code.NOT_SUPPORTED, 'This session has no page accessibility reader.')
    const pageA11y = a11y
    await pageA11y.bootstrap({ timeoutMs, signal }).catch(() => null)
    const actor = String(args.actor ?? '')
    if (actor === '') fail(Code.INVALID_ARGUMENT, 'a11y-hydrate needs "actor" from a11y-tree.')
    return { ...base, ...(await pageA11y.hydrate(actor, { timeoutMs, signal })) }
  }
  if (step === 'a11y-audit') {
    if (a11y === null) fail(Code.NOT_SUPPORTED, 'This session has no page accessibility reader.')
    const pageA11y = a11y
    await pageA11y.bootstrap({ timeoutMs, signal }).catch(() => null)
    const actor = String(args.actor ?? '')
    if (actor === '') fail(Code.INVALID_ARGUMENT, 'a11y-audit needs "actor" from a11y-tree.')
    return { ...base, ...(await pageA11y.audit(actor, { timeoutMs, signal })) }
  }
  if (step === 'a11y-relations') {
    if (a11y === null) fail(Code.NOT_SUPPORTED, 'This session has no page accessibility reader.')
    const pageA11y = a11y
    await pageA11y.bootstrap({ timeoutMs, signal }).catch(() => null)
    const actor = String(args.actor ?? '')
    if (actor === '') fail(Code.INVALID_ARGUMENT, 'a11y-relations needs "actor" from a11y-tree.')
    return { ...base, ...(await pageA11y.relations(actor, { timeoutMs, signal })) }
  }
  if (step === 'fonts') {
    const extra = need('devtoolsExtra')
    return { ...base, ...(await extra.fonts(args.actor ?? undefined, { timeoutMs, signal })) }
  }
  if (step === 'resolve-url') {
    const extra = need('devtoolsExtra')
    const from = String(args.base ?? '')
    const relative = String(args.relative ?? '')
    if (from === '' || relative === '') fail(Code.INVALID_ARGUMENT, 'resolve-url needs "base" and "relative".')
    return { ...base, ...(await extra.resolveRelativeURL(from, relative, { timeoutMs, signal })) }
  }
  if (step === 'compatibility') {
    const extra = need('devtoolsExtra')
    return { ...base, ...(await extra.compatibility({ type: args.cssProperty, value: args.cssValue }, { timeoutMs, signal })) }
  }
  if (step === 'pick-color') {
    const extra = need('devtoolsExtra')
    return { ...base, ...(await extra.pickColor({ timeoutMs, signal })) }
  }
  if (step === 'cancel-pick-color') {
    const extra = need('devtoolsExtra')
    return { ...base, ...(await extra.cancelPickColor({ timeoutMs, signal })) }
  }
  if (step === 'manifest') {
    const extra = need('devtoolsExtra')
    const url = String(args.manifestUrl ?? args.url ?? '')
    if (url === '') fail(Code.INVALID_ARGUMENT, 'manifest needs "manifestUrl".')
    return { ...base, ...(await extra.manifest(url, { timeoutMs, signal })) }
  }
  if (step === 'simulate') {
    const extra = need('devtoolsExtra')
    const types = typeof args.checks === 'string' && args.checks !== '' ? args.checks.split(',').map((s) => s.trim()).filter(Boolean) : undefined
    return { ...base, ...(await extra.simulate(types, { node: args.actor ?? undefined, timeoutMs, signal })) }
  }
  if (step === 'query-selector') {
    const extra = need('devtoolsExtra')
    const selector = String(args.selector ?? '')
    if (selector === '') fail(Code.INVALID_ARGUMENT, 'query-selector needs "selector".')
    return { ...base, ...(await extra.querySelector(undefined, selector, { timeoutMs, signal })) }
  }
  if (step === 'document-element') {
    const extra = need('devtoolsExtra')
    return { ...base, ...(await extra.documentElement(undefined, { timeoutMs, signal })) }
  }
  if (step === 'supports-highlighters') {
    const extra = need('devtoolsExtra')
    return { ...base, ...(await extra.supportsHighlighters({ timeoutMs, signal })) }
  }
  if (step.startsWith('a11y-') && step !== 'a11y-tree' && step !== 'a11y-controls' && step !== 'a11y-hydrate' && step !== 'a11y-audit' && step !== 'a11y-relations' && step !== 'a11y-traits') {
    const picker = need('devtoolsPicker')
    const actor = String(args.actor ?? '')
    if (step === 'a11y-start-audit') return { ...base, ...(await picker.startAudit({ timeoutMs, signal })) }
    if (step === 'a11y-accessible-for') return { ...base, ...(await picker.accessibleFor(actor, { timeoutMs, signal })) }
    if (step === 'a11y-highlight') return { ...base, ...(await picker.highlight(actor, { timeoutMs, signal })) }
    if (step === 'a11y-unhighlight') return { ...base, ...(await picker.unhighlight({ timeoutMs, signal })) }
    if (step === 'a11y-tabbing-order') return { ...base, ...(await picker.tabbingOrder(args.enabled !== false, { timeoutMs, signal })) }
    if (step === 'a11y-pick') return { ...base, ...(await picker.pick({ timeoutMs, signal })) }
    if (step === 'a11y-cancel-pick') return { ...base, ...(await picker.cancelPick({ timeoutMs, signal })) }
  }
  if (step === 'console-listen' || step === 'console-unlisten') {
    const listener = need('devtoolsConsoleListener')
    const types = typeof args.listeners === 'string' && args.listeners !== '' ? args.listeners.split(',').map((s) => s.trim()).filter(Boolean) : undefined
    return { ...base, ...(step === 'console-listen' ? await listener.start(types, { signal }) : await listener.stop(types, { signal })) }
  }
  if (step === 'trace-start') return { ...base, ...(await reader.startTracing({ traces: args.traces ?? undefined, timeoutMs, signal })) }
  if (step === 'trace-stop') return { ...base, ...(await reader.stopTracing({ timeoutMs, signal })) }
  fail(Code.INVALID_ARGUMENT, 'Unknown sysAction "' + step + '".')
}

/**
 * One storage step, dispatched on `storageAction`.
 *
 * A store defaults to `local`, because that is where a token is kept: a caller
 * that means the session storage names it.
 * @param {import('../browser/rdp-storage.js').StorageReader} reader
 * @param {Record<string, any>} args
 * @param {{ signal?: AbortSignal }} exec
 */
export async function runStorageStep(reader, args, exec = {}) {
  const step = String(args.storageAction ?? 'snapshot')
  const signal = exec.signal
  const timeoutMs = optionalInteger(args.timeoutMs, 15000, 'timeoutMs', 300000)
  const limit = optionalInteger(args.limit, 500, 'limit', 10000)
  const store = args.store === 'session' ? 'session' : 'local'
  const base = { storageAction: step, store }
  if (step === 'read') return { ...base, ...(await reader.read(store, { limit, timeoutMs, signal })) }
  if (step === 'get') {
    const key = String(args.key ?? '')
    if (key === '') fail(Code.INVALID_ARGUMENT, 'storage get needs a "key".')
    return { ...base, ...(await reader.get(store, key, { timeoutMs, signal })) }
  }
  if (step === 'write') {
    const key = String(args.key ?? '')
    if (key === '') fail(Code.INVALID_ARGUMENT, 'storage write needs a "key".')
    if (args.value === undefined) fail(Code.INVALID_ARGUMENT, 'storage write needs a "value".')
    return { ...base, ...(await reader.write(store, key, String(args.value), { timeoutMs, signal })) }
  }
  if (step === 'remove') {
    const key = String(args.key ?? '')
    if (key === '') fail(Code.INVALID_ARGUMENT, 'storage remove needs a "key".')
    return { ...base, ...(await reader.remove(store, key, { timeoutMs, signal })) }
  }
  if (step === 'clear') return { ...base, ...(await reader.clear(store, { timeoutMs, signal })) }
  if (step === 'databases') return { ...base, ...(await reader.databases({ timeoutMs, signal })) }
  if (step === 'indexeddb') {
    const database = String(args.database ?? '')
    if (database === '') fail(Code.INVALID_ARGUMENT, 'storage indexeddb needs a "database" from "databases".')
    return { ...base, ...(await reader.indexedDB(database, { store: args.objectStore ?? undefined, limit, timeoutMs, signal })) }
  }
  if (step === 'caches') return { ...base, ...(await reader.caches({ timeoutMs, signal })) }
  if (step === 'cache') {
    const name = String(args.cacheName ?? '')
    if (name === '') fail(Code.INVALID_ARGUMENT, 'storage cache needs a "cacheName" from "caches".')
    return { ...base, ...(await reader.cache(name, { limit, timeoutMs, signal })) }
  }
  if (step === 'snapshot') return { ...base, ...(await reader.snapshot({ limit, timeoutMs, signal })) }
  fail(Code.INVALID_ARGUMENT, 'Unknown storageAction "' + step + '".')
}
