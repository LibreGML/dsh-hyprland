/**
 * The resident AT-SPI bridge process.
 *
 * One python worker answers every request, so the tree is walked once per call
 * and never re-created: a find costs 1-3 ms instead of the 100-300 ms a fresh
 * interpreter costs. Requests are matched by id, timeouts and aborts are
 * honoured, and a crashed worker is restarted on the next request.
 * @module dsh-hyprland/a11y/client
 */
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { Code, fail } from '../core/errors.js'

const BRIDGE = fileURLToPath(new URL('./bridge.py', import.meta.url))

let nextId = 0

/** One bridge process with its pending requests. */
export class A11yBridge {
  #child = null
  #pending = new Map()
  #buffer = ''
  #ready = false
  #events = []
  #listeners = new Set()
  #python
  #env
  #crash = null

  constructor({ python = 'python3', env = process.env } = {}) {
    this.#python = python
    this.#env = env
  }

  get running() {
    return this.#child !== null && this.#ready
  }

  /** Start the worker and wait until Atspi is loaded. */
  async start(signal) {
    if (this.running) return this
    this.#stop()
    const child = spawn(this.#python, ['-W', 'ignore', BRIDGE], {
      env: { ...this.#env, PYTHONWARNINGS: 'ignore' },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    this.#child = child
    this.#crash = null
    let stderr = ''
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk.toString()).slice(-2000)
    })
    child.stdout.on('data', (chunk) => this.#feed(chunk))
    child.on('error', (error) => {
      this.#crash = String(error?.message ?? error)
      this.#failAll(new Error(this.#crash))
    })
    child.on('close', (code) => {
      this.#ready = false
      this.#child = null
      this.#failAll(new Error('the AT-SPI bridge exited (' + code + ')' + (stderr ? ': ' + stderr.trim().slice(-200) : '')))
    })
    await new Promise((resolve, reject) => {
      const deadline = Date.now() + 10000
      const timer = setInterval(() => {
        if (this.#ready) {
          clearInterval(timer)
          signal?.removeEventListener('abort', onAbort)
          resolve()
          return
        }
        if (this.#crash !== null || Date.now() > deadline) {
          clearInterval(timer)
          signal?.removeEventListener('abort', onAbort)
          reject(new Error(this.#crash ?? 'the AT-SPI bridge did not start'))
        }
      }, 30)
      const onAbort = () => {
        clearInterval(timer)
        reject(new Error('aborted'))
      }
      signal?.addEventListener('abort', onAbort, { once: true })
    })
    return this
  }

  #feed(chunk) {
    this.#buffer += chunk.toString('utf8')
    let index = this.#buffer.indexOf('\n')
    while (index >= 0) {
      const line = this.#buffer.slice(0, index).trim()
      this.#buffer = this.#buffer.slice(index + 1)
      if (line !== '') this.#message(line)
      index = this.#buffer.indexOf('\n')
    }
  }

  #message(line) {
    let payload
    try {
      payload = JSON.parse(line)
    } catch {
      return
    }
    if (payload.ready === true) {
      this.#ready = true
      return
    }
    if (payload.event !== undefined) {
      this.#events.push(payload.event)
      if (this.#events.length > 500) this.#events.shift()
      for (const listener of this.#listeners) listener(payload.event)
      return
    }
    const pending = this.#pending.get(payload.id)
    if (!pending) return
    this.#pending.delete(payload.id)
    clearTimeout(pending.timer)
    pending.signal?.removeEventListener('abort', pending.onAbort)
    if (payload.ok === true) pending.resolve(payload.value ?? {})
    else {
      const error = new Error(payload.error ?? 'the AT-SPI bridge failed')
      error.code = payload.code ?? 'INTERNAL'
      pending.reject(error)
    }
  }

  #failAll(error) {
    for (const [, pending] of this.#pending) {
      clearTimeout(pending.timer)
      pending.signal?.removeEventListener('abort', pending.onAbort)
      pending.reject(error)
    }
    this.#pending.clear()
  }

  #stop() {
    if (this.#child) {
      try {
        this.#child.stdin.end('{"id":0,"op":"quit"}\n')
      } catch {
        /* already gone */
      }
      try {
        this.#child.kill('SIGTERM')
      } catch {
        /* already gone */
      }
    }
    this.#child = null
    this.#ready = false
  }

  /**
   * Send one request and wait for its answer.
   * @param {string} op
   * @param {Record<string, any>} [args]
   * @param {{ timeoutMs?: number, signal?: AbortSignal }} [options]
   */
  async request(op, args = {}, { timeoutMs = 8000, signal } = {}) {
    // A worker that died (a crash inside libatspi, a kill, an out-of-memory) is
    // restarted and the request retried. One restart is not always enough: the
    // AT-SPI registry is still shutting the old connection down, so the fresh
    // worker can die again within the first second — the retry is bounded and
    // spaced instead, so a transient crash never surfaces to the caller.
    let lastError = null
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return await this.#send(op, args, { timeoutMs, signal })
      } catch (error) {
        lastError = error
        const transient = /exited|not running|did not answer/.test(String(error?.message ?? ''))
        if (!transient || signal?.aborted) throw error
        this.#stop()
        if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 120 * (attempt + 1)))
      }
    }
    throw lastError
  }

  async #send(op, args, { timeoutMs, signal }) {
    if (!this.running) await this.start(signal)
    nextId += 1
    const id = nextId
    const child = this.#child
    if (!child) fail(Code.A11Y_UNAVAILABLE, 'The AT-SPI bridge is not running.')
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id)
        reject(new Error('the AT-SPI bridge did not answer ' + op + ' within ' + timeoutMs + 'ms'))
      }, timeoutMs)
      const onAbort = () => {
        this.#pending.delete(id)
        clearTimeout(timer)
        const error = new Error('aborted')
        error.name = 'AbortError'
        reject(error)
      }
      this.#pending.set(id, { resolve, reject, timer, signal, onAbort })
      signal?.addEventListener('abort', onAbort, { once: true })
      try {
        child.stdin.write(JSON.stringify({ id, op, args }) + '\n')
      } catch (error) {
        clearTimeout(timer)
        this.#pending.delete(id)
        reject(error)
      }
    })
  }

  /** Queue of events seen since the last poll. */
  takeEvents() {
    const events = this.#events.slice()
    this.#events.length = 0
    return events
  }

  /** Listen for every event (used by hypr_wait action:"a11y"). */
  onEvent(listener) {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  /** Stop the worker. */
  close() {
    this.#stop()
  }
}

const bridges = new Map()

/** One bridge per timeout budget, so a config change creates a new worker. */
export function bridgeFor(service) {
  const python = service.config.a11y.python ?? 'python3'
  const timeoutMs = service.config.a11y.timeoutMs ?? 8000
  const key = python + ':' + timeoutMs
  const existing = bridges.get(key)
  if (existing) return existing
  const bridge = new A11yBridge({ python, env: service.env })
  bridges.set(key, bridge)
  return bridge
}

/** Close every bridge (plugin teardown). */
export function closeBridges() {
  for (const [, bridge] of bridges) bridge.close()
  bridges.clear()
}
