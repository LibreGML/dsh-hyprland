/**
 * Shared tool plumbing: schemas, canonical rendering, image attachment and
 * mutation guards.
 * @module dsh-hyprland/tools/helpers
 */
import { Code, HyprlandError, fail, formatError } from '../core/errors.js'

/** JSON Schema fragment for a window selector argument. */
export const WINDOW_SELECTOR = {
  type: 'string',
  description:
    'Hyprland window selector: activewindow (default), class:NAME, title:REGEX, initialclass:NAME, initialtitle:REGEX, address:0x..., pid:N, tag:NAME, stableid:N, floating or tiled.',
}

/** JSON Schema fragment for an optional post-mutation screenshot. */
export const SCREENSHOT_FLAG = {
  type: 'boolean',
  description: 'Capture the affected area after the change and return the image to an image-capable model.',
}

/** JSON Schema for one optional rectangle. */
export const RECT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    x: { type: 'number', required: true },
    y: { type: 'number', required: true },
    w: { type: 'number', required: true },
    h: { type: 'number', required: true },
  },
}

/** Convert one authored parameter node into the enforced JSON Schema subset. */
function normalizeNode(node) {
  if (!node || typeof node !== 'object') return node
  const copy = {}
  for (const [key, value] of Object.entries(node)) {
    if (key === 'required') continue
    if (key === 'properties' && value && typeof value === 'object') {
      const properties = {}
      const required = []
      for (const [name, child] of Object.entries(value)) {
        const { required: isRequired, ...rest } = child ?? {}
        properties[name] = normalizeNode(rest)
        if (isRequired === true) required.push(name)
      }
      copy.properties = properties
      if (required.length > 0) copy.required = required
    } else if (key === 'items') {
      copy.items = normalizeNode(value)
    } else if (key === 'oneOf' && Array.isArray(value)) {
      copy.oneOf = value.map((item) => normalizeNode(item))
    } else {
      copy[key] = value
    }
  }
  return copy
}

/** Build the model-facing JSON Schema from the authored parameter map. */
export function toolParameters(properties) {
  return normalizeNode({ type: 'object', properties, additionalProperties: false })
}

/** Canonical output schema shared by every tool. */
export const OUTPUT_SCHEMA = { type: 'object', additionalProperties: true }

/** Render one canonical value as a text block plus an optional image block. */
export function renderValue(_args, value) {
  const blocks = [{ type: 'text', text: JSON.stringify(value, null, 2) }]
  const image = value?.image
  if (image && typeof image.attachmentId === 'string') blocks.push({ type: 'image', attachment: image })
  return blocks
}

/**
 * Drop values that cannot survive a lossless JSON round trip: undefined keys
 * disappear, non-finite numbers become null, and cyclic objects are broken.
 * @param {unknown} value
 * @param {WeakSet<object>} [seen]
 * @returns {unknown}
 */
export function toLossless(value, seen = new WeakSet()) {
  if (value === null) return null
  const type = typeof value
  if (type === 'number') return Number.isFinite(value) ? value : null
  if (type === 'string' || type === 'boolean') return value
  if (type === 'undefined' || type === 'function' || type === 'symbol' || type === 'bigint') return undefined
  if (Array.isArray(value)) {
    const out = []
    for (const item of value) out.push(toLossless(item, seen) ?? null)
    return out
  }
  if (type === 'object') {
    const object = /** @type {object} */ (value)
    if (seen.has(object)) return undefined
    seen.add(object)
    const out = {}
    for (const [key, item] of Object.entries(object)) {
      const next = toLossless(item, seen)
      if (next !== undefined) out[key] = next
    }
    seen.delete(object)
    return out
  }
  return undefined
}

/** Wrap one tool body so failures surface the stable code in the message. */
export async function guard(body) {
  try {
    return toLossless(await body())
  } catch (error) {
    if (error instanceof HyprlandError) {
      const next = new Error(formatError(error))
      next.name = 'HyprlandError'
      next.code = error.code
      throw next
    }
    throw error
  }
}

/** Throw for a missing required string argument. */
export function requireString(value, name) {
  if (typeof value !== 'string' || value.trim() === '') {
    fail(Code.INVALID_ARGUMENT, '"' + name + '" must be a non-empty string.')
  }
  return value
}

/** Coerce an optional boolean. */
export function optionalBoolean(value, fallback = false) {
  return typeof value === 'boolean' ? value : fallback
}

/**
 * One optional integer the caller named, or the fallback.
 *
 * A plain Number(value) || fallback is not enough twice over: Number('abc') is
 * NaN, which Hyprland reads as 0 (measured: signal:'abc' asked for signal 0 and
 * was refused), and a NEGATIVE number is truthy, so Math.max silently turned
 * timeoutMs:-1 into the 100 ms floor while 0 meant the default. A value that is
 * neither a number nor a duration typed as digits is refused, and so is a
 * negative one; 0 means "not given".
 */
export function optionalInteger(value, fallback, name, max = Number.MAX_SAFE_INTEGER) {
  if (value === undefined || value === null || value === '') return fallback
  const number = typeof value === 'number' ? value : Number(String(value).trim())
  if (!Number.isFinite(number)) fail(Code.INVALID_ARGUMENT, '"' + name + '" must be a number, not ' + JSON.stringify(value) + '.')
  if (!Number.isInteger(number)) fail(Code.INVALID_ARGUMENT, '"' + name + '" must be a whole number, not ' + number + '.')
  if (number === 0) return fallback
  if (number < 0) fail(Code.INVALID_ARGUMENT, '"' + name + '" must be positive, not ' + number + '.')
  return Math.min(max, number)
}

/**
 * One integer that must sit inside a range, refused outside it.
 *
 * `optionalInteger` clamps to its ceiling, which is right for a display option
 * and wrong for a capture setting: a caller that asked for quality 200 wants a
 * quality the encoder cannot give, and a silent clamp answers 85 as if it were
 * what was asked for.
 * @param {unknown} value
 * @param {number} fallback
 * @param {string} name
 * @param {number} min
 * @param {number} max
 */
export function integerInRange(value, fallback, name, min, max) {
  if (value === undefined || value === null || value === '') return fallback
  const number = typeof value === 'number' ? value : Number(String(value).trim())
  if (!Number.isFinite(number)) fail(Code.INVALID_ARGUMENT, '"' + name + '" must be a number, not ' + JSON.stringify(value) + '.')
  if (!Number.isInteger(number)) fail(Code.INVALID_ARGUMENT, '"' + name + '" must be a whole number, not ' + number + '.')
  if (number < min || number > max) {
    fail(Code.INVALID_ARGUMENT, '"' + name + '" must be between ' + min + ' and ' + max + '; got ' + number + '.')
  }
  return number
}

/** Clamp one number. */
export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

/** Normalize a rectangle argument. */
export function rectangle(value) {
  if (!value || typeof value !== 'object') return undefined
  const x = Number(value.x)
  const y = Number(value.y)
  const w = Number(value.w)
  const h = Number(value.h)
  if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) {
    fail(Code.INVALID_ARGUMENT, 'region must be {x, y, w, h} with positive w and h.')
  }
  return { x, y, w, h }
}

/** Capture one area and attach it when the routed model accepts images. */
export async function captureAndAttach(service, options) {
  const capture = await service.capture(options)
  const attached = await service.attachImage(capture)
  const value = {
    path: capture.path,
    format: capture.format,
    bytes: capture.bytes,
    image: { width: capture.width, height: capture.height },
    frame: capture.frame,
    scale: capture.scale,
  }
  if (attached) value.image = attached
  return value
}

/** Whether the routed model declares image input. */
export async function imageInputActive(exec, llm) {
  if (!llm) return false
  try {
    const config = exec?.agent?.session?.requestHeader?.()?.config
    const provider = config?.provider ?? exec?.agent?.options?.provider
    const model = config?.model ?? exec?.agent?.options?.model
    if (typeof provider !== 'string' || typeof model !== 'string') return false
    const info = await llm.resolveModelInfo(provider, model, exec.signal)
    return info?.inputModalities?.includes('image') === true
  } catch {
    return false
  }
}

/** Decide whether one capture should be attached for this call. */
export async function shouldAttach(service, exec, llm, requested) {
  const mode = service.config.capture.attach
  if (mode === 'never') return false
  if (requested === false) return false
  if (mode === 'always' || requested === true) return true
  return imageInputActive(exec, llm)
}

/**
 * Note that the session is locked: injected input still reaches the
 * compositor, but the lock surface owns the seat, so application windows
 * receive nothing. The value is attached to input results instead of failing,
 * because a lock can end at any moment.
 */
export async function lockedWarning(service, options = {}) {
  const locked = await service.locked(options).catch(() => false)
  return locked
    ? { locked: true, note: 'The session is locked: injected input reaches the lock surface, not application windows. Unlock the session first.' }
    : { locked: false }
}

/** Normalize a filter object for window lists. */
export function windowFilter(value) {
  if (!value || typeof value !== 'object') return undefined
  const filter = {}
  for (const key of ['class', 'title', 'workspace', 'monitor', 'address', 'pid']) {
    if (value[key] !== undefined) filter[key] = typeof value[key] === 'number' ? value[key] : String(value[key])
  }
  if (value.floating !== undefined) filter.floating = value.floating === true
  return filter
}

/**
 * The capture target implied by the arguments.
 *
 * `region` alone used to be accepted and ignored: the call returned the whole
 * monitor while the caller believed it had asked for a rectangle. A region now
 * selects itself, and a target that contradicts it is refused instead of winning.
 * @param {{ target?: string, region?: unknown }} args
 * @returns {string}
 */
export function regionImpliesTarget(args) {
  const target = typeof args.target === 'string' && args.target !== '' ? args.target : null
  const hasRegion = args.region !== undefined && args.region !== null
  if (hasRegion && (target === null || target === 'region')) return 'region'
  if (hasRegion && target !== 'region') {
    fail(Code.INVALID_ARGUMENT, 'region was given but target is "' + target + '"; use target "region", or drop region.')
  }
  return target ?? 'monitor'
}
