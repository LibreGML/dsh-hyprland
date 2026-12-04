/**
 * The Firefox Remote Agent, over WebDriver BiDi.
 *
 * Firefox 161 ships a BiDi-only Remote Agent: there is no /json/version and no
 * HTTP POST /session any more. A session is created *inside* the WebSocket —
 * connect to ws://127.0.0.1:<port>/session and send session.new. Older builds
 * (and Chromium) expose the HTTP handshake instead, so both are tried and the
 * transport reports which one worked rather than assuming.
 *
 * Everything here is injectable (fetch + socket factory), so the protocol is
 * unit-tested with a fake socket instead of a browser.
 * @module dsh-hyprland/browser/transport
 */
import { Code, HyprlandError } from '../core/errors.js'

/**
 * One protocol failure.
 *
 * This used to be a plain Error, so guard() did not prefix the code and the
 * model saw "Could not start a browser session" where every other tool says
 * "BROWSER_FAILED: ...". It is a HyprlandError now, like every other failure.
 */
export function protocolError(message, code) {
  return new HyprlandError(code, message)
}


/**
 * Turn a BiDi RemoteValue into a plain value.
 *
 * BiDi does not send plain JSON: every value carries a `type`, an object is a
 * list of [key, value] pairs and an array is a list of RemoteValues. Reading
 * `result.value.url` off that shape silently yields undefined, which looks
 * exactly like "the page is empty"; this decoder is what makes the page model
 * usable.
 * @param {any} remote
 * @returns {any}
 */
export function deserialize(remote) {
  if (remote === null || remote === undefined) return null
  if (typeof remote !== 'object') return remote
  const type = remote.type
  if (type === undefined) return remote
  if (type === 'undefined') return undefined
  if (type === 'null') return null
  if (type === 'string' || type === 'number' || type === 'boolean' || type === 'bigint') return remote.value ?? null
  if (type === 'date') return remote.value ?? null
  if (type === 'node') return { sharedId: remote.sharedId ?? null }
  if (type === 'channel') return { channel: remote.value?.channel ?? null }
  if (type === 'array' || type === 'set') {
    return (remote.value ?? []).map((item) => deserialize(item))
  }
  if (type === 'object' || type === 'map') {
    const out = {}
    for (const entry of remote.value ?? []) {
      const key = Array.isArray(entry) ? deserialize(entry[0]) : null
      const value = Array.isArray(entry) ? deserialize(entry[1]) : null
      if (key === null || key === undefined) continue
      out[String(key)] = value
    }
    return out
  }
  return remote.value ?? null
}

/** Wait until a socket opens, without assuming it opens synchronously. */
function awaitOpen(socket, timeoutMs) {
  return new Promise((resolve, reject) => {
    if (socket.readyState === 1) {
      resolve()
      return
    }
    const timer = setTimeout(() => {
      reject(protocolError('The BiDi socket did not open in ' + timeoutMs + 'ms.', Code.BROWSER_TIMEOUT))
    }, timeoutMs)
    const onOpen = () => {
      clearTimeout(timer)
      resolve()
    }
    const onError = (event) => {
      clearTimeout(timer)
      reject(
        protocolError(
          'The BiDi socket failed: ' + String(event?.message ?? event?.error?.message ?? 'connection error'),
          Code.BROWSER_UNAVAILABLE,
        ),
      )
    }
    if (typeof socket.addEventListener === 'function') {
      socket.addEventListener('open', onOpen, { once: true })
      socket.addEventListener('error', onError, { once: true })
    } else {
      socket.onopen = onOpen
      socket.onerror = onError
    }
  })
}

/** One BiDi connection with request correlation. */
export class BidiTransport {
  #port
  #fetch
  #socketFactory
  #socket = null
  #sessionId = null
  #pending = new Map()
  #nextId = 0
  #listeners = new Set()
  #timeoutMs
  #mode = null

  constructor(options = {}) {
    this.#port = Number(options.port) || 9222
    this.#fetch = options.fetch ?? globalThis.fetch
    this.#socketFactory = options.socketFactory ?? ((url) => new WebSocket(url))
    this.#timeoutMs = Math.max(1000, Number(options.timeoutMs) || 15000)
  }

  get port() {
    return this.#port
  }

  get connected() {
    return this.#socket !== null && this.#sessionId !== null
  }

  get sessionId() {
    return this.#sessionId
  }

  /** Which handshake worked: "websocket" (BiDi-only builds) or "http". */
  get mode() {
    return this.#mode
  }

  /** Whether the agent answers a WebSocket handshake at all. */
  async probe(signal) {
    const url = 'ws://127.0.0.1:' + this.#port + '/session'
    let socket
    try {
      socket = this.#socketFactory(url)
      await awaitOpen(socket, 2000)
    } catch (error) {
      return {
        listening: false,
        port: this.#port,
        error: String(error?.message ?? error).slice(0, 200),
        hint:
          'Start Firefox with --remote-debugging-port=' +
          this.#port +
          ' (hypr_browser action:"enable" with confirm:true does it).',
      }
    }
    try {
      socket.close()
    } catch {
      /* already closed */
    }
    void signal
    return { listening: true, port: this.#port, endpoint: url }
  }

  /**
   * Create a session and connect.
   *
   * BiDi-only builds accept the session.new handshake over the socket; older
   * builds want an HTTP POST first. Both are attempted, so the same plugin
   * works on Firefox 140 and on Firefox 161.
   */
  async attach(options = {}) {
    if (this.connected) return this
    const wsUrl = 'ws://127.0.0.1:' + this.#port + '/session'
    let wsAttempt = null
    // Firefox allows one session at a time and keeps a slot until it notices a
    // closed socket, so a just-closed client can briefly block the next one.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      wsAttempt = await this.#attachOverSocket(wsUrl, options).catch((error) => error)
      if (wsAttempt === true) return this
      if (!/Maximum number of active sessions|session not created/i.test(String(wsAttempt?.message ?? wsAttempt))) break
      await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1)))
    }
    if (wsAttempt !== true && /Maximum number of active sessions|session not created/i.test(String(wsAttempt?.message ?? wsAttempt))) {
      throw protocolError(
        'Another WebDriver BiDi session already holds the agent on 127.0.0.1:' +
          this.#port +
          ' (Firefox allows one at a time). Close it, or run hypr_browser action:"enable" with confirm:true to restart Firefox and clear it.',
        Code.BROWSER_BUSY,
      )
    }
    if (wsAttempt === true) return this
    const httpAttempt = await this.#attachOverHttp(options).catch((error) => error)
    if (httpAttempt === true) return this
    const wsReason = String(wsAttempt?.message ?? wsAttempt)
    const httpReason = String(httpAttempt?.message ?? httpAttempt)
    throw protocolError(
      'Could not start a browser session on 127.0.0.1:' +
        this.#port +
        '. WebSocket: ' +
        wsReason +
        ' | HTTP: ' +
        httpReason,
      Code.BROWSER_FAILED,
    )
  }

  async #attachOverSocket(url, options) {
    const socket = this.#socketFactory(url)
    try {
      await awaitOpen(socket, this.#timeoutMs)
      this.#bind(socket)
      // unhandledPromptBehavior must be "ignore": the default is "dismiss",
      // so Firefox closed every native dialog at once and handleUserPrompt then
      // had nothing left to accept, which is why prompt always failed with
      // BROWSER_FAILED. "ignore" leaves the dialog open until the caller
      // decides, which is what action:"prompt" is for.
      const reply = await this.send(
        'session.new',
        { capabilities: { alwaysMatch: { unhandledPromptBehavior: { default: 'ignore' } } } },
        { timeoutMs: this.#timeoutMs, signal: options.signal },
      )
      const sessionId = reply?.sessionId ?? null
      if (!sessionId) throw protocolError('session.new answered without a session id.', Code.BROWSER_FAILED)
      this.#sessionId = sessionId
      this.#mode = 'websocket'
      return true
    } catch (error) {
      // A refused handshake must not keep its socket. The retry loop above
      // would otherwise leave one dead connection per attempt, and Firefox
      // counts each of them, so a busy agent gets busier the harder it tries.
      try {
        socket.close()
      } catch {
        /* best effort */
      }
      if (this.#socket === socket) {
        this.#socket = null
        this.#sessionId = null
        this.#mode = null
      }
      throw error
    }
  }

  async #attachOverHttp(options) {
    const reply = await this.#fetch('http://127.0.0.1:' + this.#port + '/session', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ capabilities: { alwaysMatch: { webSocketUrl: true } } }),
      signal: options.signal,
    }).catch((error) => {
      throw protocolError('No HTTP handshake: ' + String(error?.message ?? error), Code.BROWSER_UNAVAILABLE)
    })
    const payload = await reply.json().catch(() => ({}))
    if (!reply.ok) throw protocolError('The HTTP handshake was refused: ' + JSON.stringify(payload).slice(0, 200), Code.BROWSER_FAILED)
    const sessionId = payload.value?.sessionId ?? null
    const socketUrl = payload.value?.capabilities?.webSocketUrl ?? null
    if (!socketUrl || !sessionId) throw protocolError('The HTTP handshake returned no webSocketUrl.', Code.BROWSER_FAILED)
    const socket = this.#socketFactory(socketUrl)
    await awaitOpen(socket, this.#timeoutMs)
    this.#bind(socket)
    this.#sessionId = sessionId
    this.#mode = 'http'
    return true
  }

  #bind(socket) {
    // One socket, one set of listeners: a fallback that reuses the same object
    // would otherwise deliver every event twice.
    if (this.#socket === socket) return
    this.#socket = socket
    if (typeof socket.addEventListener === 'function') {
      socket.addEventListener('message', (event) => this.#message(String(event.data)))
      socket.addEventListener('close', () => this.#closed('The BiDi socket closed.'))
    } else {
      socket.onmessage = (event) => this.#message(String(event.data))
      socket.onclose = () => this.#closed('The BiDi socket closed.')
    }
  }

  #message(text) {
    let payload
    try {
      payload = JSON.parse(text)
    } catch {
      return
    }
    if (payload.id === undefined) {
      for (const listener of [...this.#listeners]) {
        try {
          listener(payload)
        } catch {
          /* a listener must never break the socket */
        }
      }
      return
    }
    const entry = this.#pending.get(payload.id)
    if (!entry) return
    this.#pending.delete(payload.id)
    clearTimeout(entry.timer)
    if (payload.type === 'error' || payload.error) {
      const message = String(payload.error ?? payload.message ?? 'the BiDi command failed')
      const error = protocolError(message, Code.BROWSER_FAILED)
      error.protocol = payload.error ?? null
      entry.reject(error)
      return
    }
    entry.resolve(payload.result ?? payload)
  }

  #closed(reason) {
    this.#socket = null
    this.#sessionId = null
    this.#mode = null
    for (const [, entry] of this.#pending) {
      clearTimeout(entry.timer)
      entry.reject(protocolError(reason, Code.BROWSER_UNAVAILABLE))
    }
    this.#pending.clear()
  }

  /**
   * Send one BiDi command.
   * @param {string} method e.g. "browsingContext.getTree"
   * @param {Record<string, any>} [params]
   * @param {{ timeoutMs?: number, signal?: AbortSignal }} [options]
   */
  async send(method, params = {}, options = {}) {
    if (!this.#socket) throw protocolError('The browser is not attached; call attach first.', Code.BROWSER_NOT_ATTACHED)
    this.#nextId += 1
    const id = this.#nextId
    const timeoutMs = Math.max(500, Number(options.timeoutMs) || this.#timeoutMs)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id)
        reject(protocolError(method + ' did not answer in ' + timeoutMs + 'ms.', Code.BROWSER_TIMEOUT))
      }, timeoutMs)
      const onAbort = () => {
        clearTimeout(timer)
        this.#pending.delete(id)
        const error = new Error('The operation was aborted.')
        error.name = 'AbortError'
        reject(error)
      }
      if (options.signal?.aborted) {
        onAbort()
        return
      }
      options.signal?.addEventListener('abort', onAbort, { once: true })
      this.#pending.set(id, {
        resolve: (value) => {
          options.signal?.removeEventListener('abort', onAbort)
          resolve(value)
        },
        reject: (error) => {
          options.signal?.removeEventListener('abort', onAbort)
          reject(error)
        },
        timer,
      })
      try {
        this.#socket.send(JSON.stringify({ id, method, params }))
      } catch (error) {
        clearTimeout(timer)
        this.#pending.delete(id)
        reject(protocolError('Could not write to the BiDi socket: ' + String(error?.message ?? error), Code.BROWSER_UNAVAILABLE))
      }
    })
  }

  /** Listen for BiDi events (payloads without an id). Returns an unsubscribe. */
  onEvent(listener) {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  /** Ask the agent to end the session, then close the socket. */
  /**
   * End the session, then close the socket.
   *
   * The order matters: Firefox frees its single session slot when it reads
   * `session.end`. Closing first drops that frame, the slot stays taken until
   * the agent times out, and the next client gets "Maximum number of active
   * sessions" — the busy agent this plugin then has to restart Firefox to clear.
   */
  async detach() {
    if (this.#sessionId !== null) {
      await this.send('session.end', {}, { timeoutMs: 1000 }).catch(() => null)
    }
    try {
      this.#socket?.close()
    } catch {
      /* already gone */
    }
    this.#closed('The browser session was detached.')
  }
}

/** Whether an agent answers on this port, without throwing and without a session. */
export async function probe(port = 9222, options = {}) {
  const transport = new BidiTransport({
    port,
    ...(options.socketFactory ? { socketFactory: options.socketFactory } : {}),
    ...(options.fetch ? { fetch: options.fetch } : {}),
  })
  const started = Date.now()
  const result = await transport.probe()
  return { ...result, elapsedMs: Date.now() - started }
}
