/**
 * Visual inspection pipeline: capture -> zoom -> grid -> crosshair -> encode.
 *
 * ImageMagick (magick) runs the pixel work: a point-filter upscale keeps text
 * crisp without inventing detail, a labelled grid maps image pixels back to
 * logical layout coordinates, and a crosshair shows where the pointer is. The
 * model reads the resulting image and converts any point with
 *
 *   layout = frame.xy + imagePixel / zoom
 * @module dsh-hyprland/look
 */
import { spawn } from 'node:child_process'
import { Code, fail } from './errors.js'
import { capture, imageSize } from './capture.js'
import { resolveWaylandSocket } from './hypr/instance.js'

/** Run one command with an optional binary stdin and collect its stdout. */
function run(command, args, { input, timeoutMs = 15000, maxBytes = 32 * 1024 * 1024, env = process.env } = {}) {
  return new Promise((resolve) => {
    let child
    try {
      child = spawn(command, args, { env, stdio: ['pipe', 'pipe', 'pipe'] })
    } catch (error) {
      resolve({ ok: false, code: null, data: Buffer.alloc(0), stderr: String(error?.message ?? error) })
      return
    }
    const chunks = []
    const stderr = []
    let bytes = 0
    let settled = false
    const finish = (result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      finish({ ok: false, code: null, data: Buffer.alloc(0), stderr: 'timeout after ' + timeoutMs + 'ms' })
    }, timeoutMs)
    child.stdout.on('data', (chunk) => {
      bytes += chunk.length
      if (bytes > maxBytes) {
        child.kill('SIGKILL')
        finish({ ok: false, code: null, data: Buffer.alloc(0), stderr: 'output exceeded ' + maxBytes + ' bytes' })
        return
      }
      chunks.push(chunk)
    })
    child.stderr.on('data', (chunk) => stderr.push(chunk))
    child.on('error', (error) => finish({ ok: false, code: null, data: Buffer.alloc(0), stderr: String(error?.message ?? error) }))
    child.on('close', (code) =>
      finish({ ok: code === 0, code, data: Buffer.concat(chunks), stderr: Buffer.concat(stderr).toString('utf8') }),
    )
    if (input !== undefined) child.stdin.end(input)
    else child.stdin.end()
  })
}

/** Whether ImageMagick is available (checked once). */
let magickProbe = null
async function hasMagick(env) {
  if (magickProbe !== null) return magickProbe
  const result = await run('magick', ['-version'], { env, timeoutMs: 4000 })
  magickProbe = result.ok
  return magickProbe
}

/** Logical rectangle covered by one look target. */
export async function targetFrame(service, options = {}) {
  const target = options.target ?? 'monitor'
  if (target === 'monitor') {
    const { monitors, focused } = await service.monitors(options)
    const monitor = options.monitor
      ? monitors.find((item) => item.name === String(options.monitor) || String(item.id) === String(options.monitor))
      : focused ?? monitors[0]
    if (!monitor) fail(Code.INVALID_ARGUMENT, 'No monitor matched "' + String(options.monitor ?? 'focused') + '".')
    return { frame: { ...monitor.box }, monitor, target }
  }
  if (target === 'window') {
    if (!options.window) fail(Code.INVALID_ARGUMENT, 'target "window" requires a window selector.')
    const window = await service.findWindow(String(options.window), options)
    if (!window) fail(Code.WINDOW_NOT_FOUND, 'No window matched "' + options.window + '".')
    if (window.visible !== true) {
      fail(Code.CAPTURE_FAILED, 'Window "' + options.window + '" is not visible (hidden, minimized or on a hidden special workspace); show it first.')
    }
    const at = window.at ?? { x: 0, y: 0 }
    const size = window.size ?? { w: 0, h: 0 }
    const width = Number(size.w ?? size.x ?? 0)
    const height = Number(size.h ?? size.y ?? 0)
    return { frame: { x: at.x, y: at.y, w: width, h: height }, window, target }
  }
  if (target === 'region') {
    const region = options.region
    if (!region) fail(Code.INVALID_ARGUMENT, 'target "region" requires region {x,y,w,h}.')
    return { frame: { x: Number(region.x), y: Number(region.y), w: Number(region.w), h: Number(region.h) }, target }
  }
  if (target === 'all') {
    const box = await service.layoutBox(options)
    return { frame: { ...box }, target }
  }
  fail(Code.INVALID_ARGUMENT, 'Unknown look target "' + target + '". Use monitor, window, region or all.')
}

/**
 * Capture and decorate one logical rectangle.
 * @param {any} service
 * @param {{ frame: {x:number,y:number,w:number,h:number}, zoom?: number, grid?: number|boolean, cursor?: boolean, quality?: number, format?: string, signal?: AbortSignal }} options
 */
export async function inspectRegion(service, options) {
  const frame = options.frame
  if (!(frame.w > 0 && frame.h > 0)) fail(Code.INVALID_ARGUMENT, 'The look region is empty.')
  const requestedZoom = Math.max(1, Math.min(8, Number(options.zoom) || 1))
  const longest = Math.max(frame.w, frame.h)
  const maxEdge = Math.max(400, Math.min(2400, Number(options.maxEdge) || 1800))
  const zoom = Math.max(1, Math.floor(Math.min(requestedZoom, maxEdge / longest) * 100) / 100)
  const quality = Math.max(1, Math.min(100, Number(options.quality) || 85))
  const waylandSocket = await resolveWaylandSocket(service.config, service.env)
  const raw = await capture({
    waylandSocket,
    env: service.env,
    region: frame,
    scale: 1,
    format: 'png',
    cursor: options.cursorImage === true,
    signal: options.signal,
    timeoutMs: helperTimeout(service),
    maxBytes: service.config.capture.maxBytes,
  })
  const steps = []
  let data = raw.data
  let width = raw.width
  let height = raw.height
  let format = 'png'

  const magick = await hasMagick(service.env)
  const wantsDecoration = zoom > 1 || options.grid !== false || options.cursor !== false
  if (magick && wantsDecoration) {
    const args = ['png:-']
    if (zoom > 1) {
      args.push('-filter', 'point', '-resize', Math.round(zoom * 100) + '%')
      steps.push('zoom x' + zoom)
    }
    const draws = []
    const gridSpacing = gridSpacingFor(options.grid, frame)
    if (gridSpacing > 0) {
      const step = gridSpacing * zoom
      for (let x = 0; x <= frame.w; x += gridSpacing) draws.push('line ' + Math.round(x * zoom) + ',0 ' + Math.round(x * zoom) + ',' + Math.round(frame.h * zoom))
      for (let y = 0; y <= frame.h; y += gridSpacing) draws.push('line 0,' + Math.round(y * zoom) + ' ' + Math.round(frame.w * zoom) + ',' + Math.round(y * zoom))
      steps.push('grid ' + gridSpacing + 'px')
      void step
    }
    if (options.cursor !== false) {
      const cursor = await service.cursorPos({ signal: options.signal }).catch(() => null)
      if (cursor && inside(cursor, frame)) {
        const cx = Math.round((cursor.x - frame.x) * zoom)
        const cy = Math.round((cursor.y - frame.y) * zoom)
        const arm = Math.round(12 * zoom)
        draws.push('line ' + (cx - arm) + ',' + cy + ' ' + (cx + arm) + ',' + cy)
        draws.push('line ' + cx + ',' + (cy - arm) + ' ' + cx + ',' + (cy + arm))
        steps.push('crosshair')
      }
    }
    if (draws.length > 0) {
      args.push('-stroke', '#ff00ffaa', '-strokewidth', '1', '-fill', 'none', '-draw', draws.join(' '))
    }
    const labels = gridLabels(frame, gridSpacing, zoom)
    if (labels.length > 0) {
      args.push('-fill', '#ff66ff', '-pointsize', String(Math.max(10, Math.round(9 * Math.min(zoom, 3)))))
      for (const label of labels) args.push('-draw', label)
    }
    args.push('png:-')
    const decorated = await run('magick', args, { input: data, env: service.env, timeoutMs: 15000 })
    if (decorated.ok && decorated.data.length > 0) {
      data = decorated.data
      const size = imageSize(data, 'png')
      if (size) {
        width = size.width
        height = size.height
      }
    } else {
      steps.push('decoration skipped: ' + (decorated.stderr.trim().slice(0, 80) || 'magick failed'))
    }
  }

  if (options.format !== 'png') {
    if (magick) {
      const encoded = await run('magick', ['png:-', '-quality', String(quality), 'jpeg:-'], {
        input: data,
        env: service.env,
        timeoutMs: 15000,
      })
      if (encoded.ok && encoded.data.length > 0) {
        data = encoded.data
        format = 'jpeg'
      }
    }
  }

  return {
    data,
    format,
    mediaType: format === 'png' ? 'image/png' : 'image/jpeg',
    width,
    height,
    zoom,
    frame,
    steps,
  }
}

function helperTimeout(service) {
  return service.config.timeouts.capture
}

function inside(point, frame) {
  return point.x >= frame.x && point.y >= frame.y && point.x < frame.x + frame.w && point.y < frame.y + frame.h
}

/** Grid spacing in logical pixels for one region. */
export function gridSpacingFor(grid, frame) {
  if (grid === false) return 0
  if (typeof grid === 'number' && Number.isFinite(grid) && grid > 0) return Math.max(10, Math.min(400, grid))
  const longest = Math.max(frame.w, frame.h)
  const target = longest / 8
  const candidates = [10, 20, 25, 50, 100, 200, 250, 500]
  for (const candidate of candidates) if (candidate >= target) return candidate
  return 500
}

/** Coordinate labels along the top and left edge of one grid. */
export function gridLabels(frame, spacing, zoom) {
  if (!(spacing > 0)) return []
  const labels = []
  const maxLabels = 24
  let count = 0
  for (let x = 0; x <= frame.w && count < maxLabels; x += spacing) {
    labels.push("text " + Math.round(x * zoom + 3) + "," + Math.round(13 * Math.min(zoom, 2)) + " '" + Math.round(frame.x + x) + "'")
    count += 1
  }
  count = 0
  for (let y = spacing; y <= frame.h && count < maxLabels; y += spacing) {
    labels.push("text 3," + Math.round(y * zoom - 3) + " '" + Math.round(frame.y + y) + "'")
    count += 1
  }
  return labels
}

/** Split one frame into tiles (cols x rows). */
export function tileFrames(frame, cols, rows) {
  const n = Math.max(1, Math.min(4, Math.round(cols) || 1))
  const m = Math.max(1, Math.min(4, Math.round(rows) || 1))
  const tileWidth = Math.ceil(frame.w / n)
  const tileHeight = Math.ceil(frame.h / m)
  const tiles = []
  for (let row = 0; row < m; row += 1) {
    for (let col = 0; col < n; col += 1) {
      const x = frame.x + col * tileWidth
      const y = frame.y + row * tileHeight
      const w = Math.min(tileWidth, frame.x + frame.w - x)
      const h = Math.min(tileHeight, frame.y + frame.h - y)
      if (w > 0 && h > 0) tiles.push({ x, y, w, h })
    }
  }
  return tiles
}