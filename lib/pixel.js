/**
 * Pixel sampling: read the exact colour at a logical coordinate.
 *
 * Verifying state by colour is far cheaper than re-reading an image: a toggle
 * that turns green, a border that turns red, an overlay that dims the screen.
 * The sample is taken from a real grim capture, so it reflects what is
 * actually composited (blur, opacity, gamma included).
 * @module dsh-hyprland/pixel
 */
import { Code, fail } from './errors.js'
import { capture } from './capture.js'
import { resolveWaylandSocket } from './hypr/instance.js'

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
  const waylandSocket = await resolveWaylandSocket(service.config, service.env)
  const shot = await capture({
    waylandSocket,
    env: service.env,
    region: { x, y, w, h },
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
  return { ...colour, point: { x, y }, region: { x, y, w, h }, sampled: samplePoint ? 'average' : 'point' }
}
