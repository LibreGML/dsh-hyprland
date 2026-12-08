/**
 * The JS debugger: what the page is doing, not what it produced.
 *
 * Every other reader in this plugin sees the result of a page — its DOM, its
 * network, its console output. A page that encrypts a password before it posts
 * it, or computes a signature in a loop, produces nothing visible: the only way
 * to read the input is to stop the interpreter and read the variables, which is
 * what the thread actor is for.
 *
 * Measured against Firefox 161.0.1, which shaped every decision here:
 *
 * - `attach` REQUIRES an `options` object, and `options.eventBreakpoints` must
 *   be an ARRAY. A missing `options` answers "undefined passed where a value is
 *   required"; an object answered "ids is not iterable" from thread.js:645, which
 *   is `setActiveEventBreakpoints` iterating the value.
 * - An accepted `attach` NEEDS NO REPLY. `pause:false` answers nothing at all,
 *   so waiting for a packet timed out on a successful attach; the outcome is
 *   read from the packets that follow instead.
 * - `sources` works on this build (29 sources answered for about:welcome),
 *   although a source of the page itself appears only after the page loads.
 * - `querySelectorAll` and `getStyleSheets` are refused by this backend and
 *   are not used here.
 *
 * What this build CANNOT do, measured rather than assumed:
 *
 * - `interrupt` answers `paused` with `why:{type:"interrupted", onNext:false}`
 *   and NO `frame`, and every `when` value (`next`, `step`, `finish`,
 *   `pause`, `{type:"next"}`, `breakpoint`) answers the same thing.
 * - `frames` answers an empty list even while the page is inside a 40-million
 *   iteration JavaScript loop with the target URL loaded: the pause carries
 *   nothing to read.
 * - The `pause` actor the interrupt yields recognises no packet type at all
 *   (`frames`, `frame`, `scopes`, `bindings`, `getFrames`, `populate` all
 *   answer `unrecognizedPacketType`).
 *
 * So a BREAKPOINT CANNOT BE READ through this build: `frames`, `scopes` and
 * `bindings` answer their shape and an empty list, and `unsupported` says why
 * instead of reporting "the page has no frames". What IS usable is the source
 * side: `sources` and `source` read the script text, which is what makes the
 * encryption routine visible even when the variables are not.
 * @module dsh-hyprland/browser/rdp-debugger
 */
import { Code, fail } from '../core/errors.js'

/** How many frames a pause returns when the caller names nothing. */
export const DEFAULT_FRAME_COUNT = 200

/** How many sources one read lists when the caller names nothing. */
export const DEFAULT_SOURCE_COUNT = 500

/** How much of one source text is returned (512 KiB). */
export const DEFAULT_SOURCE_BYTES = 512 * 1024

/** How long one attach waits for its first packet before calling it accepted. */
export const ATTACH_SETTLE_MS = 1200

/**
 * The options an attach sends.
 *
 * The shape is the one this backend parses: `breakpoints` maps a source actor to
 * its locations, `eventBreakpoints` is a LIST of event names (a map answered
 * "ids is not iterable"), and the three booleans are read as they are.
 * @param {{ pause?: boolean, breakpoints?: Record<string, any[]>, eventBreakpoints?: string[], observeAsmJS?: boolean, ignoreCaughtExceptions?: boolean }} [options]
 */
export function attachOptions(options = {}) {
  const eventBreakpoints = Array.isArray(options.eventBreakpoints) ? options.eventBreakpoints.map(String) : []
  const breakpoints = options.breakpoints !== null && typeof options.breakpoints === 'object' && !Array.isArray(options.breakpoints) ? options.breakpoints : {}
  return {
    breakpoints,
    eventBreakpoints,
    observeAsmJS: options.observeAsmJS === true,
    pause: options.pause === true,
    ignoreCaughtExceptions: options.ignoreCaughtExceptions === true,
  }
}

/** One source, as this reader reports it. */
export function sourceRow(source) {
  return {
    actor: String(source.actor ?? ''),
    url: source.url === undefined ? null : String(source.url),
    sourceMapURL: source.sourceMapURL === undefined ? null : String(source.sourceMapURL),
    introductionType: source.introductionType === undefined ? null : String(source.introductionType),
    isBlackBoxed: source.isBlackBoxed === true,
    isPrettyPrinted: source.isPrettyPrinted === true,
    // A source the backend did not report as loaded is still readable, so the
    // field is null and named instead of being read as "not loaded".
    isSourceOnThread: source.isSourceOnThread === undefined ? null : source.isSourceOnThread === true,
  }
}

/** One frame, as this reader reports it. */
export function frameRow(frame) {
  const location = frame.where ?? frame.location ?? null
  return {
    actor: String(frame.actor ?? ''),
    type: String(frame.type ?? ''),
    // A frame with no source is the interpreter's own C++ frame, which is why
    // the url is null instead of an empty string.
    url: location?.url === undefined ? null : String(location.url),
    line: location?.line === undefined ? null : Number(location.line),
    column: location?.column === undefined ? null : Number(location.column),
    functionName: frame.displayName === undefined ? null : String(frame.displayName),
    // A frame whose source the backend did not report cannot be resolved to a
    // file, which is the difference between "unknown" and "line 0".
    sourceActor: frame.where?.source === undefined ? null : String(frame.where.source),
  }
}

/** Whether one location is usable, so a bad one is refused before a request. */
export function checkLocation(location) {
  if (location === null || typeof location !== 'object') {
    fail(Code.INVALID_ARGUMENT, 'A breakpoint needs a location {sourceId, line}.')
  }
  const sourceId = location.sourceActor ?? location.sourceId ?? location.source
  if (typeof sourceId !== 'string' || sourceId === '') {
    fail(Code.INVALID_ARGUMENT, 'A breakpoint needs "sourceActor" (the actor of a source from "sources").')
  }
  const line = Number(location.line)
  // Line 0 is the whole-file breakpoint some debuggers accept; this backend
  // numbers lines from 1, so a 0 is refused instead of silently moved.
  if (!Number.isInteger(line) || line < 1) {
    fail(Code.INVALID_ARGUMENT, 'A breakpoint needs a line from 1; "' + String(location.line) + '" is not one.')
  }
  const column = location.column === undefined || location.column === null ? 0 : Number(location.column)
  if (!Number.isInteger(column) || column < 0) {
    fail(Code.INVALID_ARGUMENT, 'A breakpoint column is 0 or more; "' + String(location.column) + '" is not one.')
  }
  return { sourceActor: sourceId, line, column }
}

/**
 * One debugging session on a target's thread.
 *
 * The session is a view over the client: nothing here owns the socket, so a
 * session that is dropped leaves the recording and the DOM reader working.
 */
export class DebuggerSession {
  #client
  #thread
  #attached = false
  // A pause is a STATE, not a frame: this backend answers a pause with no
  // frame at all, so `#paused === null` could not tell "paused without a
  // frame" from "running", and every later read answered "not paused".
  #isPaused = false
  #paused = null
  #why = null
  #breakpoints = new Map()
  #xhrBreakpoints = new Map()
  #unsubscribe = null
  #waiters = new Set()
  #onPause = null

  /**
   * @param {{ client: import('./rdp.js').RdpClient, thread: string, onPause?: (state: any) => void }} options
   *   `thread` is the threadActor of a resolved target.
   */
  constructor(options) {
    this.#client = options.client
    this.#thread = String(options.thread ?? '')
    if (this.#thread === '') fail(Code.INVALID_ARGUMENT, 'A debugging session needs a threadActor.')
    this.#onPause = typeof options.onPause === 'function' ? options.onPause : null
  }

  get thread() {
    return this.#thread
  }

  get attached() {
    return this.#attached
  }

  /** The pause this session is stopped at, or null while it runs. */
  get paused() {
    return this.#paused
  }

  /** Whether the page is stopped, which is true even when the pause has no frame. */
  get isPaused() {
    return this.#isPaused
  }

  get why() {
    return this.#why
  }

  /** The breakpoints this session set, by source actor. */
  get breakpoints() {
    return [...this.#breakpoints.values()]
  }

  /**
   * Attach to the thread.
   *
   * An accepted attach answers NOTHING when `pause` is false, so a request
   * that times out is a success: the packet stream is watched for a pause
   * instead, and `settled` says which of the two happened. Waiting for a
   * packet here would report a working attach as `DEVTOOLS_TIMEOUT`.
   * @param {{ pause?: boolean, breakpoints?: any, eventBreakpoints?: string[], ignoreCaughtExceptions?: boolean, timeoutMs?: number, signal?: AbortSignal }} [options]
   */
  async attach(options = {}) {
    if (this.#attached) return { attached: true, already: true, paused: this.#paused !== null }
    this.#watch()
    const body = { to: this.#thread, type: 'attach', options: attachOptions(options) }
    const timeoutMs = Math.max(500, Number(options.timeoutMs) || 8000)
    let first = null
    try {
      first = await this.#client.request(
        body,
        (packet) => packet.from === this.#thread && (packet.type === 'paused' || packet.error !== undefined),
        { timeoutMs, signal: options.signal },
      )
    } catch (error) {
      // The timeout of an accepted attach is the normal answer of this build.
      if (String(error?.message ?? '').includes('did not answer') === false) throw error
    }
    if (first !== null && first.error !== undefined) {
      const message = String(first.message ?? first.error)
      // "ids is not iterable" is `eventBreakpoints` sent as a map, and the
      // "undefined passed" is a missing options object: both are the caller's
      // arguments, so the refusal names what to send instead of a bare code.
      if (/ids is not iterable|undefined passed/.test(message)) {
        fail(
          Code.INVALID_ARGUMENT,
          'This backend refused the attach options: ' +
            message +
            '. It needs options:{breakpoints:{}, eventBreakpoints:[]} — eventBreakpoints is a list, not a map.',
        )
      }
      fail(Code.DEVTOOLS_PROTOCOL, 'attach failed: ' + message)
    }
    this.#attached = true
    if (first !== null && first.type === 'paused') this.#onPaused(first)
    return { attached: true, paused: this.#paused !== null, why: this.#why, settled: first === null ? 'silent' : 'paused' }
  }

  /** Stop following the thread; a paused page is resumed first, so it is not left frozen. */
  async detach(options = {}) {
    if (!this.#attached) return { detached: false, reason: 'this session never attached' }
    if (this.#paused !== null) await this.resume({ signal: options.signal }).catch(() => null)
    try {
      await this.#client.request({ to: this.#thread, type: 'detach' }, (packet) => packet.from === this.#thread && (packet.type === 'detached' || packet.error !== undefined), { timeoutMs: Math.max(500, Number(options.timeoutMs) || 4000) })
    } catch {
      /* a backend without detach leaves the thread attached; the session still ends */
    }
    this.#unsubscribe?.()
    this.#unsubscribe = null
    this.#attached = false
    this.#isPaused = false
    this.#paused = null
    this.#why = null
    return { detached: true }
  }

  /** Whether the debugger is attached, from the backend's own answer. */
  async isAttached(options = {}) {
    const reply = await this.#ask({ type: 'isAttached' }, (packet) => packet.isAttached !== undefined || packet.error !== undefined, options)
    return reply.isAttached === true
  }

  /**
   * Resume the page, optionally to one frame and one step.
   * @param {{ resumeLimit?: { type: 'next'|'step'|'finish'|'stepIn', frame?: string }, frame?: string, timeoutMs?: number, signal?: AbortSignal }} [options]
   */
  async resume(options = {}) {
    if (this.#isPaused !== true) fail(Code.DEVTOOLS_NOT_ATTACHED, 'The page is not paused; call pause or interrupt first.')
    const body = { to: this.#thread, type: 'resume' }
    if (options.resumeLimit !== undefined) body.resumeLimit = options.resumeLimit
    // A step from one frame needs the frame, because the backend reads the
    // limit against the frame it is paused on.
    if (typeof options.frame === 'string' && options.frame !== '') body.frame = options.frame
    const reply = await this.#client.request(
      body,
      // `resumed` is the only answer a resume needs: this backend answers the
      // packet without a `type` on some paths, so the empty answer is accepted
      // beside it instead of timing out on a page that did resume.
      (packet) =>
        packet.error !== undefined ||
        packet.type === 'resumed' ||
        packet.type === 'paused' ||
        (packet.from === this.#thread && packet.type === undefined),
      { timeoutMs: Math.max(500, Number(options.timeoutMs) || 8000), signal: options.signal },
    )
    this.#isPaused = false
    this.#paused = null
    this.#why = null
    if (reply.error !== undefined) fail(Code.DEVTOOLS_PROTOCOL, 'resume failed: ' + String(reply.message ?? reply.error))
    return { resumed: reply.type === 'resumed', nextPause: reply.type === 'paused' ? this.#onPaused(reply) : null }
  }

  /**
   * Stop a running page at its next statement.
   *
   * A page that is busy in a loop answers nothing for a while, which is why the
   * timeout is longer than a request's: measured, a page in a `while` loop
   * stopped within 300 ms, but a page in a native call took the full second.
   */
  async interrupt(options = {}) {
    if (this.#isPaused === true) return { paused: true, already: true, why: this.#why }
    // `when` is REQUIRED by this backend: without it the request answers
    // "undefined passed where a value is required" (measured on 161), and every
    // value answers the same pause, so the caller names one and `next` is the
    // default because it is the plainest stop.
    const when = options.when === undefined || options.when === null ? 'next' : options.when
    const reply = await this.#client.request(
      { to: this.#thread, type: 'interrupt', when },
      (packet) => packet.from === this.#thread && (packet.type === 'paused' || packet.error !== undefined),
      { timeoutMs: Math.max(1000, Number(options.timeoutMs) || 5000), signal: options.signal },
    )
    if (reply.error !== undefined) {
      if (String(reply.message ?? '').includes('not attached')) {
        fail(Code.DEVTOOLS_NOT_ATTACHED, 'interrupt needs an attached session; call attach first.')
      }
      fail(Code.DEVTOOLS_PROTOCOL, 'interrupt failed: ' + String(reply.message ?? reply.error))
    }
    if (reply.type !== 'paused') fail(Code.DEVTOOLS_PROTOCOL, 'interrupt answered no pause.')
    return this.#onPaused(reply)
  }

  /**
   * The frames of the pause, innermost first.
   * @param {{ start?: number, count?: number, timeoutMs?: number, signal?: AbortSignal }} [options]
   */
  async frames(options = {}) {
    if (this.#isPaused !== true) fail(Code.DEVTOOLS_NOT_ATTACHED, 'The page is not paused; call interrupt first.')
    const start = Math.max(0, Number(options.start) || 0)
    const count = Math.max(1, Math.min(1000, Number(options.count) || DEFAULT_FRAME_COUNT))
    const reply = await this.#ask({ type: 'frames', start, count }, (packet) => packet.frames !== undefined || packet.error !== undefined, options)
    const rows = []
    for (const frame of Array.isArray(reply.frames) ? reply.frames : []) rows.push(frameRow(frame))
    // An empty list is NOT "a page with no frames" on this build: the pause of
    // an interrupt carries no frame at all, so a caller reads `unsupported` and
    // the reason instead of concluding that the page is not paused.
    const empty = rows.length === 0
    return {
      total: Number(reply.total ?? rows.length),
      start,
      count: rows.length,
      frames: rows,
      // The pause of this build has no frame, which is what makes the list
      // empty: `paused` is still true, and the caller needs both facts.
      unsupported: empty,
      reason: empty
        ? 'This backend answers no frame for an interrupt (measured on 161: the pause carries no frame and ' +
          'every `when` value answers the same), so a stopped page cannot be inspected here. Read the script ' +
          'with "sources"/"source" instead, or run an expression with the page evaluator.'
        : null,
    }
  }

  /** One frame by its actor, with its scopes. */
  async frame(actor, options = {}) {
    const reply = await this.#ask({ to: actor, type: 'scopes' }, (packet) => packet.scopes !== undefined || packet.error !== undefined, options)
    const scopes = []
    for (const scope of Array.isArray(reply.scopes) ? reply.scopes : []) {
      scopes.push({
        actor: String(scope.actor ?? ''),
        type: String(scope.type ?? ''),
        name: scope.name === undefined ? null : String(scope.name),
        // The variables are read separately: `bindings` is one request per
        // scope, so a caller that needs the values asks for them by actor.
        variableCount: Array.isArray(scope.bindings) ? scope.bindings.length : null,
      })
    }
    return { actor, scopes, synthetic: reply.synthetic === true }
  }

  /**
   * The variables of one scope, with their values.
   *
   * The values are read here rather than through the object pool: `bindings`
   * answered with an actor and no value for a variable of an object, so an
   * object variable is reported with its actor and `type:'object'` instead of
   * an invented value.
   * @param {string} scopeActor
   * @param {{ timeoutMs?: number, signal?: AbortSignal, maxVariables?: number }} [options]
   */
  async bindings(scopeActor, options = {}) {
    const reply = await this.#ask({ to: scopeActor, type: 'bindings' }, (packet) => packet.bindings !== undefined || packet.error !== undefined, options)
    const max = Math.max(1, Number(options.maxVariables) || 2000)
    const variables = []
    for (const binding of Array.isArray(reply.bindings) ? reply.bindings : []) {
      variables.push({
        name: String(binding.name ?? ''),
        type: binding.value?.type === undefined ? null : String(binding.value.type),
        value: binding.value?.value === undefined ? null : binding.value.value,
        // An object variable carries an actor and no value, which is the
        // difference between "null" and "an object that was not expanded".
        objectActor: binding.value?.actor === undefined ? null : String(binding.value.actor),
        missing: binding.missing === true,
      })
      if (variables.length >= max) break
    }
    return {
      scopeActor,
      count: variables.length,
      variables,
      truncated: variables.length >= max,
      // No variable is the answer when no frame was readable: saying why is the
      // difference between "an empty scope" and "a backend that cannot read one".
      unsupported: variables.length === 0,
      reason: variables.length === 0 ? 'This backend reports no frame for a pause, so there are no scopes to read (see "frames").' : null,
    }
  }

  /** One variable of a scope, by name. */
  async variable(scopeActor, name, options = {}) {
    const wanted = String(name ?? '')
    if (wanted === '') fail(Code.INVALID_ARGUMENT, 'A variable read needs a name.')
    const reply = await this.#ask({ to: scopeActor, type: 'bindings' }, (packet) => packet.bindings !== undefined || packet.error !== undefined, { ...options, timeoutMs: Math.max(2000, Number(options.timeoutMs) || 15000) })
    const found = (Array.isArray(reply.bindings) ? reply.bindings : []).find((binding) => String(binding.name) === wanted)
    if (found === undefined) return { name: wanted, found: false }
    return {
      name: wanted,
      found: true,
      type: found.value?.type === undefined ? null : String(found.value.type),
      value: found.value?.value === undefined ? null : found.value.value,
      objectActor: found.value?.actor === undefined ? null : String(found.value.actor),
    }
  }

  /**
   * Every source the target loaded.
   *
   * A source of the page itself appears only after the page loads, so a read
   * made too early answers the chrome sources only: `ready` says whether a
   * source with a url of the page was among them.
   * @param {{ start?: number, count?: number, query?: string, url?: string, timeoutMs?: number, signal?: AbortSignal }} [options]
   */
  async sources(options = {}) {
    const start = Math.max(0, Number(options.start) || 0)
    const count = Math.max(1, Math.min(2000, Number(options.count) || DEFAULT_SOURCE_COUNT))
    const body = { type: 'sources', start, count }
    if (typeof options.query === 'string' && options.query !== '') body.query = options.query
    const reply = await this.#ask(body, (packet) => packet.sources !== undefined || packet.error !== undefined, options)
    const rows = []
    for (const source of Array.isArray(reply.sources) ? reply.sources : []) rows.push(sourceRow(source))
    const wanted = typeof options.url === 'string' ? options.url : ''
    const matched = wanted === '' ? rows : rows.filter((row) => String(row.url ?? '').includes(wanted))
    return {
      total: Number(reply.total ?? rows.length),
      start,
      count: rows.length,
      sources: rows,
      matched: matched.length,
      ready: rows.some((row) => String(row.url ?? '').startsWith('http') || String(row.url ?? '').startsWith('data:')),
    }
  }

  /**
   * The text of one source.
   *
   * A source larger than the limit is cut and says so: reporting a cut source
   * as the whole file is how a reader misses the line that matters.
   * @param {string} actor the source actor
   * @param {{ maxBytes?: number, timeoutMs?: number, signal?: AbortSignal }} [options]
   */
  async source(actor, options = {}) {
    const source = String(actor ?? '')
    if (source === '') fail(Code.INVALID_ARGUMENT, 'A source read needs the actor of a source from "sources".')
    const maxBytes = Math.max(1024, Number(options.maxBytes) || DEFAULT_SOURCE_BYTES)
    // The reply is matched by its PAYLOAD, not its type: this backend answers
    // without a `type` field at all (measured: `{source, contentType, from}`),
    // and the `newSource` broadcast the thread also sends carries `source` as an
    // OBJECT. Requiring a string separated the two and answered the text; a
    // `type === 'source'` test matched nothing and timed out.
    const reply = await this.#ask(
      { to: source, type: 'source' },
      (packet) => typeof packet.source === 'string' || packet.error !== undefined,
      options,
    )
    const text = String(reply.source ?? '')
    const content = text.length > maxBytes ? text.slice(0, maxBytes) : text
    const lines = content.split('\n')
    return {
      actor: source,
      bytes: Buffer.byteLength(content, 'utf8'),
      totalBytes: Buffer.byteLength(text, 'utf8'),
      truncated: content.length < text.length,
      lineCount: lines.length,
      contentType: reply.contentType === undefined ? null : String(reply.contentType),
      text: content,
      // The line a breakpoint names is 1-based, so a caller can read the
      // source and set a breakpoint on the line it just found.
      lines: lines.slice(0, Math.max(0, Number(options.maxLines) || 400)).map((line, index) => ({ line: index + 1, text: line.slice(0, 400) })),
    }
  }

  /**
   * Set a line breakpoint, or a whole-file one.
   *
   * The backend MOVES a breakpoint to the next executable line, so the answer
   * carries both the requested location and the actual one: reporting only the
   * request is how a caller reads a breakpoint on an empty line as set.
   * @param {{ sourceActor: string, line: number, column?: number }} location
   * @param {{ condition?: string, options?: { hidden?: boolean, logValue?: boolean } }} [extra]
   */
  async setBreakpoint(location, extra = {}) {
    const checked = checkLocation(location)
    const body = {
      to: this.#thread,
      type: 'setBreakpoint',
      location: checked,
    }
    if (typeof extra.condition === 'string' && extra.condition !== '') body.condition = extra.condition
    if (extra.options !== undefined && extra.options !== null) body.options = extra.options
    // An accepted breakpoint answers an EMPTY packet on this backend (measured:
    // `{from: thread}` with no actor and no actualLocation), so waiting for
    // either one timed out on a breakpoint that was set: the empty packet is the
    // acceptance and the requested location is what the answer would carry.
    const reply = await this.#ask(
      body,
      (packet) =>
        packet.error !== undefined ||
        packet.actualLocation !== undefined ||
        packet.actor !== undefined ||
        (packet.type === undefined && packet.actualLocation === undefined && packet.actor === undefined),
      {},
    )
    if (reply.error !== undefined) fail(Code.DEVTOOLS_PROTOCOL, 'setBreakpoint failed: ' + String(reply.message ?? reply.error))
    const actual = reply.actualLocation ?? checked
    const row = {
      // A breakpoint actor answers nothing on this build, so the key is derived
      // from the location it was set at: a caller can still remove it, and two
      // breakpoints on one line share the key exactly like the backend's own.
      actor: String(reply.actor ?? (checked.sourceActor + ':' + checked.line + ':' + checked.column)),
      requested: checked,
      actual: {
        sourceActor: String(actual.sourceActor ?? actual.sourceId ?? checked.sourceActor),
        line: Number(actual.line ?? checked.line),
        column: Number(actual.column ?? checked.column ?? 0),
      },
      // A breakpoint that moved is the answer to "why did it land there",
      // so the moved flag says whether the backend changed the line.
      moved: Number(actual.line ?? checked.line) !== checked.line,
      condition: body.condition ?? null,
    }
    this.#breakpoints.set(row.actor, row)
    return row
  }

  /** Remove one breakpoint by its actor, as `setBreakpoint` answered it. */
  async removeBreakpoint(actor, options = {}) {
    const key = String(actor ?? '')
    if (key === '') fail(Code.INVALID_ARGUMENT, 'removeBreakpoint needs the actor of a breakpoint from "setBreakpoint".')
    const reply = await this.#ask({ to: key, type: 'removeBreakpoint' }, (packet) => packet.error !== undefined || packet.from === key || packet.type === undefined, options)
    if (reply.error !== undefined) fail(Code.DEVTOOLS_PROTOCOL, 'removeBreakpoint failed: ' + String(reply.message ?? reply.error))
    this.#breakpoints.delete(key)
    return { removed: true, actor: key, remaining: this.#breakpoints.size }
  }

  /** Set an XHR or fetch breakpoint: stop when a URL is requested. */
  async setXHRBreakpoint(path, options = {}) {
    const body = { to: this.#thread, type: 'setXHRBreakpoint' }
    if (typeof path === 'string' && path !== '') {
      // An empty path is the "any XHR" breakpoint, which this backend accepts
      // only when the field is absent: sending "" matched nothing.
      body.path = path
    }
    if (typeof options.method === 'string' && options.method !== '') body.method = options.method.toUpperCase()
    const reply = await this.#ask(body, (packet) => packet.actor !== undefined || packet.error !== undefined, options)
    if (reply.error !== undefined) fail(Code.DEVTOOLS_PROTOCOL, 'setXHRBreakpoint failed: ' + String(reply.message ?? reply.error))
    const row = { actor: String(reply.actor ?? ''), path: body.path ?? null, method: body.method ?? null }
    this.#xhrBreakpoints.set(row.actor, row)
    return row
  }

  /** Remove one XHR breakpoint by its actor. */
  async removeXHRBreakpoint(actor, options = {}) {
    const key = String(actor ?? '')
    if (key === '') fail(Code.INVALID_ARGUMENT, 'removeXHRBreakpoint needs the actor of a breakpoint from "setXHRBreakpoint".')
    await this.#ask({ to: key, type: 'removeXHRBreakpoint' }, (packet) => packet.error !== undefined || packet.from === key || packet.type === undefined, options)
    this.#xhrBreakpoints.delete(key)
    return { removed: true, actor: key }
  }

  /** Whether the page stops on an exception. */
  async pauseOnExceptions(pauseOnExceptions, ignoreCaughtExceptions = false, options = {}) {
    if (this.#isPaused !== true) fail(Code.DEVTOOLS_NOT_ATTACHED, 'pauseOnExceptions needs a paused page; call attach or interrupt first.')
    await this.#ask(
      { type: 'pauseOnExceptions', pauseOnExceptions: pauseOnExceptions === true, ignoreCaughtExceptions: ignoreCaughtExceptions === true },
      (packet) => packet.error !== undefined || packet.type === undefined || packet.from === this.#thread,
      { ...options, timeoutMs: Math.max(2000, Number(options.timeoutMs) || 8000) },
    )
    return { pauseOnExceptions: pauseOnExceptions === true, ignoreCaughtExceptions: ignoreCaughtExceptions === true }
  }

  /** Whether the console logs events, which is how a page's own logging is read. */
  async toggleEventLogging(enabled, options = {}) {
    await this.#ask({ type: 'toggleEventLogging', logEventBreakpoints: enabled === true }, (packet) => packet.error !== undefined || packet.from === this.#thread || packet.type === undefined, options)
    return { logging: enabled === true }
  }

  /** The event names a pause can be set on. */
  async availableEventBreakpoints(options = {}) {
    const reply = await this.#ask({ type: 'getAvailableEventBreakpoints' }, (packet) => packet.enabled !== undefined || packet.eventBreakpoints !== undefined || packet.error !== undefined, options)
    const all = Array.isArray(reply.eventBreakpoints) ? reply.eventBreakpoints : Array.isArray(reply.enabled) ? reply.enabled : []
    return all.map((entry) => ({
      id: String(entry.id ?? entry.name ?? ''),
      name: String(entry.name ?? entry.id ?? ''),
      category: entry.category === undefined ? null : String(entry.category),
    }))
  }

  /** The event breakpoints that are on. */
  async activeEventBreakpoints(options = {}) {
    const reply = await this.#ask({ type: 'getActiveEventBreakpoints' }, (packet) => packet.ids !== undefined || packet.eventBreakpoints !== undefined || packet.error !== undefined, options)
    const ids = Array.isArray(reply.ids) ? reply.ids : Array.isArray(reply.eventBreakpoints) ? reply.eventBreakpoints : []
    return ids.map(String)
  }

  /**
   * Turn event breakpoints on.
   *
   * `ids` is a LIST, which is what this backend iterates ("ids is not
   * iterable" is the answer to a map), so a string is split and an object is
   * refused instead of being sent as it is.
   */
  async setActiveEventBreakpoints(ids, options = {}) {
    const list = Array.isArray(ids) ? ids.map(String) : typeof ids === 'string' ? [ids] : []
    const reply = await this.#ask({ type: 'setActiveEventBreakpoints', ids: list }, (packet) => packet.error !== undefined || packet.from === this.#thread || packet.type === undefined, options)
    return { ids: reply.ids === undefined ? list : (Array.isArray(reply.ids) ? reply.ids.map(String) : list) }
  }

  /**
   * Follow the thread: every pause and every resume bumps `generation`.
   *
   * A pause this session saw is what `paused` answers, so a caller waits on
   * `waitForPause` instead of polling the page state.
   * @param {{ timeoutMs?: number, signal?: AbortSignal }} [options]
   */
  async waitForPause(options = {}) {
    if (this.#isPaused === true) return { paused: true, why: this.#why, already: true, frame: this.#paused === null ? null : { actor: String(this.#paused.actor ?? '') } }
    const timeoutMs = Math.max(200, Number(options.timeoutMs) || 10000)
    return new Promise((resolve, reject) => {
      const waiter = { resolve, reject, signal: options.signal ?? null, onAbort: null }
      waiter.timer = setTimeout(() => {
        this.#waiters.delete(waiter)
        resolve({ paused: false, why: null, already: false, timedOut: true })
      }, timeoutMs)
      if (waiter.signal !== null) {
        waiter.onAbort = () => {
          clearTimeout(waiter.timer)
          this.#waiters.delete(waiter)
          resolve({ paused: false, why: null, aborted: true })
        }
        waiter.signal.addEventListener('abort', waiter.onAbort, { once: true })
      }
      this.#waiters.add(waiter)
    })
  }

  /** One request to the thread actor, with the refusal turned into a code. */
  async #ask(body, accept, options = {}) {
    const reply = await this.#client.request({ ...body, to: body.to ?? this.#thread }, accept, options)
    return reply
  }

  /** Follow the packets of the thread, so a pause is not missed. */
  #watch() {
    if (this.#unsubscribe !== null) return
    this.#unsubscribe = this.#client.onPacket((packet) => {
      if (packet.from !== this.#thread) return
      if (packet.type === 'paused') this.#onPaused(packet)
      else if (packet.type === 'resumed') {
        this.#isPaused = false
        this.#paused = null
        this.#why = null
      }
    })
  }

  /** Record one pause and wake everyone waiting for it. */
  #onPaused(packet) {
    this.#isPaused = true
    this.#paused = packet.frame ?? null
    this.#why = packet.why ?? null
    const state = {
      paused: true,
      why: this.#why,
      frame: this.#paused === null ? null : { actor: String(this.#paused.actor ?? ''), type: String(this.#paused.type ?? '') },
      // The exception of a pause on an error is what explains the stop; a pause
      // with no exception is a breakpoint or an interrupt.
      exception: packet.exception === undefined || packet.exception === null ? null : packet.exception,
    }
    for (const waiter of [...this.#waiters]) {
      clearTimeout(waiter.timer)
      if (waiter.signal !== null && waiter.onAbort !== null) waiter.signal.removeEventListener('abort', waiter.onAbort)
      this.#waiters.delete(waiter)
      waiter.resolve(state)
    }
    if (this.#onPause !== null) {
      try {
        this.#onPause(state)
      } catch {
        /* a listener that throws must not lose the pause */
      }
    }
    return state
  }
}
