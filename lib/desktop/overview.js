/**
 * Overview: every visible window as one labelled contact sheet.
 *
 * Orientation is the expensive part of computer use: the model needs to know
 * which windows exist and what they look like before choosing one. This module
 * captures each window, scales it into a thumbnail with its title and class
 * burned in, and montages them into one image with the mapping back to logical
 * coordinates for every cell.
 * @module dsh-hyprland/desktop/overview
 */
import { Code, fail } from '../core/errors.js'
import { capture } from './capture.js'
import { resolveWaylandSocket } from '../hypr/instance.js'

const THUMB_WIDTH = 520
const PAD = 10
const LABEL_HEIGHT = 26

/** Run ImageMagick with optional stdin. */
async function magick(args, { input, env, timeoutMs = 20000 } = {}) {
  const { spawn } = await import('node:child_process')
  return new Promise((resolve) => {
    let child
    try {
      child = spawn('magick', args, { env, stdio: ['pipe', 'pipe', 'pipe'] })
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

function escapeDrawText(text) {
  return String(text).replace(/\\/g, '\\\\\\\\').replace(/'/g, "\\\\'").replace(/\n/g, ' ')
}

/**
 * Build one contact sheet of the current windows.
 * @param {any} service
 * @param {{ windows?: any[], maxWindows?: number, columns?: number, quality?: number, signal?: AbortSignal }} options
 */
export async function overview(service, options = {}) {
  const socket = await resolveWaylandSocket(service.config, service.env)
  const all = options.windows ?? (await service.windows({ signal: options.signal }))
  const { monitors } = await service.monitors({ signal: options.signal })

  const onScreen = all.filter((window) => {
    if (window.visible !== true) return false
    const at = window.at ?? { x: 0, y: 0 }
    const size = window.size ?? { w: 0, h: 0 }
    const width = Number(size.w ?? size.x ?? 0)
    const height = Number(size.h ?? size.y ?? 0)
    return monitors.some(
      (monitor) =>
        at.x < monitor.box.x + monitor.box.w &&
        at.y < monitor.box.y + monitor.box.h &&
        at.x + width > monitor.box.x &&
        at.y + height > monitor.box.y,
    )
  })

  const limit = Math.max(1, Math.min(12, Number(options.maxWindows) || 6))
  const picked = onScreen.slice(0, limit)
  if (picked.length === 0) fail(Code.CAPTURE_FAILED, 'No visible window intersects a monitor, so there is nothing to summarise.')

  const shots = []
  for (const window of picked) {
    const at = window.at ?? { x: 0, y: 0 }
    const size = window.size ?? { w: 0, h: 0 }
    const width = Number(size.w ?? size.x ?? 0)
    const height = Number(size.h ?? size.y ?? 0)
    if (!(width > 0 && height > 0)) continue
    try {
      const shot = await capture({
        waylandSocket: socket,
        env: service.env,
        region: { x: at.x, y: at.y, w: width, h: height },
        scale: 1,
        format: 'png',
        timeoutMs: service.config.timeouts.capture,
        maxBytes: 32 * 1024 * 1024,
        signal: options.signal,
      })
      const label = (window.class ?? '?') + ' — ' + (window.title ?? '')
      const text = escapeDrawText(label.slice(0, 90))
      const annotated = await magick(
        [
          'png:-',
          '-resize', THUMB_WIDTH + 'x' + Math.round((THUMB_WIDTH * 9) / 16) + '>',
          '-background', '#0b0f14',
          '-gravity', 'north',
          '-splice', '0x' + LABEL_HEIGHT,
          '-fill', '#89b4fa',
          '-pointsize', '15',
          '-annotate', '+8+6', text,
          'png:-',
        ],
        { input: shot.data, env: service.env },
      )
      if (annotated.ok && annotated.data.length > 0) {
        shots.push({ window, data: annotated.data, width: shot.width, height: shot.height })
      }
    } catch {
      /* a window that vanished mid-overview is skipped */
    }
  }
  if (shots.length === 0) fail(Code.CAPTURE_FAILED, 'No window could be captured for the overview.')

  const columns = Math.max(1, Math.min(4, Math.round(Number(options.columns) || (shots.length > 4 ? 3 : 2))))
  const rows = Math.ceil(shots.length / columns)
  const cellWidth = THUMB_WIDTH + PAD
  const cellHeight = Math.round((THUMB_WIDTH * 9) / 16) + LABEL_HEIGHT + PAD
  const sheetArgs = ['-background', '#0b0f14', '-gravity', 'northwest']
  for (let index = 0; index < shots.length; index += 1) sheetArgs.push('png:-')
  void rows
  void cellWidth
  void cellHeight
  sheetArgs.push('-tile', String(columns) + 'x', '-geometry', '+' + PAD + '+' + PAD, '-quality', String(options.quality ?? 80), 'jpeg:-')

  // Each input arrives on stdin one after another is not possible, so write the
  // thumbnails to a temporary directory and montage from there.
  const { mkdtemp, writeFile, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'dsh-overview-'))
  try {
    const files = []
    for (let index = 0; index < shots.length; index += 1) {
      const file = join(dir, String(index).padStart(2, '0') + '.png')
      await writeFile(file, shots[index].data)
      files.push(file)
    }
    const montage = await magick(
      ['montage', ...files, '-tile', String(columns) + 'x', '-geometry', '+' + PAD + '+' + PAD, '-background', '#0b0f14', '-quality', String(options.quality ?? 80), 'jpeg:-'],
      { env: service.env, timeoutMs: 20000 },
    )
    if (!montage.ok || montage.data.length === 0) {
      fail(Code.CAPTURE_FAILED, 'ImageMagick could not build the overview: ' + (montage.stderr.trim() || 'montage failed'))
    }
    const cells = shots.map((shot, index) => ({
      index,
      column: index % columns,
      row: Math.floor(index / columns),
      window: {
        address: shot.window.address,
        class: shot.window.class,
        title: shot.window.title,
        at: shot.window.at,
        size: shot.window.size,
        workspace: shot.window.workspace?.name ?? null,
      },
    }))
    return {
      data: montage.data,
      format: 'jpeg',
      mediaType: 'image/jpeg',
      columns,
      rows: Math.ceil(shots.length / columns),
      cell: { width: THUMB_WIDTH + PAD, height: Math.round((THUMB_WIDTH * 9) / 16) + LABEL_HEIGHT + PAD, padding: PAD, labelHeight: LABEL_HEIGHT },
      cells,
      hiddenWindows: all.length - picked.length,
      mapping: 'window logical origin = cells[i].window.at · thumbnail scale = cells[i].window.size.w / ' + THUMB_WIDTH,
    }
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}
