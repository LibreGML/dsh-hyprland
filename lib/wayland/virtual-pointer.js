/**
 * Virtual pointer injection over wlr-virtual-pointer-unstable-v1.
 *
 * Hyprland implements zwlr_virtual_pointer_manager_v1 (v2) and routes every
 * injected event through the same input pipeline a real pointer uses:
 * motion calls Pointer::warpAbsolute/mouseMoveUnified, button calls
 * CInputManager::onMouseButton, axis calls onAxisEvent (wheel binds,
 * emulate_discrete_scroll, touchpad scrolling), frame flushes them.
 *
 * Absolute coordinates are normalized over the union of every monitor logical
 * box, matching CPointerManager::warpAbsolute. The protocol has no swipe,
 * pinch or hold request, so touchpad gestures cannot be injected; they are read
 * back through hypr_events (swipe/pinch/hold begin/update/end) instead.
 * @module dsh-hyprland/wayland/virtual-pointer
 */
import { Code, HyprlandError, fail } from "../core/errors.js"
import { WaylandConnection, fixed, wlString } from "./wire.js"

const MANAGER = "zwlr_virtual_pointer_manager_v1"
const EXTENT = 65535

/** Linux input event button codes, with the names a person would use. */
export const BUTTONS = Object.freeze({
  left: 0x110,
  right: 0x111,
  middle: 0x112,
  side: 0x113,
  extra: 0x114,
  forward: 0x115,
  back: 0x116,
  task: 0x117,
  left2: 0x11a,
})

/** wl_pointer.axis values. */
export const AXIS = Object.freeze({ vertical: 0, horizontal: 1 })

/** wl_pointer.axis_source values: wheel is 0, finger is 1. */
export const AXIS_SOURCE = Object.freeze({ wheel: 0, finger: 1, continuous: 2, wheel_tilt: 3 })

/** Resolve a button name, a 0x110-style code or a decimal code. */
export function resolveButton(button) {
  if (typeof button === "number" && Number.isFinite(button)) return Math.trunc(button)
  const text = String(button ?? "left").trim().toLowerCase()
  if (/^[0-9]+$/.test(text)) return Number(text)
  if (/^0x[0-9a-f]+$/.test(text)) return parseInt(text, 16)
  const code = BUTTONS[text]
  if (code === undefined) {
    fail(
      Code.INVALID_ARGUMENT,
      "Unknown mouse button \"" + text + "\". Use " + Object.keys(BUTTONS).join(", ") + " or an evdev code such as 272 or 0x110.",
    )
  }
  return code
}

/** Resolve an axis name or index. */
export function resolveAxis(axis) {
  if (typeof axis === "number" && Number.isFinite(axis)) return Math.trunc(axis)
  const text = String(axis ?? "vertical").trim().toLowerCase()
  if (/^[0-9]+$/.test(text)) return Number(text)
  const value = AXIS[text]
  if (value === undefined) fail(Code.INVALID_ARGUMENT, "Unknown axis \"" + text + "\". Use vertical or horizontal.")
  return value
}

/** Resolve an axis source name or index. */
export function resolveAxisSource(source) {
  if (typeof source === "number" && Number.isFinite(source)) return Math.trunc(source)
  const text = String(source ?? "wheel").trim().toLowerCase()
  if (/^[0-9]+$/.test(text)) return Number(text)
  const value = AXIS_SOURCE[text]
  if (value === undefined) {
    fail(Code.INVALID_ARGUMENT, "Unknown axis source \"" + text + "\". Use wheel, finger, continuous or wheel_tilt.")
  }
  return value
}

/** One wheel notch in touchpad coordinates, the value libinput reports. */
export const NOTCH = 15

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
      signal?.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(abortedError())
    }
    signal?.addEventListener("abort", onAbort, { once: true })
  })
}

function abortedError() {
  const error = new Error("The operation was aborted.")
  error.name = "AbortError"
  return error
}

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

  /**
   * Move the pointer to a logical layout coordinate.
   *
   * The coordinate is quantised twice: once here into 1/65535 of the layout, and
   * again by the compositor, which floors the result back to a pixel. Asking for
   * x lands the cursor on x-1 for every x above about 200, because the round
   * trip 65535 -> layout width is not exact. Aiming at the centre of the pixel
   * removes the bias: the cursor is inside (x, y) whatever the quantisation.
   */
  moveTo(x, y, box, signal) {
    this.#assertReady()
    const width = box?.w > 0 ? box.w : 1
    const height = box?.h > 0 ? box.h : 1
    const nx = Math.min(1, Math.max(0, (Number(x) + 0.5 - (box?.x ?? 0)) / width))
    const ny = Math.min(1, Math.max(0, (Number(y) + 0.5 - (box?.y ?? 0)) / height))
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
    // A window drag follows the pointer with its own easing, so releasing the
    // button the moment the pointer arrives leaves the window behind: the
    // pointer stops here and the window catches up, which is what a human does
    // before letting go. Without it a 200 px drag moved 35 px.
    await sleep(durationMs > 0 ? 140 : 16, signal)
    this.buttonUp(button, signal)
  }

  /** Move the pointer by a relative amount in layout pixels. */
  moveBy(dx, dy, signal) {
    this.#assertReady()
    this.#connection.send(this.#pointerId, 0, nowMs(), fixed(Number(dx) || 0), fixed(Number(dy) || 0))
    this.#connection.send(this.#pointerId, 4)
    return { dx: Number(dx) || 0, dy: Number(dy) || 0 }
  }

  /**
   * Scroll at the current pointer position.
   *
   * Wheel scrolling sends one discrete notch per step (axis + axis_source +
   * axis_discrete), which is what a real mouse produces and what wheel binds,
   * emulate_discrete_scroll and smooth-scrolling applications expect. Finger and
   * continuous sources send a single continuous vector, then an axis stop, which
   * is what a touchpad produces. axis_source must follow the axis request: the
   * compositor stores it on the axis event already queued.
   */
  async scroll({ dx = 0, dy = 0, axis, source = "wheel", steps = 1, value, stop, intervalMs = 12 } = {}, signal) {
    this.#assertReady()
    const connection = this.#connection
    const kind = resolveAxisSource(source)
    const notches = Math.max(1, Math.min(50, Math.trunc(steps) || 1))
    const vertical = Number(dy) || 0
    const horizontal = Number(dx) || 0
    if (vertical === 0 && horizontal === 0) fail(Code.INVALID_ARGUMENT, "scroll needs dx or dy.")
    const continuous = kind === AXIS_SOURCE.finger || kind === AXIS_SOURCE.continuous
    const gap = Math.max(0, Math.min(2000, Number(intervalMs) || 0))
    const emit = (index, amount) => {
      if (index === 0 && amount.vertical !== 0) {
        connection.send(this.#pointerId, 3, nowMs(), AXIS.vertical, fixed(amount.vertical))
        connection.send(this.#pointerId, 5, kind)
        if (!continuous) {
          const discrete = Math.round(amount.vertical / NOTCH) || (amount.vertical > 0 ? 1 : -1)
          connection.send(this.#pointerId, 7, nowMs(), AXIS.vertical, fixed(amount.vertical), discrete)
        }
      }
      if (index === 0 && amount.horizontal !== 0) {
        connection.send(this.#pointerId, 3, nowMs(), AXIS.horizontal, fixed(amount.horizontal))
        connection.send(this.#pointerId, 5, kind)
        if (!continuous) {
          const discrete = Math.round(amount.horizontal / NOTCH) || (amount.horizontal > 0 ? 1 : -1)
          connection.send(this.#pointerId, 7, nowMs(), AXIS.horizontal, fixed(amount.horizontal), discrete)
        }
      }
      connection.send(this.#pointerId, 4)
    }
    if (continuous) {
      // one continuous vector, then the stop a touchpad reports on release
      emit(0, { vertical: value !== undefined ? Number(value) * Math.sign(vertical || 1) : vertical * notches, horizontal: horizontal * notches })
      if (stop !== false) {
        await sleep(40, signal)
        if (vertical !== 0) {
          connection.send(this.#pointerId, 6, nowMs(), AXIS.vertical)
          connection.send(this.#pointerId, 4)
        }
        if (horizontal !== 0) {
          connection.send(this.#pointerId, 6, nowMs(), AXIS.horizontal)
          connection.send(this.#pointerId, 4)
        }
      }
      const which = vertical !== 0 && horizontal !== 0 ? "both" : horizontal !== 0 ? "horizontal" : "vertical"
      return { axis: which, source: kind, value: vertical !== 0 ? vertical : horizontal, stop: stop !== false, intervalMs: gap }
    }
    for (let index = 0; index < notches; index += 1) {
      emit(index, { vertical, horizontal })
      // binds:scroll_event_delay (300 ms by default) drops a wheel bind when
      // two scrolls arrive too close, so a bind test needs a wider gap.
      if (index < notches - 1) await sleep(gap, signal)
    }
    if (axis !== undefined && resolveAxis(axis) === AXIS.horizontal) {
      return { axis: "horizontal", source: kind, steps: notches, value: horizontal }
    }
    return { axis: "vertical", source: kind, steps: notches, value: vertical }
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