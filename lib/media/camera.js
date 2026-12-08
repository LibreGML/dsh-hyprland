/**
 * The camera: a still image, a video, a burst, and the controls the device
 * exposes.
 *
 * Measured on the Integrated Camera of this machine (Syntek 174f:1176, driver
 * uvcvideo), and each fact below shaped the code:
 *
 * - The device answers only three sizes, 640x480, 320x240 and 160x120, all at
 *   30 fps and all YUYV 4:2:2. A request outside that set is ALIGNED to the
 *   nearest supported size instead of being refused, because a caller that asked
 *   for 1280x720 wants a picture and would get an encoder error instead.
 * - Ten controls are writable (`brightness` … `backlight_compensation`), each
 *   with its own min/max. A control name that the device does not have is refused
 *   with the names it does have, not silently dropped.
 * - The permission comes from an ACL (`user:<name>:rw-` on /dev/video0), so a
 *   user outside the `video` group can still open it. A device that refuses to
 *   open is CAMERA_UNAVAILABLE and not NOT_SUPPORTED, because the camera is there.
 * - One capture at a time: a second `ffmpeg` on the same node answers "Device or
 *   resource busy" and the second caller would report a broken camera.
 * @module dsh-hyprland/media/camera
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, isAbsolute, join } from 'node:path'
import { Code, fail } from '../core/errors.js'
import { failMissing, hasProgram } from '../core/dependency.js'
import { which } from '../desktop/act.js'

/** Where a capture goes when the caller names no directory. */
export const CAMERA_DIR = 'camera'

/** The sizes this class of camera reports, used when the device answers none. */
export const DEFAULT_SIZES = [
  { width: 640, height: 480 },
  { width: 320, height: 240 },
  { width: 160, height: 120 },
]

/** The longest video one call records, in milliseconds. */
export const MAX_DURATION_MS = 600000

/** The most frames one burst takes. */
export const MAX_FRAMES = 100

/** The shortest gap between two burst frames, in milliseconds. */
export const MIN_INTERVAL_MS = 100

/** The largest still image this plugin accepts as a clipboard source, in bytes. */
export const MAX_IMAGE_BYTES = 50 * 1024 * 1024

/** The camera work this machine runs, keyed by the service that owns it. */
const sessions = new WeakMap()

/**
 * One control a device exposes.
 *
 * `type` is the v4l2 control class (int/bool/menu/…), which decides whether a
 * value is a number, a switch or one entry of a menu.
 * @typedef {{ name: string, type: string, min: number|null, max: number|null, step: number|null, default: number|null, value: number|null, flags: string[] }} V4L2Control
 */

/**
 * Parse `v4l2-ctl --list-ctrls` into controls.
 *
 * The real output is one indented line per control:
 *
 *     brightness 0x00980900 (int)    : min=0 max=100 step=1 default=50 value=50 flags=has-min-max
 *
 * A line that does not carry a `name (type) :` head is skipped rather than
 * guessed at, because a menu entry's own line is indented under its control.
 * @param {string} text
 * @returns {{ controls: V4L2Control[] }}
 */
export function parseV4L2Controls(text) {
  const controls = []
  for (const line of String(text ?? '').split('\n')) {
    const head = /^\s+([a-z0-9_]+)\s+0x[0-9a-f]+\s+\((\w+)\)\s*:\s*(.*)$/i.exec(line)
    if (head === null) continue
    const fields = {}
    for (const part of head[3].split(/\s+/)) {
      const pair = /^([a-z_]+)=(\S+)$/i.exec(part)
      if (pair !== null) fields[pair[1].toLowerCase()] = pair[2]
    }
    const number = (key) => {
      const value = fields[key]
      if (value === undefined) return null
      const parsed = Number(value)
      return Number.isFinite(parsed) ? parsed : null
    }
    controls.push({
      name: head[1],
      type: head[2].toLowerCase(),
      min: number('min'),
      max: number('max'),
      step: number('step'),
      default: number('default'),
      value: number('value'),
      // The flags carry "inactive" and "has-min-max": a menu's value is an index
      // and an inactive control is one the device ignores right now.
      flags: fields.flags === undefined ? [] : fields.flags.split(',').filter(Boolean),
    })
  }
  return { controls }
}

/**
 * Parse `v4l2-ctl --list-formats-ext` into the sizes a device answers.
 *
 * The real output nests them:
 *
 *     [0]: 'YUYV' (YUYV 4:2:2)
 *         Size: Discrete 640x480
 *             Interval: Discrete 0.033s (30.000 fps)
 *
 * A size is collected only under a format, because a size that belongs to no
 * format cannot be requested.
 * @param {string} text
 * @returns {{ formats: Array<{ pixelformat: string, description: string, sizes: Array<{ width: number, height: number, fps: number[] }> }> }}
 */
export function parseV4L2Formats(text) {
  const formats = []
  let current = null
  let size = null
  for (const line of String(text ?? '').split('\n')) {
    const format = /^\s*\[(\d+)\]:\s*'([^']*)'\s*\(([^)]*)\)/.exec(line)
    if (format !== null) {
      current = { pixelformat: format[2], description: format[3], sizes: [] }
      formats.push(current)
      size = null
      continue
    }
    const declared = /^\s*Size:\s*Discrete\s+(\d+)x(\d+)/.exec(line)
    if (declared !== null && current !== null) {
      const width = Number(declared[1])
      const height = Number(declared[2])
      // A size of zero or one pixel is not a size a camera answers: it is a
      // malformed line, and reporting it offered a caller `0x0` as a choice
      // (measured). The ceiling is the largest frame any capture device reports.
      if (width < 1 || height < 1 || width > 16384 || height > 16384) {
        size = null
        continue
      }
      size = { width, height, fps: [] }
      current.sizes.push(size)
      continue
    }
    const interval = /^\s*Interval:\s*Discrete\s+[\d.]+s\s*\((?:[\d.]+)\s*fps\)/.exec(line)
    if (interval !== null && size !== null) {
      // The fps is the number in the parenthesis, which is the only place the
      // real rate appears: the seconds field is rounded to three places.
      const rate = /\((\d+(?:\.\d+)?)\s*fps\)/.exec(line)
      if (rate !== null) size.fps.push(Math.round(Number(rate[1])))
    }
  }
  return { formats }
}

/**
 * Align a requested size to one the device answers.
 *
 * A camera that answers 640x480 and is asked for 1000x700 answers an encoder
 * error, so the nearest supported size is used and the caller is told both what
 * it asked for and what it got.
 * @param {number} width
 * @param {number} height
 * @param {Array<{ width: number, height: number }>} [supported]
 */
export function clampDimension(width, height, supported = DEFAULT_SIZES) {
  const wantedWidth = Math.max(1, Math.round(Number(width) || 0))
  const wantedHeight = Math.max(1, Math.round(Number(height) || 0))
  // The candidates are FILTERED, not trusted: a device list can carry a null entry
  // (measured: `[null]` threw "Cannot read properties of null") and an entry with
  // no height (measured: `[{width:0}]` answered width 0 with height undefined,
  // which became `-video_size 0xundefined` for ffmpeg). A size is a candidate only
  // when both of its numbers are positive.
  const candidates = Array.isArray(supported) ? supported.filter((size) => size !== null && size !== undefined && typeof size === 'object' && Number(size.width) > 0 && Number(size.height) > 0) : []
  const sizes = candidates.length > 0 ? candidates.map((size) => ({ width: Number(size.width), height: Number(size.height) })) : DEFAULT_SIZES
  const exact = sizes.find((size) => size.width === wantedWidth && size.height === wantedHeight)
  if (exact !== undefined) return { width: exact.width, height: exact.height, aligned: false }
  // The nearest size is the one with the smallest area difference, and a tie goes
  // to the larger size: a caller that asked for more would rather get the bigger
  // picture than the smaller one.
  let best = sizes[0]
  let bestCost = Number.POSITIVE_INFINITY
  for (const size of sizes) {
    const cost = Math.abs(size.width * size.height - wantedWidth * wantedHeight)
    if (cost < bestCost || (cost === bestCost && size.width * size.height > best.width * best.height)) {
      best = size
      bestCost = cost
    }
  }
  return { width: best.width, height: best.height, aligned: true, requested: { width: wantedWidth, height: wantedHeight } }
}

/**
 * The mirror and flip filter, if any.
 *
 * `hflip` mirrors left to right and `vflip` top to bottom, which is what a camera
 * mounted upside down or a caller that wants a selfie view needs.
 * @param {{ mirror?: boolean, flip?: string }} options
 */
export function filterFilter(options = {}) {
  const filters = []
  const flip = String(options.flip ?? 'none')
  if (options.mirror === true || flip === 'horizontal' || flip === 'both') filters.push('hflip')
  if (flip === 'vertical' || flip === 'both') filters.push('vflip')
  return filters.length === 0 ? null : filters.join(',')
}

/**
 * One value as a message should name it.
 *
 * `JSON.stringify` answers "null" for NaN and Infinity, which are the two values
 * a caller is most likely to send by accident: a message that said "got null" for
 * a NaN hid what happened.
 * @param {unknown} value
 */
export function describeValue(value) {
  if (typeof value === 'number' && Number.isNaN(value)) return 'NaN'
  if (typeof value === 'number' && Number.isFinite(value) === false) return value > 0 ? 'Infinity' : '-Infinity'
  return JSON.stringify(value) ?? String(value)
}

/**
 * Check the control overrides against the controls the device reports.
 *
 * A name the device does not have is refused with the names it does have, and a
 * value outside the control's own min/max is refused with that range: an
 * override silently dropped is a picture taken with the wrong settings.
 * @param {Record<string, number|boolean>} wanted
 * @param {V4L2Control[]} available
 */
export function pickControlOverrides(wanted, available) {
  if (wanted === undefined || wanted === null) return []
  if (typeof wanted !== 'object' || Array.isArray(wanted)) {
    fail(Code.INVALID_ARGUMENT, 'controls must be an object of name: value.')
  }
  const known = new Map((Array.isArray(available) ? available : []).map((control) => [control.name, control]))
  const overrides = []
  for (const [name, raw] of Object.entries(wanted)) {
    const control = known.get(name)
    if (control === undefined) {
      const names = [...known.keys()]
      fail(Code.INVALID_ARGUMENT, 'the camera has no control "' + name + '". It has: ' + (names.length === 0 ? '(none reported)' : names.join(', ')) + '.')
    }
    if (control.type === 'bool') {
      overrides.push({ name, value: raw === true || raw === 1 || raw === '1' ? 1 : 0 })
      continue
    }
    const value = Number(raw)
    // `JSON.stringify(NaN)` is "null", and a message that said "got null" for a
    // NaN hid what the caller actually sent (measured: NaN answered "got null").
    if (!Number.isFinite(value)) fail(Code.INVALID_ARGUMENT, 'control "' + name + '" needs a finite number; got ' + describeValue(raw) + '.')
    if (control.min !== null && value < control.min) fail(Code.INVALID_ARGUMENT, 'control "' + name + '" is at least ' + control.min + '; got ' + value + '.')
    if (control.max !== null && value > control.max) fail(Code.INVALID_ARGUMENT, 'control "' + name + '" is at most ' + control.max + '; got ' + value + '.')
    overrides.push({ name, value: Math.round(value) })
  }
  return overrides
}

/**
 * The argv that takes one still image.
 *
 * The filter is applied with `-vf`, which is the only place ffmpeg takes it, and
 * `-frames:v 1` is what makes ffmpeg exit instead of recording until interrupted.
 * @param {{ device?: string, width?: number, height?: number, quality?: number, format?: string, mirror?: boolean, flip?: string, output: string, controls?: Array<{ name: string, value: number }> }} options
 */
export function cameraArgs(options) {
  const argv = ['-hide_banner', '-loglevel', 'error', '-f', 'v4l2']
  if (typeof options.device === 'string' && options.device !== '') argv.push('-i', options.device)
  // The controls are set by v4l2-ctl in a separate step, because ffmpeg has no
  // option for a v4l2 control and a guess at one is a picture with the wrong
  // brightness: `controls` here only documents what was applied.
  const filters = filterFilter(options)
  if (filters !== null) argv.push('-vf', filters)
  if (options.format === 'png') argv.push('-frames:v', '1', '-y', options.output)
  else {
    // The quality is a scale argument on the muxer, so it has to be set before
    // the output and only for jpeg.
    const quality = Number(options.quality) || 85
    argv.push('-frames:v', '1', '-q:v', String(Math.max(2, Math.round(31 - (quality / 100) * 29))), '-y', options.output)
  }
  return { argv, output: options.output }
}

/**
 * The argv that records a video.
 *
 * `-t` bounds the recording, so a call always returns: an unbounded ffmpeg is a
 * tool call that never answers and a file that keeps growing.
 * @param {{ device?: string, width?: number, height?: number, fps?: number, durationMs?: number, output: string, format?: string }} options
 */
export function recordArgs(options) {
  // A duration of 0 is the floor and not "unset": `Number(0) || 3000` answered
  // three seconds for a caller that asked for the shortest capture there is.
  const given = options.durationMs === undefined || options.durationMs === null ? 3000 : Number(options.durationMs)
  const seconds = Math.max(0.1, (Number.isFinite(given) ? given : 3000) / 1000)
  const argv = ['-hide_banner', '-loglevel', 'error', '-f', 'v4l2']
  if (typeof options.device === 'string' && options.device !== '') argv.push('-i', options.device)
  if (Number.isFinite(Number(options.fps))) argv.push('-r', String(Number(options.fps)))
  argv.push('-t', String(seconds), '-y', options.output)
  return { argv, output: options.output, seconds }
}

/**
 * The argv that takes a burst.
 *
 * The output is one pattern with `%03d`, which is what ffmpeg expands into one
 * file per frame; `-frames:v` bounds the count so the burst always ends.
 * @param {{ device?: string, frames?: number, intervalMs?: number, pattern: string, mirror?: boolean, flip?: string }} options
 */
export function burstArgs(options) {
  const frames = Math.max(1, Math.min(MAX_FRAMES, Number(options.frames) || 5))
  const interval = Math.max(MIN_INTERVAL_MS, Number(options.intervalMs) || 1000)
  const argv = ['-hide_banner', '-loglevel', 'error', '-f', 'v4l2']
  if (typeof options.device === 'string' && options.device !== '') argv.push('-i', options.device)
  // The burst is one frame every `interval` seconds, which ffmpeg takes as a
  // filter and not as a source option.
  const filters = ['fps=1/' + (interval / 1000).toFixed(3)]
  const extra = filterFilter(options)
  if (extra !== null) filters.push(extra)
  argv.push('-vf', filters.join(','), '-frames:v', String(frames), '-y', options.pattern)
  return { argv, pattern: options.pattern, frames }
}

/** The node path for a device index or path. */
export function devicePath(value) {
  // An empty string is a caller that meant to name a device: "" is refused by the
  // callers below instead of being turned into the first camera, which would hand
  // back a picture from a device it did not ask for.
  if (value === undefined || value === null) return null
  const text = String(value).trim()
  // An empty string names nothing: without this it answered "/dev/", a path that
  // exists as a directory and is not a camera (measured).
  if (text === '') return null
  if (/^\d+$/.test(text)) return '/dev/video' + text
  if (text.startsWith('/dev/')) return text
  // Only a VIDEO node is a camera: a bare name was turned into "/dev/<name>",
  // and "null" became /dev/null and "random" became /dev/random (measured).
  // A name that is not a camera is REFUSED here: returning null made the caller
  // fall back to the first camera, and `device:"null"` took a picture from
  // /dev/video0 with no sign that the name was wrong (measured).
  if (/^video\d+$/.test(text)) return '/dev/' + text
  fail(Code.INVALID_ARGUMENT, 'there is no camera named ' + JSON.stringify(text) + '. Name "/dev/video0", "video0" or "0".')
}

/**
 * Every camera node on this machine.
 *
 * The name comes from `/sys/class/video4linux/<node>/name`, which is the only
 * place the human name lives: the device node itself carries no label.
 * @param {Record<string, string|undefined>} [env]
 */
export async function listCameras(env = process.env) {
  const root = '/sys/class/video4linux'
  let names = []
  try {
    names = readdirSync(root).filter((entry) => /^video\d+$/.test(entry)).sort()
  } catch {
    return { count: 0, available: false, reason: 'no ' + root + ' is readable', cameras: [] }
  }
  if (names.length === 0) {
    return { count: 0, available: false, reason: 'this machine reports no video device', cameras: [] }
  }
  const cameras = []
  for (const name of names) {
    let label = null
    try {
      label = readFileSync(join(root, name, 'name'), 'utf8').trim()
    } catch {
      // A node without a readable name is still a camera: the label is missing,
      // not the device.
      label = null
    }
    const node = '/dev/' + name
    cameras.push({
      node,
      name: label,
      index: Number(name.replace('video', '')),
      // Whether the node can be opened is a different question from whether it
      // exists, and only the first one decides if a capture can run.
      readable: existsSync(node),
    })
  }
  void env
  return { count: cameras.length, available: true, cameras }
}

/**
 * Fail with ABORTED when the caller cancelled, and do nothing otherwise.
 *
 * The check goes first in every catch: a cancelled child answers an AbortError,
 * and letting the device error branch take it reported "the camera could not be
 * read" for a call the caller cancelled.
 * @param {AbortSignal|undefined|null} signal
 * @param {unknown} error
 */
export function failAborted(signal, error) {
  const name = String(error?.name ?? '')
  if (signal?.aborted === true || name === 'AbortError' || name === 'TimeoutError') {
    fail(Code.ABORTED, 'the call was cancelled before it finished.')
  }
}

/** Run one program to completion and collect its output. */
function run(argv, options = {}, signal) {
  return new Promise((resolve, reject) => {
    const child = spawn(argv[0], argv.slice(1), { stdio: ['ignore', 'pipe', 'pipe'], signal })
    const out = []
    const err = []
    const limit = Number(options.limit) || 64 * 1024
    let done = false
    const finish = (result, error) => {
      if (done) return
      done = true
      if (error !== undefined) reject(error)
      else resolve(result)
    }
    child.stdout?.on('data', (chunk) => {
      // A device that floods stdout is cut off rather than buffered forever.
      if (out.length * 1024 < limit) out.push(Buffer.from(chunk))
    })
    child.stderr?.on('data', (chunk) => {
      if (err.length * 1024 < limit) err.push(Buffer.from(chunk))
    })
    child.on('error', (error) => finish(null, error))
    child.on('close', (code) => {
      finish({ code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') })
    })
  })
}

/**
 * The still camera a call writes to, created on first use.
 * @param {Record<string, string|undefined>} [env]
 */
export function captureDir(env = process.env) {
  const base = env.XDG_CACHE_HOME ?? join(homedir(), '.cache')
  return join(base, 'dsh-hyprland', CAMERA_DIR)
}

/**
 * The path one capture is written to.
 * @param {string} dir
 * @param {string} extension
 * @param {Date} [now]
 */
export function capturePath(dir, extension, now = new Date()) {
  const stamp = now.toISOString().replace(/[:.]/g, '-')
  return join(dir, 'shot-' + stamp + '.' + extension)
}

/** The burst pattern inside a directory. */
export function burstPattern(dir, now = new Date()) {
  const stamp = now.toISOString().replace(/[:.]/g, '-')
  return join(dir, 'burst-' + stamp + '-%03d.jpg')
}

/**
 * One camera's formats and controls.
 *
 * Both come from `v4l2-ctl`, which is the only program that reads them; a
 * machine without it answers the three sizes this class of camera reports and no
 * controls, which is an answer and not a failure.
 * @param {string} device
 * @param {Record<string, string|undefined>} [env]
 * @param {{ signal?: AbortSignal, timeoutMs?: number }} [options]
 */
export async function cameraInfo(device, env = process.env, options = {}) {
  if (device === '') fail(Code.INVALID_ARGUMENT, 'device is empty: name a camera ("/dev/video0" or "0") or omit it.')
  const node = devicePath(device) ?? '/dev/video0'
  const result = { node, formats: [], sizes: [], controls: [], source: 'none' }
  if (!(await hasProgram('v4l2-ctl', env))) {
    result.sizes = DEFAULT_SIZES.map((size) => ({ ...size, fps: [30] }))
    result.reason = 'v4l2-ctl is not installed, so the sizes are the ones this class of camera reports'
    return result
  }
  if (!existsSync(node)) fail(Code.CAMERA_UNAVAILABLE, 'there is no camera node at ' + node + '.')
  const formats = await run(['v4l2-ctl', '-d', node, '--list-formats-ext'], options, options.signal).catch((error) => {
    failAborted(options.signal, error)
    fail(Code.CAMERA_UNAVAILABLE, 'the camera at ' + node + ' could not be read: ' + String(error?.message ?? error))
  })
  if (formats.code !== 0) {
    fail(Code.CAMERA_UNAVAILABLE, 'the camera at ' + node + ' refused --list-formats-ext: ' + formats.stderr.trim().slice(0, 300))
  }
  const parsed = parseV4L2Formats(formats.stdout)
  result.formats = parsed.formats
  // The distinct sizes are what a caller picks from: the same 640x480 appears
  // under more than one pixel format.
  const seen = new Set()
  for (const format of parsed.formats) {
    for (const size of format.sizes) {
      const key = size.width + 'x' + size.height
      if (seen.has(key)) continue
      seen.add(key)
      result.sizes.push({ width: size.width, height: size.height, fps: size.fps })
    }
  }
  const controls = await run(['v4l2-ctl', '-d', node, '--list-ctrls'], options, options.signal).catch(() => null)
  if (controls !== null && controls.code === 0) {
    result.controls = parseV4L2Controls(controls.stdout).controls
    result.source = 'v4l2-ctl'
  }
  return result
}

/**
 * Apply control overrides with `v4l2-ctl`.
 *
 * A control is set one call at a time, because the program takes one `-c` per
 * call and a compound argument is silently ignored by older builds.
 * @param {string} node
 * @param {Array<{ name: string, value: number }>} overrides
 * @param {Record<string, string|undefined>} [env]
 * @param {{ signal?: AbortSignal }} [options]
 */
export async function applyControls(node, overrides, env = process.env, options = {}) {
  if (!Array.isArray(overrides) || overrides.length === 0) return { applied: [] }
  if (!(await hasProgram('v4l2-ctl', env))) return { applied: [], reason: 'v4l2-ctl is not installed' }
  const applied = []
  for (const override of overrides) {
    const reply = await run(['v4l2-ctl', '-d', node, '-c', override.name + '=' + override.value], options, options.signal).catch(() => null)
    if (reply === null || reply.code !== 0) {
      return { applied, failed: override.name, reason: String(reply?.stderr ?? 'the control could not be set').trim().slice(0, 300) }
    }
    applied.push(override.name)
  }
  return { applied }
}

/**
 * Take one still image.
 *
 * The file is checked for a non-zero size: an ffmpeg that exits 0 and writes
 * nothing is a capture that failed, and a caller reading the path would find an
 * empty file it thinks is a picture.
 * @param {{ device?: string, width?: number, height?: number, quality?: number, format?: string, mirror?: boolean, flip?: string, path?: string, dir?: string, controls?: Record<string, number|boolean> }} options
 * @param {Record<string, string|undefined>} [env]
 * @param {AbortSignal} [signal]
 */
export async function capturePhoto(options, env = process.env, signal) {
  if (!(await hasProgram('ffmpeg', env))) failMissing('ffmpeg')
  // The quality is refused outside its range instead of being clamped: a caller
  // that asked for 200 wants a quality the encoder cannot give, and a silent
  // clamp answers 85 as if it were what was asked for.
  if (options.quality !== undefined && options.quality !== null) {
    const quality = Number(options.quality)
    if (!Number.isFinite(quality) || quality < 1 || quality > 100) {
      fail(Code.INVALID_ARGUMENT, 'quality must be between 1 and 100; got ' + JSON.stringify(options.quality) + '.')
    }
  }
  if (options.device === '') fail(Code.INVALID_ARGUMENT, 'device is empty: name a camera ("/dev/video0" or "0") or omit it for the first one.')
  if (options.device === '') fail(Code.INVALID_ARGUMENT, 'device is empty: name a camera ("/dev/video0" or "0") or omit it for the first one.')
  const node = devicePath(options.device) ?? (await firstCameraNode())
  if (node === null) fail(Code.NOT_SUPPORTED, 'this machine reports no camera device.')
  const info = await cameraInfo(node, env, { signal })
  const size = clampDimension(options.width ?? 640, options.height ?? 480, info.sizes.map((entry) => ({ width: entry.width, height: entry.height })))
  const format = options.format === 'png' ? 'png' : 'jpeg'
  const dir = options.dir ?? captureDir(env)
  mkdirSync(dir, { recursive: true })
  const output = typeof options.path === 'string' && options.path !== '' ? (isAbsolute(options.path) ? options.path : join(dir, options.path)) : capturePath(dir, format === 'png' ? 'png' : 'jpg')
  const overrides = pickControlOverrides(options.controls, info.controls)
  const controlResult = await applyControls(node, overrides, env, { signal })
  const plan = cameraArgs({ device: node, width: size.width, height: size.height, quality: options.quality, format, mirror: options.mirror, flip: options.flip, output })
  // The size is passed as a source option, which is what makes the driver answer
  // exactly that step instead of its default.
  plan.argv.splice(plan.argv.indexOf('-i'), 0, '-video_size', size.width + 'x' + size.height)
  const reply = await run(['ffmpeg', ...plan.argv], {}, signal).catch((error) => {
    failAborted(signal, error)
    fail(Code.CAMERA_FAILED, 'ffmpeg could not start: ' + String(error?.message ?? error))
  })
  if (reply.code !== 0) {
    // An aborted child answers a signal instead of an exit code, and reporting
    // "the camera refused" for a cancel is a fault that never happened.
    if (signal?.aborted === true) fail(Code.ABORTED, 'the capture was cancelled before it finished.')
    fail(Code.CAMERA_UNAVAILABLE, 'the camera at ' + node + ' refused the capture: ' + explainCameraFailure(reply.stderr))
  }
  const bytes = fileSize(output)
  if (bytes <= 0) fail(Code.CAMERA_FAILED, 'ffmpeg answered success but wrote no image to ' + output + '.')
  return {
    path: output,
    node,
    format,
    bytes,
    width: size.width,
    height: size.height,
    aligned: size.aligned,
    requested: size.requested ?? null,
    controls: controlResult,
    mime: format === 'png' ? 'image/png' : 'image/jpeg',
  }
}

/**
 * Record a video for a bounded time.
 * @param {{ device?: string, width?: number, height?: number, fps?: number, durationMs?: number, path?: string, dir?: string }} options
 * @param {Record<string, string|undefined>} [env]
 * @param {AbortSignal} [signal]
 */
export async function recordVideo(options, env = process.env, signal) {
  if (!(await hasProgram('ffmpeg', env))) failMissing('ffmpeg')
  if (options.device === '') fail(Code.INVALID_ARGUMENT, 'device is empty: name a camera ("/dev/video0" or "0") or omit it for the first one.')
  const node = devicePath(options.device) ?? (await firstCameraNode())
  if (node === null) fail(Code.NOT_SUPPORTED, 'this machine reports no camera device.')
  const durationMs = Number(options.durationMs) || 3000
  if (durationMs > MAX_DURATION_MS) fail(Code.INVALID_ARGUMENT, 'duration_ms must be at most ' + MAX_DURATION_MS + '.')
  if (durationMs < 100) fail(Code.INVALID_ARGUMENT, 'duration_ms must be at least 100.')
  const dir = options.dir ?? captureDir(env)
  mkdirSync(dir, { recursive: true })
  const output = typeof options.path === 'string' && options.path !== '' ? (isAbsolute(options.path) ? options.path : join(dir, options.path)) : capturePath(dir, 'mp4').replace('shot-', 'clip-')
  const plan = recordArgs({ device: node, fps: options.fps, durationMs, output })
  plan.argv.splice(plan.argv.indexOf('-i'), 0, '-video_size', String(options.width ?? 640) + 'x' + String(options.height ?? 480))
  const reply = await run(['ffmpeg', ...plan.argv], {}, signal).catch((error) => {
    failAborted(signal, error)
    fail(Code.CAMERA_FAILED, 'ffmpeg could not start: ' + String(error?.message ?? error))
  })
  if (reply.code !== 0) {
    if (signal?.aborted === true) fail(Code.ABORTED, 'the recording was cancelled before it finished.')
    fail(Code.CAMERA_UNAVAILABLE, 'the camera at ' + node + ' refused the recording: ' + explainCameraFailure(reply.stderr))
  }
  const bytes = fileSize(output)
  if (bytes <= 0) fail(Code.CAMERA_FAILED, 'ffmpeg answered success but wrote no video to ' + output + '.')
  return { path: output, node, bytes, durationMs: plan.seconds * 1000, fps: options.fps ?? null, mime: 'video/mp4' }
}

/**
 * Take a burst of still images.
 * @param {{ device?: string, frames?: number, intervalMs?: number, dir?: string, mirror?: boolean, flip?: string }} options
 * @param {Record<string, string|undefined>} [env]
 * @param {AbortSignal} [signal]
 */
export async function burstPhotos(options, env = process.env, signal) {
  if (!(await hasProgram('ffmpeg', env))) failMissing('ffmpeg')
  if (options.device === '') fail(Code.INVALID_ARGUMENT, 'device is empty: name a camera ("/dev/video0" or "0") or omit it for the first one.')
  const node = devicePath(options.device) ?? (await firstCameraNode())
  if (node === null) fail(Code.NOT_SUPPORTED, 'this machine reports no camera device.')
  const frames = Number(options.frames) || 5
  if (frames > MAX_FRAMES) fail(Code.INVALID_ARGUMENT, 'frames must be at most ' + MAX_FRAMES + '.')
  if (frames < 1) fail(Code.INVALID_ARGUMENT, 'frames must be at least 1.')
  const intervalMs = Number(options.intervalMs) || 1000
  if (intervalMs < MIN_INTERVAL_MS) fail(Code.INVALID_ARGUMENT, 'interval_ms must be at least ' + MIN_INTERVAL_MS + '.')
  const dir = options.dir ?? captureDir(env)
  mkdirSync(dir, { recursive: true })
  const pattern = burstPattern(dir)
  const plan = burstArgs({ device: node, frames, intervalMs, pattern, mirror: options.mirror, flip: options.flip })
  plan.argv.splice(plan.argv.indexOf('-i'), 0, '-video_size', String(options.width ?? 640) + 'x' + String(options.height ?? 480))
  const reply = await run(['ffmpeg', ...plan.argv], { limit: 8 * 1024 }, signal).catch((error) => {
    failAborted(signal, error)
    fail(Code.CAMERA_FAILED, 'ffmpeg could not start: ' + String(error?.message ?? error))
  })
  if (reply.code !== 0) {
    if (signal?.aborted === true) fail(Code.ABORTED, 'the burst was cancelled before it finished.')
    fail(Code.CAMERA_UNAVAILABLE, 'the camera at ' + node + ' refused the burst: ' + explainCameraFailure(reply.stderr))
  }
  // The files are counted rather than assumed: ffmpeg can stop early on a device
  // that dropped frames, and a caller told "5 frames" that has 3 is misled.
  const written = []
  try {
    for (const entry of readdirSync(dir)) {
      if (entry.startsWith(basename(pattern).replace('%03d.jpg', ''))) written.push(join(dir, entry))
    }
  } catch {
    written.length = 0
  }
  return { pattern, node, count: written.length, requested: frames, intervalMs, files: written.sort() }
}

/** The first camera node on this machine, or null. */
export async function firstCameraNode() {
  const found = await listCameras()
  if (found.count === 0) return null
  return found.cameras.find((camera) => camera.readable === true)?.node ?? null
}

/**
 * The reason a camera command failed, in the words a caller can act on.
 *
 * An unplugged device and a busy one answer different errors and need different
 * answers: the first means "plug it back in", the second "wait or stop the other
 * program". A single "refused" lost that difference, which is the one thing a
 * caller needs.
 * @param {string} stderr
 */
export function explainCameraFailure(stderr) {
  const text = String(stderr ?? '').trim()
  // The kernel answers ENODEV/ENXIO when the node disappeared mid-capture.
  if (/No such device|ENODEV|ENXIO|Device is not available/i.test(text)) {
    return 'the device disappeared while it was being used (unplugged, or the driver released it): ' + text.slice(0, 260)
  }
  // V4L2 does not lock the node, so two captures on one device interleave their
  // frames; a caller that sees garbage is told that, not "broken camera".
  if (/Device or resource busy|EBUSY|cannot open.*busy/i.test(text)) {
    return 'another program is using the device: ' + text.slice(0, 260)
  }
  if (/Invalid argument|EINVAL/i.test(text)) {
    return 'the device refused the size or format that was asked for: ' + text.slice(0, 260)
  }
  if (/Permission denied|EACCES/i.test(text)) {
    return 'the device cannot be read by this user: ' + text.slice(0, 260)
  }
  return text.slice(0, 300)
}

/** The size of one file in bytes, 0 when it does not exist. */
export function fileSize(path) {
  try {
    return statSync(path).size
  } catch {
    return 0
  }
}
