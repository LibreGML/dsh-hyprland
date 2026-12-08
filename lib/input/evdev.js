/**
 * The physical input devices: what they are, what they can do, and the event
 * stream they publish.
 *
 * Reading `/dev/input/event*` is the ONLY way to see a physical key on Wayland:
 * X11's XRecord is gone, and a synthetic event sent through `wlr virtual
 * keyboard` never reaches this layer at all (measured: sending a shortcut and
 * reading event3 answered zero bytes). So this module reads what a PERSON did,
 * and a caller that wants to inject uses `hypr_input` instead.
 *
 * Measured on this machine:
 *
 * - One event is 24 bytes: `struct timeval` (two 64-bit words, 16 bytes on this
 *   ABI) then `type`, `code` and `value` as 16-bit each.
 * - `/sys/class/input/eventN/device/capabilities/{key,rel,abs}` is a bitmap of
 *   hex words, and the LAST word carries bits 0-63: reading it left to right
 *   named the wrong keys entirely.
 * - The user is in the `input` group, so the nodes open. A node that opens and
 *   answers nothing is not a failure: it is a device nobody touched.
 * @module dsh-hyprland/input/evdev
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { Code, fail } from '../core/errors.js'
import { keyCode, keyName } from './keymap.js'

/** The event types this module names. */
export const EV_SYN = 0
export const EV_KEY = 1
export const EV_REL = 2
export const EV_ABS = 3
export const EV_MSC = 4
export const EV_SW = 5
export const EV_LED = 17
export const EV_SND = 18
export const EV_REP = 20

/** The size of one `input_event` on this ABI, in bytes. */
export const EVENT_SIZE = 24

/** The longest one capture runs, in milliseconds. */
export const MAX_DURATION_MS = 300000

/** The most events one capture collects. */
export const MAX_EVENTS = 10000

/** The event types a caller may name. */
export const KINDS = ['key', 'rel', 'abs', 'all']

/** One decoded event. */
function decode(buffer, at) {
  return {
    // The timeval is 64-bit on this ABI, so the seconds are read as a double and
    // the microseconds mask out the high word, which is the part that matters.
    sec: Number(buffer.readBigUInt64LE(at)),
    usec: Number(buffer.readBigUInt64LE(at + 8)),
    type: buffer.readUInt16LE(at + 16),
    code: buffer.readUInt16LE(at + 18),
    value: buffer.readInt32LE(at + 20),
  }
}

/**
 * Decode the events in one buffer.
 *
 * A trailing run of bytes shorter than one event is RETURNED, not dropped: a
 * chunk can end in the middle of an event, and the rest arrives in the next
 * chunk. Dropping it lost every event that straddled a chunk boundary.
 * @param {Buffer|Uint8Array} chunk
 * @param {Buffer} [rest] bytes carried over from the previous chunk
 * @returns {{ events: Array<{sec: number, usec: number, type: number, code: number, value: number}>, rest: Buffer }}
 */
export function parseEvents(chunk, rest) {
  // A chunk that is not bytes is a caller mistake and not a device: passing 0 to
  // Buffer.from threw ERR_INVALID_ARG_TYPE out of the decoder.
  if (chunk !== undefined && chunk !== null && Buffer.isBuffer(chunk) === false && (chunk instanceof Uint8Array) === false) {
    fail(Code.INVALID_ARGUMENT, 'parseEvents needs bytes (a Buffer or a Uint8Array); got ' + typeof chunk + '.')
  }
  const incoming = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk ?? [])
  const buffer = rest === undefined || rest.length === 0 ? incoming : Buffer.concat([rest, incoming])
  const events = []
  let at = 0
  while (at + EVENT_SIZE <= buffer.length) {
    events.push(decode(buffer, at))
    at += EVENT_SIZE
  }
  return { events, rest: buffer.subarray(at) }
}

/**
 * The type name of one event.
 * @param {number} type
 */
export function typeName(type) {
  if (type === EV_SYN) return 'syn'
  if (type === EV_KEY) return 'key'
  if (type === EV_REL) return 'rel'
  if (type === EV_ABS) return 'abs'
  if (type === EV_MSC) return 'msc'
  if (type === EV_SW) return 'sw'
  if (type === EV_LED) return 'led'
  if (type === EV_SND) return 'snd'
  if (type === EV_REP) return 'rep'
  return 'type-' + type
}

/**
 * Describe one event for a caller.
 *
 * A key event's value says what happened: 0 is released, 1 is pressed and 2 is
 * an autorepeat, which is the difference between "the key is down" and "the key
 * was pressed once".
 * @param {{ type: number, code: number, value: number, sec: number, usec: number }} event
 */
export function describeEvent(event) {
  const type = typeName(event.type)
  const row = { type, code: event.code, value: event.value, sec: event.sec, usec: event.usec }
  if (type === 'key') {
    row.key = keyName(event.code)
    row.action = event.value === 0 ? 'release' : event.value === 1 ? 'press' : 'repeat'
  } else if (type === 'rel') {
    row.axis = event.code === 0 ? 'x' : event.code === 1 ? 'y' : event.code === 8 ? 'wheel' : event.code === 6 ? 'hwheel' : 'rel-' + event.code
  } else if (type === 'abs') {
    row.axis = 'abs-' + event.code
  }
  return row
}

/**
 * One bitmap of hex words, expanded into the bit numbers that are set.
 *
 * The words are read RIGHT TO LEFT: the last word holds bits 0-63. Reading them
 * left to right named the wrong keys for every device on this machine.
 * @param {string} text
 * @returns {number[]}
 */
export function parseBitmap(text) {
  const words = String(text ?? '').trim().split(/\s+/).filter(Boolean)
  if (words.length === 0) return []
  const bits = []
  // The last word is the low bits, so the index is counted from the end.
  for (let index = 0; index < words.length; index += 1) {
    const word = words[words.length - 1 - index]
    let value
    try {
      value = BigInt('0x' + word)
    } catch {
      continue
    }
    for (let bit = 0; bit < 64; bit += 1) {
      if ((value & (1n << BigInt(bit))) !== 0n) bits.push(index * 64 + bit)
    }
  }
  return bits.sort((a, b) => a - b)
}

/**
 * The capabilities of one device, read from sysfs.
 * @param {string} dir the `/sys/class/input/eventN/device` directory
 */
export function readDeviceCaps(dir) {
  const read = (name) => {
    try {
      return readFileSync(join(dir, 'capabilities', name), 'utf8')
    } catch {
      return null
    }
  }
  const text = (name) => {
    try {
      return readFileSync(join(dir, name), 'utf8').trim()
    } catch {
      return null
    }
  }
  const keys = read('key') === null ? [] : parseBitmap(read('key'))
  return {
    name: text('name'),
    phys: text('phys'),
    uniq: text('uniq'),
    bustype: text('id/bustype'),
    vendor: text('id/vendor'),
    product: text('id/product'),
    version: text('id/version'),
    keys,
    // The key names are what a caller filters by, and the codes stay beside them
    // because a name this plugin does not know is still a code that works.
    keyNames: keys.map((code) => keyName(code)),
    rel: read('rel') === null ? [] : parseBitmap(read('rel')),
    abs: read('abs') === null ? [] : parseBitmap(read('abs')),
    sw: read('sw') === null ? [] : parseBitmap(read('sw')),
  }
}

/**
 * Every input device node this machine publishes.
 *
 * The kind is a hint from the capabilities: a device with ABS_X and ABS_Y and a
 * BTN_TOUCH is a touchpad, one with REL_X and REL_Y is a mouse, and one with a
 * KEY_A is a keyboard. A device that matches none is still listed with kind
 * "other", because "which device sent this" is the question a caller asks.
 * @param {{ root?: string }} [options]
 */
export function listInputDevices(options = {}) {
  const root = options.root ?? '/sys/class/input'
  let names = []
  try {
    names = readdirSync(root).filter((entry) => /^event\d+$/.test(entry)).sort((a, b) => Number(a.slice(5)) - Number(b.slice(5)))
  } catch {
    return { count: 0, available: false, reason: 'no ' + root + ' is readable', devices: [] }
  }
  const devices = []
  for (const name of names) {
    const dir = join(root, name, 'device')
    if (!existsSync(dir)) continue
    const caps = readDeviceCaps(dir)
    const kind = classify(caps)
    devices.push({
      node: '/dev/input/' + name,
      index: Number(name.slice(5)),
      name: caps.name,
      phys: caps.phys,
      kind,
      bustype: caps.bustype,
      vendor: caps.vendor,
      product: caps.product,
      keyCount: caps.keys.length,
      absCount: caps.abs.length,
      relCount: caps.rel.length,
      readable: existsSync('/dev/input/' + name),
      dir,
    })
  }
  return { count: devices.length, available: devices.length > 0, devices }
}

/** What a device is, from the capabilities it reports. */
export function classify(caps) {
  const has = (list, code) => Array.isArray(list) && list.includes(code)
  const keys = Array.isArray(caps?.keys) ? caps.keys : []
  const abs = Array.isArray(caps?.abs) ? caps.abs : []
  const rel = Array.isArray(caps?.rel) ? caps.rel : []
  // A touchpad reports absolute coordinates AND a touch button.
  if (has(abs, 0) && has(abs, 1) && (has(keys, 0x14a) || has(keys, 0x145))) return 'touchpad'
  if (has(keys, 0x120) || has(keys, 0x110)) return 'mouse'
  // A keyboard has the letter row, which nothing else does.
  if (has(keys, 30) && has(keys, 31) && has(keys, 16)) return 'keyboard'
  // A device that reports only switches is told apart by WHICH switch: a lid, an
  // audio jack and a tablet-mode sensor are all "a switch" and are not the same
  // thing. Measured: the audio jacks on this machine were listed as switches
  // beside the lid, which made "the lid" answer six devices.
  if (Array.isArray(caps?.sw) && caps.sw.length > 0 && keys.length === 0) {
    const sw = caps.sw
    // SW_LID is 0 and SW_TABLET_MODE is 1: a lid is its own kind.
    if (sw.includes(0)) return 'lid'
    if (sw.includes(1)) return 'tablet-mode'
    // SW_HEADPHONE_INSERT is 2, SW_MICROPHONE_INSERT is 4 and SW_LINEOUT_INSERT
    // is 6: these are jacks, which report whether a plug is in.
    if (sw.includes(2) || sw.includes(4) || sw.includes(6)) return 'jack'
    return 'switch'
  }
  if (rel.length > 0) return 'pointer'
  return 'other'
}

/** The node path for one device name or index. */
export function deviceNode(value) {
  if (value === undefined || value === null || value === '') return null
  const text = String(value).trim()
  if (/^\d+$/.test(text)) return '/dev/input/event' + text
  if (text.startsWith('/dev/input/')) return text
  if (text.startsWith('event')) return '/dev/input/' + text
  return null
}

/**
 * The device directory one node's capabilities live in.
 * @param {string} node
 */
export function deviceDir(node) {
  const base = String(node ?? '').replace('/dev/input/', '')
  return '/sys/class/input/' + base + '/device'
}

/**
 * Keep the events a caller asked for.
 *
 * `kinds` is the event type, `keys` is a list of key names or codes, and a SYN
 * packet is dropped unless it was asked for: a report of nothing happening
 * between two real events is noise in every answer.
 * @param {Array<{type: number, code: number, value: number}>} events
 * @param {{ kinds?: string[], keys?: Array<string|number>, includeSyn?: boolean }} [options]
 */
export function filterEvents(events, options = {}) {
  const kinds = Array.isArray(options.kinds) && options.kinds.length > 0 ? options.kinds.map(String) : ['all']
  const every = kinds.includes('all')
  const wantedKeys = Array.isArray(options.keys) ? options.keys.map((entry) => (typeof entry === 'number' ? entry : Number(entry))).filter((entry) => Number.isFinite(entry)) : []
  const kept = []
  for (const event of events) {
    const kind = typeName(event.type)
    if (kind === 'syn' && options.includeSyn !== true) continue
    if (!every && !kinds.includes(kind)) continue
    if (wantedKeys.length > 0 && kind === 'key' && !wantedKeys.includes(event.code)) continue
    kept.push(event)
  }
  return kept
}

/**
 * The first event that presses one of the named keys.
 *
 * Only a press counts: a release of the same key is the same key, and answering
 * on the release would report a hotkey after the person let go.
 * @param {Array<{type: number, code: number, value: number}>} events
 * @param {number[]} codes
 */
export function matchKeys(events, codes) {
  const wanted = new Set(Array.isArray(codes) ? codes : [])
  for (const event of events) {
    if (event.type !== EV_KEY || event.value !== 1) continue
    if (wanted.has(event.code)) return event
  }
  return null
}

/**
 * Read one device for a bounded time and answer the events it published.
 *
 * A character device never ends, so the read is bounded by `durationMs` and by
 * `limit`: an unbounded reader is a call that never answers. The stream is
 * destroyed instead of merely paused, because a paused stream still holds the
 * file descriptor and a caller that repeats the call would run out of them.
 *
 * A device that publishes nothing is an ANSWER (count 0), not a failure: nobody
 * touching the keyboard is the ordinary case.
 * @param {{ node?: string, keys?: Array<string|number>, kinds?: string[], durationMs?: number, limit?: number, includeSyn?: boolean, until?: boolean }} options
 * @param {{ signal?: AbortSignal }} [exec]
 */
export async function captureEvents(options = {}, exec = {}) {
  const { openSync, readSync, closeSync, constants } = await import('node:fs')
  // An empty string is a caller that MEANT to name a device and did not: falling
  // back to event3 would read the keyboard when it asked for something else, and
  // the answer would look right (measured: node:"" answered event3).
  if (options.node === '') {
    fail(Code.INVALID_ARGUMENT, 'node is empty: name a device ("event3" or "/dev/input/event3") or omit it for the keyboard.')
  }
  const node = deviceNode(options.node) ?? deviceNode(3)
  if (node === null) fail(Code.INVALID_ARGUMENT, 'a capture needs a device node ("event3" or "/dev/input/event3").')
  if (!existsSync(node)) {
    const available = listInputDevices().devices.map((device) => device.node)
    fail(Code.EVDEV_UNAVAILABLE, 'there is no input device at ' + node + '. This machine has: ' + (available.length === 0 ? '(none readable)' : available.join(', ')) + '.')
  }
  // A negative duration is not "the shortest one": `-1` became 1 while `0`
  // became the default 2000 (measured), so two invalid values were treated in two
  // different ways. A negative value is refused, and 0 is the documented "unset".
  const askedDuration = Number(options.durationMs)
  if (Number.isFinite(askedDuration) && askedDuration < 0) {
    fail(Code.INVALID_ARGUMENT, 'durationMs must not be negative; got ' + askedDuration + '.')
  }
  const askedLimit = Number(options.limit)
  if (Number.isFinite(askedLimit) && askedLimit < 0) {
    fail(Code.INVALID_ARGUMENT, 'limit must not be negative; got ' + askedLimit + '.')
  }
  const durationMs = Math.max(1, Math.min(MAX_DURATION_MS, askedDuration || 2000))
  const limit = Math.max(1, Math.min(MAX_EVENTS, askedLimit || 200))
  // A key is named by code or by name, and a name this plugin does not know is a
  // typo the caller must see: a silently dropped filter returns every event.
  const wantedKeys = []
  for (const entry of Array.isArray(options.keys) ? options.keys : []) {
    const code = typeof entry === 'number' ? entry : keyCode(entry)
    if (code === null || !Number.isFinite(code)) {
      fail(Code.INVALID_ARGUMENT, 'there is no key named ' + JSON.stringify(entry) + '. Use a name like KEY_A or a code like 30.')
    }
    wantedKeys.push(code)
  }
  const kinds = Array.isArray(options.kinds) && options.kinds.length > 0 ? options.kinds.map(String) : ['key', 'rel', 'abs']
  const collected = []
  let rest = Buffer.alloc(0)
  let matched = null
  let stopped = 'duration'

  // The descriptor is opened NON-BLOCKING and polled, which is the only way a
  // character device works here: a blocking read never returns on a device nobody
  // touches, and `createReadStream` left its descriptor open after destroy
  // (measured: the test file took 99 s to finish a test that had passed, and the
  // descriptor count went from 82 to 83 on every run).
  let handle = null
  try {
    handle = openSync(node, constants.O_RDONLY | constants.O_NONBLOCK)
  } catch (error) {
    const code = String(error?.code ?? '')
    if (code === 'EACCES' || code === 'EPERM') {
      fail(Code.EVDEV_UNAVAILABLE, 'the device at ' + node + ' cannot be read: the user is not in the input group.')
    }
    fail(Code.EVDEV_UNAVAILABLE, 'the device at ' + node + ' could not be opened: ' + String(error?.message ?? error).slice(0, 200))
  }
  const chunk = Buffer.alloc(4096)
  const deadline = Date.now() + durationMs
  try {
    for (;;) {
      // A bound on the wall clock AND on the collected events: a busy device can
      // publish faster than the limit and must not be read forever.
      if (Date.now() >= deadline) {
        stopped = 'duration'
        break
      }
      if (exec?.signal !== undefined && exec.signal !== null && exec.signal.aborted === true) {
        stopped = 'aborted'
        break
      }
      let bytesRead = 0
      try {
        bytesRead = readSync(handle, chunk, 0, chunk.length, null)
      } catch (error) {
        const code = String(error?.code ?? '')
        // A non-blocking read with nothing to give answers EAGAIN, which is the
        // ordinary case and not a failure.
        if (code !== 'EAGAIN' && code !== 'EWOULDBLOCK') {
          fail(Code.EVDEV_FAILED, 'the device at ' + node + ' failed while reading: ' + String(error?.message ?? error).slice(0, 200))
        }
        await new Promise((resolve) => setTimeout(resolve, 10))
        continue
      }
      if (bytesRead > 0) {
        const parsed = parseEvents(chunk.subarray(0, bytesRead), rest)
        rest = parsed.rest
        let hit = false
        for (const event of parsed.events) {
          const kept = filterEvents([event], { kinds, keys: wantedKeys, includeSyn: options.includeSyn === true })
          if (kept.length === 0) continue
          collected.push(event)
          // A hotkey that waits returns the moment the key goes DOWN: waiting for
          // the release would report the key after the person let go.
          if (options.until === true && event.type === EV_KEY && event.value === 1 && wantedKeys.includes(event.code)) {
            matched = event
            hit = true
            break
          }
          if (collected.length >= limit) {
            hit = true
            break
          }
        }
        if (hit === true) {
          stopped = matched === null ? 'limit' : 'matched'
          break
        }
      }
      // A short pause keeps a device with nothing to give from spinning the core.
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
  } finally {
    // The descriptor is closed on EVERY path: an early `fail` above, a bound, a
    // match and an abort all pass through here.
    if (handle !== null) {
      try {
        closeSync(handle)
      } catch {
        /* already closed */
      }
      handle = null
    }
  }

  const rows = collected.map((event) => describeEvent(event))
  return {
    node,
    count: rows.length,
    durationMs,
    stopped,
    until: options.until === true,
    matched: matched === null ? null : describeEvent(matched),
    events: rows,
  }
}
