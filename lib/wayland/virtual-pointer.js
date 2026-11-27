/**
 * Virtual pointer injection over wlr-virtual-pointer-unstable-v1.
 *
 * Hyprland implements zwlr_virtual_pointer_manager_v1 (v2) and routes injected
 * events through its normal input pipeline: motion_absolute calls
 * Pointer::warpAbsolute + mouseMoveUnified, button calls
 * CInputManager::onMouseButton. A click therefore behaves exactly like a real
 * one (focus, hit testing, window dragging, client delivery).
 *
 * Absolute coordinates are normalized over the union of every monitor's
 * logical box, matching CPointerManager::warpAbsolute.
 * @module dsh-hyprland/wayland/virtual-pointer
 */
import { Code, HyprlandError, fail } from '../errors.js'
import { WaylandConnection, fixed, wlString } from './wire.js'

const MANAGER = 'zwlr_virtual_pointer_manager_v1'
const EXTENT = 65535

/** Linux input event button codes. */
export const BUTTONS = Object.freeze({
  left: 0x110,
  right: 0x111,
  middle: 0x112,
  side: 0x113,
  extra: 0x114,
})

/** Resolve a button name or number to a Linux event code. */
export function resolveButton(button) {
  if (typeof button === 'number' && Number.isFinite(button)) return Math.trunc(button)
  const name = String(button ?? 'left').toLowerCase()
  const code = BUTTONS[name]
  if (code === undefined) {
    fail(Code.INVALID_ARGUMENT, 'Unknown mouse button "' + name + '". Use left, right, middle, side, extra, or a numeric code.')
  }
  return code
}

function nowMs() {
  return Date.now() & 0xffffffff
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortedError())
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(abortedError())
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function abortedError() {
  const error = new Error('The operation was aborted.')
  error.name = 'AbortError'
  return error
}

/** One lazily created virtual pointer bound to a Wayland display. */
export class VirtualPointer {
  #socketPath
  #connection = null
  #managerId = 0
  #pointerId = 0
  #globals = new Map()

  constructor(socketPath) {
    this.#socketPath = socketPath
  }

  /** The last Wayland protocol error, for diagnostics. */
  get connectionError() {
    return this.#connection?.error ?? null
  }

  /** Whether the pointer has been created on a live connection. */
  get ready() {
    return this.#connection !== null && this.#pointerId !== 0 && !this.#connection.closed
  }

  /** Create the pointer if needed. */
  async ensure(signal) {
    if (this.ready) return this
    this.close()
    const connection = await WaylandConnection.open(this.#socketPath)
    this.#connection = connection
    try {
      const registryId = connection.allocate()
      connection.on(registryId, (opcode, payload) => {
        if (opcode !== 0) return
        const name = payload.readUInt32LE(0)
        const length = payload.readUInt32LE(4)
        const iface = payload.subarray(8, 8 + Math.max(0, length - 1)).toString('utf8')
        const versionOffset = 8 + length + ((4 - (length % 4)) % 4)
        this.#globals.set(iface, { name, version: payload.readUInt32LE(versionOffset) })
      })
      connection.send(1, 1, registryId)
      await connection.roundtrip(signal)
      const manager = this.#globals.get(MANAGER)
      if (!manager) {
        fail(
          Code.INPUT_UNAVAILABLE,
          'This compositor does not advertise ' + MANAGER + ', so synthetic mouse input is unavailable. Window, workspace, layout, config, keyboard and screenshot tools still work.',
        )
      }
      this.#managerId = connection.allocate()
      connection.send(registryId, 0, manager.name, wlString(MANAGER), Math.min(manager.version, 2), this.#managerId)
      this.#pointerId = connection.allocate()
      // A null seat lets the compositor pick the default one; Hyprland ignores it.
      connection.send(this.#managerId, 0, 0, this.#pointerId)
      await connection.roundtrip(signal)
    } catch (error) {
      this.close()
      throw error
    }
    return this
  }

  #assertReady() {
    if (this.#connection?.error) throw this.#connection.error
    if (!this.ready) fail(Code.INPUT_UNAVAILABLE, 'The virtual pointer is not connected.')
  }

  /** Move the pointer to a logical layout coordinate. */
  moveTo(x, y, box, signal) {
    this.#assertReady()
    const width = box?.w > 0 ? box.w : 1
    const height = box?.h > 0 ? box.h : 1
    const nx = Math.min(1, Math.max(0, (Number(x) - (box?.x ?? 0)) / width))
    const ny = Math.min(1, Math.max(0, (Number(y) - (box?.y ?? 0)) / height))
    this.#connection.send(
      this.#pointerId,
      1,
      nowMs(),
      Math.round(nx * EXTENT),
      Math.round(ny * EXTENT),
      EXTENT,
      EXTENT,
    )
    return { x: Number(x), y: Number(y) }
  }

  /** Smoothly move the pointer from `from` to `to` over `durationMs`. */
  async moveSmooth(from, to, box, durationMs, steps, signal) {
    if (!(durationMs > 0)) {
      this.moveTo(to.x, to.y, box)
      return
    }
    const count = Math.max(2, Math.min(240, Math.trunc(steps ?? durationMs / 8)))
    for (let step = 1; step <= count; step += 1) {
      const t = step / count
      const eased = 1 - (1 - t) ** 3
      this.moveTo(from.x + (to.x - from.x) * eased, from.y + (to.y - from.y) * eased, box)
      if (step < count) await sleep(Math.max(4, durationMs / count), signal)
    }
  }

  /**
   * Nudge the pointer by one pixel so the compositor recomputes surface
   * focus: warpAbsolute updates the cursor position, but pointer focus and
   * client delivery follow a motion event.
   */
  nudgeFocus(box, signal) {
    this.#assertReady()
    const scale = box?.w > 0 ? 256 / EXTENT * box.w : 1
    void scale
    this.#connection.send(this.#pointerId, 0, nowMs(), fixed(1), fixed(0))
    this.#connection.send(this.#pointerId, 0, nowMs(), fixed(-1), fixed(0))
    this.#connection.send(this.#pointerId, 4)
  }

  /** Press one mouse button. */
  buttonDown(button, signal) {
    this.#assertReady()
    this.#connection.send(this.#pointerId, 2, nowMs(), resolveButton(button), 1)
    this.#connection.send(this.#pointerId, 4)
  }

  /** Release one mouse button. */
  buttonUp(button, signal) {
    this.#assertReady()
    this.#connection.send(this.#pointerId, 2, nowMs(), resolveButton(button), 0)
    this.#connection.send(this.#pointerId, 4)
  }

  /** Click one mouse button `count` times. */
  async click(button = 'left', count = 1, signal) {
    this.#assertReady()
    const times = Math.max(1, Math.min(3, Math.trunc(count) || 1))
    for (let index = 0; index < times; index += 1) {
      this.buttonDown(button, signal)
      await sleep(16, signal)
      this.buttonUp(button, signal)
      if (index < times - 1) await sleep(70, signal)
    }
  }

  /** Press, interpolate to the target, release. */
  async drag(from, to, box, { button = 'left', durationMs = 0, steps } = {}, signal) {
    this.#assertReady()
    this.moveTo(from.x, from.y, box)
    await sleep(16, signal)
    this.buttonDown(button, signal)
    await sleep(16, signal)
    if (durationMs > 0) {
      const count = Math.max(2, Math.min(240, Math.trunc(steps ?? durationMs / 8)))
      for (let step = 1; step <= count; step += 1) {
        const t = step / count
        const eased = 1 - (1 - t) ** 3
        this.moveTo(from.x + (to.x - from.x) * eased, from.y + (to.y - from.y) * eased, box)
        if (step < count) await sleep(Math.max(4, durationMs / count), signal)
      }
    } else {
      this.moveTo(to.x, to.y, box)
      await sleep(16, signal)
    }
    this.buttonUp(button, signal)
  }

  /** Scroll at the current pointer position. */
  async scroll({ dx = 0, dy = 0, steps = 1 } = {}, signal) {
    this.#assertReady()
    const notches = Math.max(1, Math.min(50, Math.trunc(steps) || 1))
    const connection = this.#connection
    // axis_source 1 is WL_POINTER_AXIS_SOURCE_WHEEL.
    connection.send(this.#pointerId, 5, 1)
    const vertical = Number(dy) || 0
    const horizontal = Number(dx) || 0
    for (let index = 0; index < notches; index += 1) {
      if (vertical !== 0) {
        connection.send(this.#pointerId, 3, nowMs(), 0, fixed(vertical))
        connection.send(this.#pointerId, 7, nowMs(), 0, fixed(vertical), Math.round(vertical * 120))
      }
      if (horizontal !== 0) {
        connection.send(this.#pointerId, 3, nowMs(), 1, fixed(horizontal))
        connection.send(this.#pointerId, 7, nowMs(), 1, fixed(horizontal), Math.round(horizontal * 120))
      }
      connection.send(this.#pointerId, 4)
      if (index < notches - 1) await sleep(12, signal)
    }
  }

  /** Close the connection (the compositor destroys the pointer). */
  close() {
    this.#pointerId = 0
    this.#managerId = 0
    this.#globals.clear()
    try {
      this.#connection?.close()
    } catch {
      /* already closed */
    }
    this.#connection = null
  }
}