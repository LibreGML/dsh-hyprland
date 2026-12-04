/**
 * Pixel sampling: read the exact colour at a logical coordinate.
 *
 * Verifying state by colour is far cheaper than re-reading an image: a toggle
 * that turns green, a border that turns red, an overlay that dims the screen.
 * The sample is taken from a real grim capture, so it reflects what is
 * actually composited (blur, opacity, gamma included).
 * @module dsh-hyprland/desktop/pixel
 */
import { Code, fail } from '../core/errors.js'
import { capture } from './capture.js'
import { resolveWaylandSocket } from '../hypr/instance.js'

/** Run a command with optional stdin. */
async function run(command, args, { input, env, timeoutMs = 8000 } = {}) {
  const { spawn } = await import('node:child_process')
  return new Promise((resolve) => {
    let child
    try {
      child = spawn(command, args, { env, stdio: ['pipe', 'pipe', 'pipe'] })
    } catch (error) {
      resolve({ ok: false, data: Buffer.alloc(0), stderr: String(error?.message ?? error) })
      return
    }
    const out = []
    const err = []
    let settled = false
    const finish = (result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      finish({ ok: false, data: Buffer.alloc(0), stderr: 'timeout' })
    }, timeoutMs)
    child.stdout.on('data', (chunk) => out.push(chunk))
    child.stderr.on('data', (chunk) => err.push(chunk))
    child.on('error', (error) => finish({ ok: false, data: Buffer.alloc(0), stderr: String(error?.message ?? error) }))
    child.on('close', (code) => finish({ ok: code === 0, code, data: Buffer.concat(out), stderr: Buffer.concat(err).toString('utf8') }))
    child.stdin.end(input)
  })
}

/** Parse ImageMagick's sRGB pixel text into a structured colour. */
export function parsePixel(text) {
  const match = String(text).match(/srgba?\(([^)]+)\)/i) ?? String(text).match(/rgba?\(([^)]+)\)/i)
  if (!match) return null
  const parts = match[1].split(',').map((part) => part.trim())
  const channel = (value) => {
    if (value.endsWith('%')) return Math.round((parseFloat(value) / 100) * 255)
    const number = parseFloat(value)
    if (!Number.isFinite(number)) return 0
    return number <= 1 && value.includes('.') ? Math.round(number * 255) : Math.round(number)
  }
  const r = channel(parts[0] ?? '0')
  const g = channel(parts[1] ?? '0')
  const b = channel(parts[2] ?? '0')
  const a = parts[3] === undefined ? 255 : channel(parts[3])
  const hex = '#' + [r, g, b].map((value) => value.toString(16).padStart(2, '0')).join('')
  return { hex, rgb: { r, g, b }, alpha: a }
}

/**
 * Sample many logical points in one capture.
 *
 * A single grim capture plus one ImageMagick pass reads every point, which
 * is what a verification loop needs: sample a row of pixels to find where a
 * border moved, or confirm several markers at once.
 */
export async function samplePixels(service, points, options = {}) {
  if (!Array.isArray(points) || points.length === 0) fail(Code.INVALID_ARGUMENT, "samplePixels needs at least one point.")
  // An entry that is null or a bare string used to throw the raw TypeError
  // "Cannot read properties of null (reading 'x')" at the caller, so the shape
  // is checked first and named as the argument that is wrong.
  const list = points.slice(0, 64).map((point, index) => {
    if (!point || typeof point !== 'object') {
      fail(Code.INVALID_ARGUMENT, 'Point ' + index + ' must be {x, y}, not ' + JSON.stringify(point) + '.')
    }
    return {
      x: Math.round(Number(point.x)),
      y: Math.round(Number(point.y)),
      w: Math.max(1, Math.round(Number(point.w) || 1)),
      h: Math.max(1, Math.round(Number(point.h) || 1)),
    }
  })
  for (const point of list) {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) fail(Code.INVALID_ARGUMENT, "Every samplePixels point needs a finite x and y.")
  }
  const minX = Math.min(...list.map((point) => point.x))
  const minY = Math.min(...list.map((point) => point.y))
  const maxX = Math.max(...list.map((point) => point.x + point.w))
  const maxY = Math.max(...list.map((point) => point.y + point.h))
  const waylandSocket = await resolveWaylandSocket(service.config, service.env)
  const shot = await capture({
    waylandSocket,
    env: service.env,
    region: { x: minX, y: minY, w: maxX - minX, h: maxY - minY },
    scale: 1,
    format: "png",
    timeoutMs: service.config.timeouts.capture,
    maxBytes: 16 * 1024 * 1024,
    signal: options.signal,
  })
  // A box must be averaged, not read at its first pixel: one resampled pixel
  // of a 21x21 area is not the area.
  const results = []
  for (const point of list) {
    const x = point.x - minX
    const y = point.y - minY
    const args = point.w > 1 || point.h > 1
      ? ["png:-", "-crop", point.w + "x" + point.h + "+" + x + "+" + y, "+repage", "-filter", "box", "-resize", "1x1!", "-format", "%[pixel:p{0,0}]", "info:"]
      : ["png:-", "-format", "%[pixel:p{" + x + "," + y + "}]", "info:"]
    const result = await run("magick", args, { input: shot.data, env: service.env, timeoutMs: 10000 })
    if (!result.ok) fail(Code.CAPTURE_FAILED, "ImageMagick could not read a sampled pixel: " + (result.stderr.trim() || "failed"))
    const value = (String(result.data.toString("utf8")).match(/s?rgba?\([^)]+\)/g) ?? [])[0]
    results.push({ point: { x: point.x, y: point.y, w: point.w, h: point.h }, ...(parsePixel(value) ?? { hex: null, rgb: null, alpha: null }) })
  }
  return results
}

/**
 * Read pixels from an image already captured, in image coordinates.
 *
 * This is how a reported mapping is checked: the same logical point is read
 * from the capture at (point - frame) * scale, optionally averaging a box.
 */
export async function sampleImage(service, image, points, options = {}) {
  const list = (Array.isArray(points) ? points : [points]).slice(0, 64).map((point) => ({
    x: Math.round(Number(point.x)),
    y: Math.round(Number(point.y)),
    w: Math.max(1, Math.round(Number(point.w) || 1)),
    h: Math.max(1, Math.round(Number(point.h) || 1)),
  }))
  const results = []
  for (const point of list) {
    const args =
      point.w > 1 || point.h > 1
        ? ["png:-", "-crop", point.w + "x" + point.h + "+" + point.x + "+" + point.y, "+repage", "-filter", "box", "-resize", "1x1!", "-format", "%[pixel:p{0,0}]", "info:"]
        : ["png:-", "-format", "%[pixel:p{" + point.x + "," + point.y + "}]", "info:"]
    const result = await run("magick", args, { input: image, env: service.env, timeoutMs: options.timeoutMs ?? 10000 })
    if (!result.ok) fail(Code.CAPTURE_FAILED, "ImageMagick could not read the image: " + (result.stderr.trim() || "failed"))
    const value = (String(result.data.toString("utf8")).match(/s?rgba?\([^)]+\)/g) ?? [])[0]
    results.push({ point, ...(parsePixel(value) ?? { hex: null, rgb: null, alpha: null }) })
  }
  return results
}
/**
 * Sample one logical point, or the average of a logical rectangle.
 * @param {any} service
 * @param {{ x: number, y: number, w?: number, h?: number, average?: boolean, signal?: AbortSignal }} options
 */
export async function samplePixel(service, options) {
  const x = Math.round(Number(options.x))
  const y = Math.round(Number(options.y))
  const w = Math.max(1, Math.round(Number(options.w) || 1))
  const h = Math.max(1, Math.round(Number(options.h) || 1))
  if (!Number.isFinite(x) || !Number.isFinite(y)) fail(Code.INVALID_ARGUMENT, 'samplePixel needs a finite x and y.')
  // A cursor can sit at a stale position on a hidden workspace, outside every
  // output, and grim then refuses the geometry. Clamp into the layout instead.
  const box = await service.layoutBox({ signal: options.signal }).catch(() => null)
  let sx = x
  let sy = y
  let clamped = false
  if (box && box.w > 0 && box.h > 0) {
    sx = Math.min(box.x + box.w - 1, Math.max(box.x, x))
    sy = Math.min(box.y + box.h - 1, Math.max(box.y, y))
    clamped = sx !== x || sy !== y
  }
  const waylandSocket = await resolveWaylandSocket(service.config, service.env)
  const shot = await capture({
    waylandSocket,
    env: service.env,
    region: { x: sx, y: sy, w, h },
    scale: 1,
    format: 'png',
    timeoutMs: service.config.timeouts.capture,
    maxBytes: 16 * 1024 * 1024,
    signal: options.signal,
  })
  const samplePoint = options.average === true || w > 1 || h > 1
  const args = samplePoint
    ? ['png:-', '-filter', 'box', '-resize', '1x1!', '-format', '%[pixel:p{0,0}]', 'info:']
    : ['png:-', '-format', '%[pixel:p{0,0}]', 'info:']
  const result = await run('magick', args, { input: shot.data, env: service.env, timeoutMs: 8000 })
  if (!result.ok) {
    fail(Code.CAPTURE_FAILED, 'ImageMagick could not read the sampled pixel: ' + (result.stderr.trim() || 'failed'))
  }
  const colour = parsePixel(result.data.toString('utf8'))
  if (!colour) fail(Code.CAPTURE_FAILED, 'ImageMagick returned an unreadable pixel: ' + result.data.toString('utf8').slice(0, 80))
  return { ...colour, point: { x: sx, y: sy }, region: { x: sx, y: sy, w, h }, ...(clamped ? { clamped: true } : {}), sampled: samplePoint ? 'average' : 'point' }
}
