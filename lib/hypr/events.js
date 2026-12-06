/**
 * Hyprland S2 event stream.
 *
 * Hyprland writes one "EVENT>>DATA\n" line per event to every connected
 * client. The stream is independent from request handling, so it is safe to
 * keep one connection open for the whole plugin lifetime; it is re-opened with
 * backoff whenever the compositor restarts.
 * @module dsh-hyprland/hypr/events
 */
import { EventEmitter } from 'node:events'
import { connect } from 'node:net'
import { Code, HyprlandError, fail } from '../core/errors.js'

/** Event names whose payload is comma separated (socket2 v2 events). */
const MULTI_FIELD_EVENTS = new Set([
  'workspacev2',
  'focusedmonv2',
  'activewindowv2',
  'openwindow',
  'movewindowv2',
  'monitorremovedv2',
  'monitoraddedv2',
  'createworkspacev2',
  'destroyworkspacev2',
  'moveworkspacev2',
  'activespecialv2',
  'activelayout',
  'movewindow',
  'screencastv2',
  'windowtitlev2',
  'togglegroup',
  'changefloatingmode',
  'urgent',
  'pin',
  'minimized',
  'bell',
])

/** Event stream with a bounded history and predicate waiters. */
export class HyprEvents extends EventEmitter {
  #resolvePath
  #config
  #socket = null
  #buffer = ''
  #history = []
  #waiters = new Set()
  #reconnectTimer = null
  #attempt = 0
  #started = false
  #disposed = false
  #connected = false

  /**
   * @param {{ resolvePath: () => Promise<string>, bufferSize?: number, reconnectMinMs?: number, reconnectMaxMs?: number }} options
   */
  constructor(options) {
    super()
    this.#resolvePath = options.resolvePath
    this.#config = {
      bufferSize: options.bufferSize ?? 500,
      reconnectMinMs: options.reconnectMinMs ?? 250,
      reconnectMaxMs: options.reconnectMaxMs ?? 5000,
    }
  }

  /** Whether the stream is currently connected. */
  get connected() {
    return this.#connected
  }

  /** Start (or restart) the stream. Safe to call more than once. */
  start() {
    if (this.#disposed) return
    this.#started = true
    if (this.#socket || this.#reconnectTimer) return
    void this.#open()
  }

  /** Stop the stream and reject pending waiters. */
  dispose() {
    this.#disposed = true
    this.#started = false
    clearTimeout(this.#reconnectTimer)
    this.#reconnectTimer = null
    for (const waiter of this.#waiters) waiter.reject(new HyprlandError(Code.EVENTS_DISCONNECTED, 'The Hyprland event stream is closed.'))
    this.#waiters.clear()
    this.#socket?.destroy()
    this.#socket = null
  }

  /** Recent events, optionally filtered by name prefix. */
  recent({ name, limit = 20, sinceMs } = {}) {
    const cutoff = typeof sinceMs === 'number' ? Date.now() - sinceMs : 0
    let events = this.#history
    if (name) events = events.filter((event) => event.name === name || event.name.startsWith(name))
    if (cutoff) events = events.filter((event) => event.at >= cutoff)
    return events.slice(-Math.max(1, Math.min(limit, this.#config.bufferSize)))
  }

  /**
   * Wait for one event accepted by `predicate`.
   * @param {(event: any) => boolean} predicate
   * @param {{ timeoutMs?: number, signal?: AbortSignal }} [options]
   * @returns {Promise<{ matched: boolean, event?: any, elapsedMs: number }>}
   */
  wait(predicate, options = {}) {
    const timeoutMs = options.timeoutMs ?? 5000
    const startedAt = Date.now()
    if (options.signal?.aborted) return Promise.reject(abortedError())
    return new Promise((resolve, reject) => {
      const waiter = {
        predicate,
        resolve: (event) => {
          cleanup()
          resolve({ matched: true, event, elapsedMs: Date.now() - startedAt })
        },
        reject: (error) => {
          cleanup()
          reject(error)
        },
      }
      const timer = setTimeout(() => {
        cleanup()
        resolve({ matched: false, elapsedMs: Date.now() - startedAt })
      }, timeoutMs)
      const onAbort = () => {
        cleanup()
        reject(abortedError())
      }
      const cleanup = () => {
        clearTimeout(timer)
        options.signal?.removeEventListener('abort', onAbort)
        this.#waiters.delete(waiter)
      }
      options.signal?.addEventListener('abort', onAbort, { once: true })
      this.#waiters.add(waiter)
      if (!this.#connected && this.#started) this.start()
    })
  }

  async #open() {
    if (this.#disposed) return
    let path
    try {
      path = await this.#resolvePath()
    } catch (error) {
      // A resolve that fails because the stream was disposed must not arm a
      // reconnect: the timer it schedules is a handle the process waits on.
      if (this.#disposed) return
      this.#scheduleReconnect()
      return
    }
    // The path is resolved asynchronously, so a dispose can land between the
    // guard above and the connect below. Without this second check the
    // connection was created after the stream had been closed, and nothing
    // ever destroyed it.
    if (this.#disposed) return
    const socket = connect(path)
    this.#socket = socket
    socket.setEncoding('utf8')
    socket.on('connect', () => {
      this.#attempt = 0
      this.#connected = true
      this.emit('connected')
    })
    socket.on('data', (chunk) => this.#feed(chunk))
    socket.on('error', () => {
      /* a close event follows */
    })
    socket.on('close', () => {
      this.#connected = false
      this.#socket = null
      this.emit('disconnected')
      // A close caused by dispose() must not schedule a reconnect: the timer
      // it armed kept the process alive after the plugin had shut down, so a
      // host that exits cleanly waited for a socket nobody would use again.
      if (this.#disposed) return
      this.#scheduleReconnect()
    })
  }

  #feed(chunk) {
    this.#buffer += chunk
    let index
    while ((index = this.#buffer.indexOf('\n')) >= 0) {
      const line = this.#buffer.slice(0, index)
      this.#buffer = this.#buffer.slice(index + 1)
      if (line !== '') this.#dispatch(line)
    }
  }

  #dispatch(line) {
    const separator = line.indexOf('>>')
    const name = separator >= 0 ? line.slice(0, separator) : line
    const data = separator >= 0 ? line.slice(separator + 2) : ''
    const fields = MULTI_FIELD_EVENTS.has(name) ? data.split(',') : [data]
    const event = { name, data, fields, raw: line, at: Date.now() }
    this.#history.push(event)
    if (this.#history.length > this.#config.bufferSize) this.#history.splice(0, this.#history.length - this.#config.bufferSize)
    this.emit('event', event)
    for (const waiter of [...this.#waiters]) {
      let matched = false
      try {
        matched = waiter.predicate(event) === true
      } catch {
        matched = false
      }
      if (matched) waiter.resolve(event)
    }
  }

  /**
   * Subscribe to every event with a cheap predicate.
   *
   * The cache uses this instead of 'event' listeners so its bookkeeping stays
   * one callback and never leaks a listener per read.
   * @param {(event: { name: string }) => void} listener
   * @returns {() => void} unsubscribe
   */
  onEvent(listener) {
    this.on('event', listener)
    return () => this.off('event', listener)
  }

  #scheduleReconnect() {
    if (this.#disposed || !this.#started) return
    if (this.#reconnectTimer) return
    const delay = Math.min(
      this.#config.reconnectMaxMs,
      this.#config.reconnectMinMs * 2 ** Math.min(this.#attempt, 6),
    )
    this.#attempt += 1
    this.#reconnectTimer = setTimeout(() => {
      this.#reconnectTimer = null
      void this.#open()
    }, delay)
    this.#reconnectTimer.unref?.()
  }
}

function abortedError() {
  const error = new Error('The operation was aborted.')
  error.name = 'AbortError'
  return error
}
