/**
 * The Firefox Remote Debugging Protocol, which is what DevTools itself speaks.
 *
 * A harness client talks BiDi (lib/browser/transport.js) and a page is what BiDi
 * controls; the DevTools backend is a different protocol on a different port, and
 * it is the only way to read the things DevTools knows: the whole DOM with its
 * computed style, and the real network requests of a page.
 *
 * The wire format is one message per `<byteLength>:<json>` frame, which is why
 * a read can arrive split across chunks and why this module accumulates instead
 * of parsing each chunk: measured, Firefox writes the header and the body in two
 * writes for a large `getWalker` reply.
 * @module dsh-hyprland/browser/rdp
 */
import { Code, fail } from '../core/errors.js'

/** Default port; Firefox's own default for `--start-debugger-server`. */
export const DEFAULT_PORT = 6000

/** How long one request may wait for its reply. */
export const DEFAULT_TIMEOUT_MS = 10000

/**
 * Encode one message as the frame the protocol wants.
 * @param {Record<string, unknown>} message
 * @returns {string} the frame, ready to write
 */
export function pack(message) {
  const json = JSON.stringify(message)
  // The length is in bytes, not characters: a reply that carries a Chinese
  // page title measured 96 characters but 132 bytes, and writing the character
  // count made Firefox wait for 36 bytes that never came — the read then timed
  // out on a message that had already arrived.
  return Buffer.byteLength(json, 'utf8') + ':' + json
}

/**
 * One decoder over the frames of a stream.
 *
 * A frame may arrive split and several frames may arrive in one chunk, so the
 * caller feeds every chunk here and reads the messages it yields.
 */
export class FrameDecoder {
  // The buffer is BYTES, not a string: a Chinese character is three bytes and a
  // chunk boundary can fall inside one, so decoding a chunk to a string before
  // the frame is whole replaced half a character with U+FFFD and the name came
  // out as mojibake (measured: `提交订单` read as `æäº¤è®¢å•`, and 39 of 39
  // accessible names were wrong the same way). Bytes are kept and decoded once,
  // when the whole frame has arrived.
  #buffer = Buffer.alloc(0)

  /**
   * Take one chunk and yield every complete message it finished.
   * @param {string | Uint8Array} chunk
   * @returns {Array<Record<string, any>>}
   */
  push(chunk) {
    const incoming = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : Buffer.from(chunk)
    this.#buffer = this.#buffer.length === 0 ? incoming : Buffer.concat([this.#buffer, incoming])
    const messages = []
    for (;;) {
      const colon = this.#buffer.indexOf(0x3a)
      if (colon < 0) break
      const header = this.#buffer.subarray(0, colon).toString('latin1')
      if (!/^\d+$/.test(header)) {
        // A frame whose length is not a number cannot be skipped without
        // guessing, so the buffer is dropped rather than answered with
        // whatever happens to parse next.
        this.#buffer = Buffer.alloc(0)
        messages.push({ __protocolError: 'the frame header is not a length: ' + header.slice(0, 40) })
        break
      }
      const length = Number(header)
      const start = colon + 1
      // The length counts BYTES, so the frame is cut in bytes and decoded once.
      if (this.#buffer.length - start < length) break
      const frame = this.#buffer.subarray(start, start + length).toString('utf8')
      this.#buffer = this.#buffer.subarray(start + length)
      try {
        messages.push(JSON.parse(frame))
      } catch (error) {
        messages.push({ __protocolError: 'the frame is not JSON: ' + String(error?.message ?? error) })
      }
    }
    return messages
  }

  /** Whatever is still waiting for the rest of its frame, as text. */
  get pending() {
    return this.#buffer.toString('utf8')
  }

  reset() {
    this.#buffer = Buffer.alloc(0)
  }
}

/** One reply that this client will not accept. */
function protocolError(message) {
  const error = new Error(Code.DEVTOOLS_PROTOCOL + ': ' + message)
  error.code = Code.DEVTOOLS_PROTOCOL
  return error
}

/** One connection to the DevTools backend. */
export class RdpClient {
  #port
  #connect
  #timeoutMs
  #socket = null
  #decoder = new FrameDecoder()
  #waiters = []
  #listeners = new Set()
  // Packets that arrived before a waiter asked for them: a real socket hands
  // its bytes over as soon as a reader attaches, so the greeting reached
  // receive() before connect() had a waiter and every handshake timed out on a
  // backend that had already answered.
  #early = []
  #greeting = null
  #closed = null
  // One chain per actor for the requests whose answer cannot be told apart.
  // `evaluateJSAsync` is the case that forced this: two requests in flight
  // answered two `evaluationResult` packets, and the FIRST packet of a request
  // carries no id that ties it to the request (measured on 161), so two
  // concurrent evaluates each claimed the other's answer and both timed out.
  #actorChains = new Map()

  /**
   * @param {{ port?: number, timeoutMs?: number, connect?: (port: number) => any }} [options]
   *   `connect` is injectable so the wire is tested over an in-memory socket
   *   instead of a live Firefox.
   */
  constructor(options = {}) {
    this.#port = Math.max(1, Math.min(65535, Number(options.port) || DEFAULT_PORT))
    this.#timeoutMs = Math.max(200, Number(options.timeoutMs) || DEFAULT_TIMEOUT_MS)
    this.#connect = options.connect ?? null
  }

  get port() {
    return this.#port
  }

  get connected() {
    return this.#socket !== null && this.#closed === null
  }

  /** The root actor the backend announced when it accepted the connection. */
  get root() {
    return this.#greeting
  }

  /** Why the connection ended, or null while it is up. */
  get reason() {
    return this.#closed
  }

  /**
   * Open the connection and read the greeting the server writes first.
   *
   * The greeting carries the root actor name and its traits, so a caller that
   * wants to know whether this build supports network monitoring reads it here
   * rather than asking a request it cannot answer.
   */
  async connect(options = {}) {
    if (this.connected) return this.#greeting
    const port = this.#port
    this.#closed = null
    this.#decoder.reset()
    this.#early = []
    // Both branches are awaited: `cond ? await a : b` parses as
    // `(cond ? await a : b)`, so the injected branch resolved to the Promise
    // itself and every socket call failed with "socket.on is not a function".
    const socket = this.#connect === null ? await defaultConnect(port, options) : await this.#connect(port)
    this.#socket = socket
    socket.on('data', (chunk) => this.#receive(chunk))
    socket.on('error', (error) => this.#finish('the socket failed: ' + String(error?.message ?? error)))
    socket.on('close', () => this.#finish(this.#closed ?? 'the connection was closed'))
    // The backend writes its greeting as soon as it accepts the connection, so
    // it is awaited rather than requested: a bare socket that writes nothing
    // receives the root actor and its traits (measured against Firefox 161).
    const greeting = await this.#waitFor((packet) => typeof packet.from === 'string' && packet.applicationType !== undefined, options)
    this.#greeting = greeting
    return greeting
  }

  /**
   * Send one request and resolve its reply.
   *
   * RDP correlates by `from`, not by an id, so the caller names the reply it
   * wants: several replies can come from the same actor (an event and a result),
   * and taking the first would answer an action with an unrelated event.
   * @param {Record<string, any>} body the request, without `to` when it is an event subscription
   * @param {(packet: Record<string, any>) => boolean} [accept]
   * @param {{ timeoutMs?: number, signal?: AbortSignal }} [options]
   */
  async request(body, accept = null, options = {}) {
    if (!this.connected) fail(Code.DEVTOOLS_DISCONNECTED, 'The DevTools backend is not connected: ' + (this.#closed ?? 'call connect first') + '.')
    const to = body.to
    if (typeof to !== 'string' || to === '') fail(Code.INVALID_ARGUMENT, 'A request needs a "to" actor.')
    const type = body.type
    if (typeof type !== 'string' || type === '') fail(Code.INVALID_ARGUMENT, 'A request needs a "type".')
    const timeoutMs = Math.max(200, Number(options.timeoutMs) || this.#timeoutMs)
    const matches = typeof accept === 'function' ? accept : defaultAccept(to, type)
    return new Promise((resolve, reject) => {
      const waiter = { matches, resolve, reject, timer: null, signal: options.signal ?? null, onAbort: null }
      waiter.timer = setTimeout(() => {
        this.#drop(waiter)
        reject(protocolError('"' + type + '" did not answer in ' + timeoutMs + 'ms.'))
      }, timeoutMs)
      if (waiter.signal !== null) {
        const onAbort = () => {
          this.#drop(waiter)
          const error = new Error('The operation was aborted.')
          error.name = 'AbortError'
          reject(error)
        }
        waiter.onAbort = onAbort
        if (waiter.signal.aborted) {
          onAbort()
          return
        }
        waiter.signal.addEventListener('abort', onAbort, { once: true })
      }
      this.#waiters.push(waiter)
      try {
        this.#socket.write(pack(body))
      } catch (error) {
        this.#drop(waiter)
        reject(protocolError('the request could not be sent: ' + String(error?.message ?? error)))
      }
    })
  }

  /**
   * Wait for one packet that is not a reply to a request.
   *
   * `evaluateJSAsync` answers twice: the first packet carries a resultID and
   * the value arrives later as `evaluationResult`, so a caller has to wait for
   * a packet it did not ask for. The early buffer is what makes that race
   * safe: a value that arrived before this call is replayed into it.
   * @param {(packet: Record<string, any>) => boolean} matches
   * @param {{ timeoutMs?: number, signal?: AbortSignal }} [options]
   */
  waitFor(matches, options = {}) {
    if (!this.connected) fail(Code.DEVTOOLS_DISCONNECTED, 'The DevTools backend is not connected: ' + (this.#closed ?? 'call connect first') + '.')
    if (typeof matches !== 'function') fail(Code.INVALID_ARGUMENT, 'waitFor needs a predicate.')
    return this.#waitFor(matches, options)
  }

  /** Listen for every packet, replies included. Returns an unsubscribe. */
  onPacket(listener) {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  /** Close the connection; a request still waiting is rejected, never left hanging. */
  close() {
    const socket = this.#socket
    this.#socket = null
    this.#finish('the client was closed')
    try {
      socket?.end()
      socket?.destroy?.()
    } catch {
      /* already gone */
    }
  }

  #drop(waiter) {
    clearTimeout(waiter.timer)
    if (waiter.signal !== null && waiter.onAbort !== null) waiter.signal.removeEventListener('abort', waiter.onAbort)
    const index = this.#waiters.indexOf(waiter)
    if (index >= 0) this.#waiters.splice(index, 1)
  }

  #finish(reason) {
    if (this.#closed !== null) return
    this.#closed = reason
    const waiters = this.#waiters.splice(0)
    for (const waiter of waiters) {
      clearTimeout(waiter.timer)
      const error = new Error(Code.DEVTOOLS_DISCONNECTED + ': ' + reason)
      error.code = Code.DEVTOOLS_DISCONNECTED
      waiter.reject(error)
    }
  }

  #receive(chunk) {
    for (const packet of this.#decoder.push(chunk)) {
      if (packet.__protocolError) {
        this.#finish(packet.__protocolError)
        return
      }
      for (const listener of [...this.#listeners]) {
        try {
          listener(packet)
        } catch {
          /* a listener that throws must not stop the others */
        }
      }
      const waiter = this.#waiters.find((candidate) => {
        try {
          return candidate.matches(packet) === true
        } catch {
          return false
        }
      })
      if (!waiter) {
        // Nobody is waiting yet, so the packet is kept rather than dropped:
        // dropping it lost the greeting on every real connection, because the
        // backend writes it before the first request.
        this.#early.push(packet)
        if (this.#early.length > 64) this.#early.shift()
        continue
      }
      this.#drop(waiter)
      waiter.resolve(packet)
    }
  }

  /**
   * Run one exchange alone for its actor.
   *
   * The DevTools protocol has no request id: a reply is matched to its request by
   * SHAPE, and `evaluateJSAsync` answers twice with the same shape for both
   * halves. Two evaluates in flight therefore raced (measured: two
   * `evaluationResult` packets, both requests timed out at 15s). Serialising per
   * actor is what makes concurrency correct instead of merely likely.
   * @template T
   * @param {string} actor
   * @param {() => Promise<T>} body
   * @returns {Promise<T>}
   */
  async exclusive(actor, body) {
    const key = String(actor ?? '')
    const previous = this.#actorChains.get(key) ?? Promise.resolve()
    // The chain never rejects: a failed exchange must not poison the next one.
    const next = previous.then(() => body(), () => body())
    this.#actorChains.set(key, next.then(() => null, () => null))
    try {
      return await next
    } finally {
      // The chain is dropped once it is the tail, so a long session does not keep
      // one settled promise per actor it ever talked to.
      const tail = this.#actorChains.get(key)
      if (tail !== undefined) {
        const settled = await tail.then(() => true, () => true)
        if (settled === true && this.#actorChains.get(key) === tail) this.#actorChains.delete(key)
      }
    }
  }

  #waitFor(matches, options) {
    return new Promise((resolve, reject) => {
      const timeoutMs = Math.max(200, Number(options?.timeoutMs) || this.#timeoutMs)
      const waiter = { matches, resolve, reject, timer: null, signal: options?.signal ?? null, onAbort: null }
      waiter.timer = setTimeout(() => {
        this.#drop(waiter)
        reject(protocolError('the answer did not arrive in ' + timeoutMs + 'ms.'))
      }, timeoutMs)
      this.#waiters.push(waiter)
      this.#replayEarly()
    })
  }

  /** Hand the buffered packets to whoever is waiting now. */
  #replayEarly() {
    if (this.#early.length === 0 || this.#waiters.length === 0) return
    const packets = this.#early.splice(0)
    for (const packet of packets) {
      const waiter = this.#waiters.find((candidate) => {
        try {
          return candidate.matches(packet) === true
        } catch {
          return false
        }
      })
      if (!waiter) {
        this.#early.push(packet)
        continue
      }
      this.#drop(waiter)
      waiter.resolve(packet)
    }
  }
}

/**
 * The predicate a request uses when the caller gives none.
 *
 * A reply carries `from` and no `type`, so the type cannot be compared; an
 * error carries the same shape and is matched too, because a caller that asked
 * and got a refusal must see the refusal instead of timing out.
 */
function defaultAccept(to, type) {
  return (packet) => packet.from === to && (packet.error !== undefined || packet.type === undefined)
}

/** Open a real socket to the backend. */
async function defaultConnect(port, options) {
  const net = await import('node:net')
  const host = options?.host ?? '127.0.0.1'
  return new Promise((resolve, reject) => {
    const socket = net.connect({ port, host })
    const timer = setTimeout(() => {
      socket.destroy()
      const error = new Error(Code.DEVTOOLS_TIMEOUT + ': the backend did not accept a connection on ' + host + ':' + port + ' in ' + DEFAULT_TIMEOUT_MS + 'ms.')
      error.code = Code.DEVTOOLS_TIMEOUT
      reject(error)
    }, DEFAULT_TIMEOUT_MS)
    socket.once('connect', () => {
      clearTimeout(timer)
      resolve(socket)
    })
    socket.once('error', (error) => {
      clearTimeout(timer)
      const refused = new Error(Code.DEVTOOLS_UNAVAILABLE + ': no DevTools backend on ' + host + ':' + port + ' (' + String(error?.message ?? error) + '). Start Firefox with --start-debugger-server ' + port + '.')
      refused.code = Code.DEVTOOLS_UNAVAILABLE
      reject(refused)
    })
  })
}

/**
 * Whether a backend answers on this port, without connecting for long.
 * @param {number} [port]
 * @param {{ timeoutMs?: number }} [options]
 * @returns {Promise<{ listening: boolean, port: number, reason?: string }>}
 */
export async function probeRdp(port = DEFAULT_PORT, options = {}) {
  const net = await import('node:net')
  const timeoutMs = Math.max(200, Number(options.timeoutMs) || 1500)
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: '127.0.0.1' })
    const finish = (listening, reason) => {
      clearTimeout(timer)
      socket.destroy()
      resolve({ listening, port, ...(reason === undefined ? {} : { reason }) })
    }
    const timer = setTimeout(() => finish(false, 'nothing accepted a connection in ' + timeoutMs + 'ms'), timeoutMs)
    socket.once('connect', () => finish(true))
    socket.once('error', (error) => finish(false, String(error?.code ?? error?.message ?? error)))
  })
}
