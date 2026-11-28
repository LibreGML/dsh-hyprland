/**
 * Minimal Wayland wire client.
 *
 * Only the pieces needed to create a virtual pointer are implemented: object
 * ids, message framing, string/array padding, the registry, wl_callback sync,
 * and the display error event. The wire format is a sequence of
 * [object id][size << 16 | opcode][arguments] words over the Wayland socket.
 * No file descriptor passing is needed for wlr-virtual-pointer, which is why a
 * pure-Node implementation is enough for pointer injection.
 * @module dsh-hyprland/wayland/wire
 */
import { connect } from 'node:net'
import { Code, HyprlandError, fail } from '../core/errors.js'

/** Encode one uint32 argument. */
function u32(value) {
  const buffer = Buffer.alloc(4)
  buffer.writeUInt32LE(value >>> 0, 0)
  return buffer
}

/** Encode one int32 argument. */
function i32(value) {
  const buffer = Buffer.alloc(4)
  buffer.writeInt32LE(value | 0, 0)
  return buffer
}

/** Encode one wl_fixed_t (24.8 fixed point). */
export function fixed(value) {
  return i32(Math.round(Number(value) * 256))
}

/** Encode one Wayland string (length includes the NUL, padded to 4 bytes). */
export function wlString(value) {
  const bytes = Buffer.from(String(value) + '\0', 'utf8')
  const header = Buffer.alloc(4)
  header.writeUInt32LE(bytes.length, 0)
  const padding = Buffer.alloc((4 - (bytes.length % 4)) % 4)
  return Buffer.concat([header, bytes, padding])
}

/** Encode one Wayland array. */
export function wlArray(value) {
  const bytes = Buffer.from(value)
  const header = Buffer.alloc(4)
  header.writeUInt32LE(bytes.length, 0)
  const padding = Buffer.alloc((4 - (bytes.length % 4)) % 4)
  return Buffer.concat([header, bytes, padding])
}

/** One Wayland connection with object ids and an event dispatch loop. */
export class WaylandConnection {
  #socket
  #buffer = Buffer.alloc(0)
  #nextId = 2
  #handlers = new Map()
  #pending = new Set()
  #error = null
  #closed = false

  /** Open the connection. */
  static open(socketPath) {
    const connection = new WaylandConnection()
    return connection.#connect(socketPath)
  }

  #connect(socketPath) {
    return new Promise((resolve, reject) => {
      const socket = connect(socketPath)
      this.#socket = socket
      socket.on('connect', () => resolve(this))
      socket.on('error', (error) => this.#fail(error))
      socket.on('close', () => {
        this.#closed = true
        this.#fail(new Error('The Wayland connection closed.'))
      })
      socket.on('data', (chunk) => this.#feed(chunk))
    })
  }

  get closed() {
    return this.#closed
  }

  get error() {
    return this.#error
  }

  /** Allocate one object id. */
  allocate() {
    return this.#nextId++
  }

  /** Register an event handler for one object id. */
  on(objectId, handler) {
    this.#handlers.set(objectId, handler)
    return () => this.#handlers.delete(objectId)
  }

  /** Send one request. */
  send(objectId, opcode, ...args) {
    if (this.#closed) throw new HyprlandError(Code.INPUT_FAILED, 'The Wayland connection is closed.')
    const body = Buffer.concat(args.map((arg) => (Buffer.isBuffer(arg) ? arg : u32(arg))))
    const header = Buffer.alloc(8)
    header.writeUInt32LE(objectId >>> 0, 0)
    header.writeUInt32LE(((8 + body.length) << 16) | (opcode & 0xffff), 4)
    this.#socket.write(Buffer.concat([header, body]))
  }

  /** Round-trip the display so pending globals/events are delivered. */
  async roundtrip(signal) {
    const callbackId = this.allocate()
    await new Promise((resolve, reject) => {
      let settled = false
      const finish = (error) => {
        if (settled) return
        settled = true
        this.#pending.delete(entry)
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        this.#handlers.delete(callbackId)
        if (error) reject(error)
        else resolve()
      }
      const entry = { finish }
      const onAbort = () => finish(abortedError())
      const timer = setTimeout(() => finish(new HyprlandError(Code.INPUT_FAILED, 'Timed out waiting for the Wayland server.')), 3000)
      this.#pending.add(entry)
      signal?.addEventListener('abort', onAbort, { once: true })
      this.on(callbackId, (opcode) => {
        if (opcode === 0) finish(null)
      })
      this.send(1, 0, callbackId)
    })
  }

  /** Close the connection. */
  close() {
    this.#closed = true
    try {
      this.#socket?.destroy()
    } catch {
      /* already closed */
    }
    this.#fail(new Error('The Wayland connection was closed by the client.'))
  }

  #fail(error) {
    if (this.#error === null) this.#error = error
    for (const entry of [...this.#pending]) entry.finish(this.#error)
  }

  #feed(chunk) {
    this.#buffer = Buffer.concat([this.#buffer, chunk])
    while (this.#buffer.length >= 8) {
      const objectId = this.#buffer.readUInt32LE(0)
      const sizeOpcode = this.#buffer.readUInt32LE(4)
      const size = sizeOpcode >>> 16
      if (size < 8 || this.#buffer.length < size) return
      const payload = this.#buffer.subarray(8, size)
      const opcode = sizeOpcode & 0xffff
      this.#buffer = this.#buffer.subarray(size)
      if (objectId === 1 && opcode === 0) {
        const code = payload.readUInt32LE(4)
        const length = payload.readUInt32LE(8)
        const message = payload.subarray(12, 12 + Math.max(0, length - 1)).toString('utf8')
        this.#error = new HyprlandError(Code.INPUT_FAILED, 'Wayland protocol error ' + code + ': ' + message)
        this.#fail(this.#error)
        continue
      }
      const handler = this.#handlers.get(objectId)
      if (handler) {
        try {
          handler(opcode, payload)
        } catch (error) {
          this.#fail(error)
        }
      }
    }
  }
}

/** Read one uint32 argument. */
export function readU32(payload, offset) {
  return payload.readUInt32LE(offset)
}

/** Read one string argument. */
export function readString(payload, offset) {
  const length = payload.readUInt32LE(offset)
  const text = payload.subarray(offset + 4, offset + 4 + Math.max(0, length - 1)).toString('utf8')
  return { value: text, next: offset + 4 + length + ((4 - (length % 4)) % 4) }
}

/** Abort-shaped error. */
export function abortedError() {
  const error = new Error('The operation was aborted.')
  error.name = 'AbortError'
  return error
}

/** Throw when the connection reported an error. */
export function assertConnection(connection) {
  if (connection.error) throw connection.error
  if (connection.closed) fail(Code.INPUT_FAILED, 'The Wayland connection is closed.')
}
