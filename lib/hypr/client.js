/**
 * Hyprland S1 (hyprctl) socket client.
 *
 * Hyprland evaluates one request per connection synchronously and closes the
 * connection when the reply is complete, so the only correct client shape is
 * "connect -> write -> half-close -> drain -> close". Reusing one connection
 * would block the compositor for its five second timeout.
 * @module dsh-hyprland/hypr/client
 */
import { connect } from 'node:net'
import { Code, HyprlandError, fail } from '../core/errors.js'

/** @typedef {{ socketPath: string, timeouts: { socket: number } }} ClientOptions */

/** Unix-socket request client with bounded concurrency and cancellation. */
export class HyprClient {
  #socketPath
  #timeouts
  #active = 0
  #queue = []
  #disposed = false
  #sockets = new Set()

  /**
   * @param {ClientOptions} options
   */
  constructor(options) {
    this.#socketPath = options.socketPath
    this.#timeouts = options.timeouts
  }

  /** Path of the socket currently driven. */
  get socketPath() {
    return this.#socketPath
  }

  /** Update the socket path after an instance rediscovery. */
  setSocketPath(path) {
    this.#socketPath = path
  }

  /**
   * Send one raw request and return the reply string.
   * @param {string} command
   * @param {{ timeoutMs?: number, signal?: AbortSignal, maxBytes?: number, allowUnknown?: boolean, allowErrors?: boolean }} [options]
   * @returns {Promise<string>}
   */
  async request(command, options = {}) {
    const timeoutMs = options.timeoutMs ?? this.#timeouts.socket
    const maxBytes = options.maxBytes ?? 8 * 1024 * 1024
    await this.#acquire(options.signal)
    try {
      const reply = await this.#send(command, timeoutMs, options.signal, maxBytes)
      if (reply.startsWith('error:') && options.allowErrors) return reply
      if (reply === 'unknown request') {
        if (options.allowUnknown) return reply
        fail(
          Code.HYPRLAND_UNKNOWN_COMMAND,
          `Hyprland did not recognize the request "${shorten(command)}". This command may not exist in this Hyprland version; use hypr_state with raw.command for supported reads.`,
        )
      }
      if (reply.startsWith('error:')) {
        const detail = reply.slice('error:'.length).trim()
        throw new HyprlandError(Code.HYPRLAND_LUA_ERROR, detail || 'Hyprland reported a Lua error.')
      }
      return reply
    } finally {
      this.#release()
    }
  }

  /**
   * Send a request whose reply is JSON.
   * @param {string} command
   * @param {Parameters<HyprClient['request']>[1]} [options]
   * @returns {Promise<any>}
   */
  async json(command, options = {}) {
    const reply = await this.request(command, options)
    try {
      return JSON.parse(reply)
    } catch {
      fail(
        Code.HYPRLAND_ERROR,
        `Expected JSON from "${shorten(command)}" but received: ${shorten(reply, 200)}`,
      )
    }
  }

  /** Mark the client unusable; later requests fail fast. */
  dispose() {
    this.#disposed = true
    for (const entry of this.#queue.splice(0)) entry.reject(abortedError())
    // A request already on the wire owns a socket of its own. Rejecting the
    // queue left that socket open, which kept the process alive after the
    // plugin had shut down; it is destroyed here instead.
    for (const socket of this.#sockets) {
      try {
        socket.destroy()
      } catch {
        /* already closed */
      }
    }
    this.#sockets.clear()
  }

  async #acquire(signal) {
    if (this.#disposed) fail(Code.INTERNAL, 'The Hyprland client is disposed.')
    if (signal?.aborted) throw abortedError()
    if (this.#active < 4 && this.#queue.length === 0) {
      this.#active += 1
      return
    }
    await new Promise((resolve, reject) => {
      const entry = {
        resolve: () => {
          cleanup()
          this.#active += 1
          resolve()
        },
        reject: (error) => {
          cleanup()
          reject(error)
        },
      }
      const onAbort = () => {
        const index = this.#queue.indexOf(entry)
        if (index >= 0) this.#queue.splice(index, 1)
        entry.reject(abortedError())
      }
      const cleanup = () => signal?.removeEventListener('abort', onAbort)
      signal?.addEventListener('abort', onAbort, { once: true })
      this.#queue.push(entry)
    })
  }

  #release() {
    this.#active = Math.max(0, this.#active - 1)
    const next = this.#queue.shift()
    if (next) next.resolve()
  }

  #send(command, timeoutMs, signal, maxBytes) {
    if (signal?.aborted) return Promise.reject(abortedError())
    return new Promise((resolve, reject) => {
      let settled = false
      /** @type {import('node:net').Socket | undefined} */
      let socket
      const chunks = []
      let bytes = 0
      const timer = setTimeout(() => {
        finish(
          new HyprlandError(
            Code.HYPRLAND_TIMEOUT,
            `Hyprland did not answer "${shorten(command)}" within ${timeoutMs}ms.`,
          ),
        )
      }, timeoutMs)
      const onAbort = () => finish(abortedError())

      const finish = (error, value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        try {
          socket?.destroy()
        } catch {
          /* already closed */
        }
        if (socket) this.#sockets.delete(socket)
        if (error) reject(error)
        else resolve(value ?? '')
      }

      try {
        socket = connect(this.#socketPath)
      } catch (error) {
        finish(connectionError(error, this.#socketPath))
        return
      }
      // Tracked so a dispose() can destroy a request that is still on the
      // wire instead of waiting for it to finish on its own.
      this.#sockets.add(socket)

      socket.setNoDelay?.(true)
      socket.on('connect', () => {
        socket.write(command, (error) => {
          if (error) finish(connectionError(error, this.#socketPath))
        })
        socket.end()
      })
      socket.on('data', (chunk) => {
        bytes += chunk.length
        if (bytes > maxBytes) {
          finish(new HyprlandError(Code.HYPRLAND_ERROR, `Hyprland reply exceeded ${maxBytes} bytes.`))
          return
        }
        chunks.push(chunk)
      })
      socket.on('error', (error) => finish(connectionError(error, this.#socketPath)))
      socket.on('close', () => finish(null, Buffer.concat(chunks).toString('utf8')))
    })
  }
}

function shorten(value, limit = 120) {
  const text = String(value).replace(/\s+/g, ' ').trim()
  return text.length > limit ? text.slice(0, limit) + '…' : text
}

/** Abort-shaped error that mirrors the platform AbortError name. */
export function abortedError(reason) {
  const error = new Error(
    reason ? `The operation was aborted: ${String(reason)}` : 'The operation was aborted.',
  )
  error.name = 'AbortError'
  return error
}

function connectionError(error, socketPath) {
  const code = /** @type {NodeJS.ErrnoException} */ (error)?.code
  if (code === 'ENOENT' || code === 'ECONNREFUSED' || code === 'ECONNRESET') {
    return new HyprlandError(
      Code.HYPRLAND_REFUSED,
      `Cannot connect to the Hyprland IPC socket at ${socketPath} (${code}). Hyprland may have restarted; retry after the plugin rediscovers the instance.`,
    )
  }
  return new HyprlandError(Code.HYPRLAND_ERROR, `Hyprland IPC failure at ${socketPath}: ${String(error?.message ?? error)}`)
}