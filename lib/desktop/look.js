/**
 * Visual inspection pipeline: capture -> zoom -> grid -> crosshair -> encode.
 *
 * ImageMagick (magick) runs the pixel work: a point-filter upscale keeps text
 * crisp without inventing detail, a labelled grid maps image pixels back to
 * logical layout coordinates, and a crosshair shows where the pointer is. The
 * model reads the resulting image and converts any point with
 *
 *   layout = frame.xy + imagePixel / zoom
 * @module dsh-hyprland/desktop/look
 */
import { spawn } from 'node:child_process'
import { Code, fail } from '../core/errors.js'
import { capture, imageSize } from './capture.js'
import { resolveWaylandSocket } from '../hypr/instance.js'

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
  const maxEdge = Math.max(400, Math.min(4096, Number(options.maxEdge) || 1800))
  const quality = Math.max(1, Math.min(100, Number(options.quality) || 85))
  const waylandSocket = await resolveWaylandSocket(service.config, service.env)
  const shot = async (withCursor) => capture({
    waylandSocket,
    env: service.env,
    region: frame,
    scale: 'native',
    format: 'png',
    cursor: withCursor,
    signal: options.signal,
    timeoutMs: helperTimeout(service),
    maxBytes: service.config.capture.maxBytes,
  })
  // The probe reads the raw capture, so that capture never contains the cursor:
  // a cursor drawn over the sampled point changed the colour the caller read
  // back, which made "unaffected by grid, cursor or markers" untrue. The image
  // gets its own capture only when the cursor was asked for.
  const raw = await shot(false)
  const withCursor = options.cursorImage === true ? await shot(true).catch(() => null) : null
  // Native pixels per logical pixel (1.25 on a 1.25-scale monitor): the
  // reported scale makes every image pixel map back exactly.
  const pixelRatio = frame.w > 0 ? raw.width / frame.w : 1
  // The harness downscales huge images, so the effective scale is capped at
  // maxEdge. Report both the requested and the applied zoom instead of
  // silently enlarging less than asked.
  const affordable = maxEdge / (longest * pixelRatio)
  const zoom = Math.max(1, Math.floor(Math.min(requestedZoom, affordable) * 100) / 100)
  const scale = Math.floor(pixelRatio * zoom * 1000) / 1000
  const capped = zoom < requestedZoom
  const steps = ['capture native x' + Math.round(pixelRatio * 1000) / 1000]
  let data = (withCursor ?? raw).data
  let width = (withCursor ?? raw).width
  let height = raw.height
  let format = 'png'

  const magick = (await hasMagick(service.env)) && options.decorate !== false
  const cursor = await service.cursorPos({ signal: options.signal }).catch(() => null)
  const wantsDecoration =
    zoom > 1 ||
    options.grid !== false ||
    options.cursor !== false ||
    (Array.isArray(options.markers) && options.markers.length > 0) ||
    (Array.isArray(options.rectangles) && options.rectangles.length > 0) ||
    options.measure !== undefined
  if (magick && wantsDecoration) {
    const args = ['png:-']
    // Resize to the exact target size: a percentage would round differently
    // per axis and break the mapping by a pixel.
    args.push(
      '-filter', 'point', '-resize',
      Math.max(1, Math.round(frame.w * scale)) + 'x' + Math.max(1, Math.round(frame.h * scale)) + '!',
    )
    if (zoom !== 1) steps.push('zoom x' + zoom)
    const draws = []
    const gridSpacing = gridSpacingFor(options.grid, frame)
    const gridStyle = options.gridStyle === 'lines' || (typeof options.grid === 'string' && options.grid === 'lines') ? 'lines' : 'ticks'
    if (gridSpacing > 0) {
      if (gridStyle === 'lines') {
        // a full grid, for a schematic view where hiding content is fine
        for (let x = 0; x <= frame.w; x += gridSpacing) {
          const px = Math.round(x * scale)
          draws.push('line ' + px + ',0 ' + px + ',' + Math.round(frame.h * scale))
        }
        for (let y = 0; y <= frame.h; y += gridSpacing) {
          const py = Math.round(y * scale)
          draws.push('line 0,' + py + ' ' + Math.round(frame.w * scale) + ',' + py)
        }
        steps.push('grid lines ' + gridSpacing + 'px')
      } else {
        // Edge ticks mark the ruler without covering any content: a full line
        // would hide whatever sits on it, and a probe would read the line.
        const tick = Math.max(4, Math.round(5 * Math.min(scale, 3)))
        const width = Math.round(frame.w * scale)
        const height = Math.round(frame.h * scale)
        for (let x = 0; x <= frame.w; x += gridSpacing) {
          const px = Math.round(x * scale)
          draws.push('line ' + px + ',0 ' + px + ',' + tick)
          draws.push('line ' + px + ',' + height + ' ' + px + ',' + (height - tick))
        }
        for (let y = 0; y <= frame.h; y += gridSpacing) {
          const py = Math.round(y * scale)
          draws.push('line 0,' + py + ' ' + tick + ',' + py)
          draws.push('line ' + width + ',' + py + ' ' + (width - tick) + ',' + py)
        }
        steps.push('ruler ticks ' + gridSpacing + 'px')
      }
    }
    if (options.cursor !== false) {
      if (cursor && inside(cursor, frame)) {
        const cx = Math.round((cursor.x - frame.x) * scale)
        const cy = Math.round((cursor.y - frame.y) * scale)
        const arm = Math.round(10 * Math.min(scale, 4))
        const gap = Math.round(arm / 3)
        // an open crosshair: four short arms leave the centre pixel visible
        draws.push(
          'line ' + (cx - arm) + ',' + cy + ' ' + (cx - gap) + ',' + cy,
          'line ' + cx + ',' + (cy - arm) + ' ' + cx + ',' + (cy - gap),
          'line ' + (cx + gap) + ',' + cy + ' ' + (cx + arm) + ',' + cy,
          'line ' + cx + ',' + (cy + arm) + ' ' + cx + ',' + (cy + gap),
        )
        steps.push('cursor ' + Math.round(cursor.x) + ',' + Math.round(cursor.y))
      }
    }
    if (draws.length > 0) {
      args.push('-stroke', '#ff00ffaa', '-strokewidth', '1', '-fill', 'none', '-draw', draws.join(' '))
    }
    // caller overlays: markers, rectangles and one measurement
    const overlays = []
    for (const rectangle of Array.isArray(options.rectangles) ? options.rectangles : []) {
      // A null entry used to throw "Cannot read properties of null" instead of
      // naming the rectangle that is wrong.
      if (!rectangle || typeof rectangle !== 'object') {
        fail(Code.INVALID_ARGUMENT, 'A rectangle must be {x, y, w, h}, not ' + JSON.stringify(rectangle) + '.')
      }
      const x = Math.round((Number(rectangle.x) - frame.x) * scale)
      const y = Math.round((Number(rectangle.y) - frame.y) * scale)
      const w = Math.round(Number(rectangle.w) * scale)
      const h = Math.round(Number(rectangle.h) * scale)
      if (!(w > 0 && h > 0)) continue
      overlays.push('rectangle ' + x + ',' + y + ' ' + (x + w) + ',' + (y + h))
    }
    if (options.measure && options.measure.from && options.measure.to) {
      const from = options.measure.from
      const to = options.measure.to
      overlays.push(
        'line ' + Math.round((from.x - frame.x) * scale) + ',' + Math.round((from.y - frame.y) * scale) +
          ' ' + Math.round((to.x - frame.x) * scale) + ',' + Math.round((to.y - frame.y) * scale),
      )
      steps.push('measure')
    }
    for (const marker of Array.isArray(options.markers) ? options.markers : []) {
      const x = Math.round((Number(marker.x) - frame.x) * scale)
      const y = Math.round((Number(marker.y) - frame.y) * scale)
      const radius = Math.max(4, Math.round((Number(marker.size) || 9) * Math.min(scale, 3)))
      overlays.push('circle ' + x + ',' + y + ' ' + (x + radius) + ',' + y)
      overlays.push('line ' + (x - radius - 5) + ',' + y + ' ' + (x - radius) + ',' + y)
      overlays.push('line ' + (x + radius) + ',' + y + ' ' + (x + radius + 5) + ',' + y)
      overlays.push('line ' + x + ',' + (y - radius - 5) + ' ' + x + ',' + (y - radius))
      overlays.push('line ' + x + ',' + (y + radius) + ' ' + x + ',' + (y + radius + 5))
    }
    if (overlays.length > 0) {
      args.push('-stroke', '#ff00ffaa', '-strokewidth', '1', '-fill', 'none', '-draw', overlays.join(' '))
      steps.push('overlays')
    }
    const labels = gridLabels(frame, gridSpacing, scale)
    if (labels.length > 0) {
      args.push('-fill', '#ff66ff', '-pointsize', String(Math.max(10, Math.round(10 * Math.min(scale, 2.5)))))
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

  // Probe colours come from the raw capture, so a grid, crosshair or marker
  // can never change the value the caller reads back.
  let samples = null
  if (Array.isArray(options.probe) && options.probe.length > 0) {
    const { sampleImage } = await import('./pixel.js')
    const wanted = options.probe.slice(0, 16).map((point) => ({ x: Math.round(Number(point.x)), y: Math.round(Number(point.y)) }))
    const rawPoints = wanted.map((point) => ({
      x: Math.round((point.x - frame.x) * pixelRatio),
      y: Math.round((point.y - frame.y) * pixelRatio),
    }))
    const read = await sampleImage(service, raw.data, rawPoints)
    samples = read.map((entry, index) => ({
      point: wanted[index],
      imagePixel: rawPoints[index],
      hex: entry.hex,
      rgb: entry.rgb,
    }))
    steps.push('probe ' + samples.length)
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
    pixelRatio: Math.round(pixelRatio * 1000) / 1000,
    zoom,
    zoomRequested: requestedZoom,
    capped,
    scale,
    decorated: magick,
    ...(samples ? { samples } : {}),
    frame,
    pointer: cursor ?? null,
    mapping: 'layout = frame.xy + imagePixel / ' + scale,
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
/** Map one logical point into image pixels for a reported scale. */
export function mapPoint(frame, scale, point) {
  return {
    x: Math.round((Number(point.x) - frame.x) * scale),
    y: Math.round((Number(point.y) - frame.y) * scale),
  }
}
