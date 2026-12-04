/**
 * Screen capture through grim.
 *
 * grim is the only external process the control path spawns. Captures run at
 * scale 1 by default ("-s 1"), which makes one image pixel equal one logical
 * layout pixel, so the model can map a pixel to a click coordinate by adding
 * the returned frame origin. Native-scale captures are opt-in and return the
 * scale they used.
 * @module dsh-hyprland/desktop/capture
 */
import { spawn } from 'node:child_process'
import { mkdir, readdir, rm, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { Code, fail } from '../core/errors.js'
import { dependencyMessage, failMissing, hasProgram } from '../core/dependency.js'

/** Media type per capture format. */
const MEDIA_TYPES = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
}

/** Formats grim itself can encode; anything else is converted afterwards. */
const GRIM_FORMATS = new Set(['png', 'ppm', 'jpeg'])

/** Read PNG dimensions from the IHDR chunk. */
function pngSize(buffer) {
  if (buffer.length < 24) return null
  if (buffer.readUInt32BE(0) !== 0x89504e47) return null
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) }
}

/** Read JPEG dimensions by scanning for a start-of-frame marker. */
function jpegSize(buffer) {
  if (buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8) return null
  let offset = 2
  while (offset + 9 < buffer.length) {
    if (buffer[offset] !== 0xff) {
      offset += 1
      continue
    }
    const marker = buffer[offset + 1]
    if (marker === 0xd8 || marker === 0xd9) {
      offset += 2
      continue
    }
    const length = buffer.readUInt16BE(offset + 2)
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: buffer.readUInt16BE(offset + 5), width: buffer.readUInt16BE(offset + 7) }
    }
    offset += 2 + length
  }
  return null
}

/** Read WebP dimensions. */
function webpSize(buffer) {
  if (buffer.length < 30) return null
  if (buffer.subarray(0, 4).toString('ascii') !== 'RIFF') return null
  if (buffer.subarray(8, 12).toString('ascii') !== 'WEBP') return null
  const chunk = buffer.subarray(12, 16).toString('ascii')
  if (chunk === 'VP8X') {
    return { width: 1 + buffer.readUIntLE(24, 3), height: 1 + buffer.readUIntLE(27, 3) }
  }
  if (chunk === 'VP8 ') {
    return { width: buffer.readUInt16LE(26) & 0x3fff, height: buffer.readUInt16LE(28) & 0x3fff }
  }
  if (chunk === 'VP8L') {
    const bits = buffer.readUInt32LE(21)
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 }
  }
  return null
}

/** Image dimensions for a supported encoded payload. */
export function imageSize(buffer, format) {
  if (format === 'png') return pngSize(buffer)
  if (format === 'jpeg') return jpegSize(buffer)
  if (format === 'webp') return webpSize(buffer)
  return pngSize(buffer) ?? jpegSize(buffer) ?? webpSize(buffer)
}

/** Environment handed to grim. */
export function captureEnv(env, waylandSocket) {
  const out = { ...env }
  if (waylandSocket) {
    const slash = waylandSocket.lastIndexOf('/')
    out.XDG_RUNTIME_DIR = waylandSocket.slice(0, slash)
    out.WAYLAND_DISPLAY = waylandSocket.slice(slash + 1)
  }
  delete out.HYPRLAND_INSTANCE_SIGNATURE
  return out
}

/**
 * Run one grim capture.
 * @param {{ waylandSocket: string, env?: Record<string,string>, monitor?: string, region?: {x:number,y:number,w:number,h:number}, scale?: number|'native', format?: string, quality?: number, timeoutMs?: number, maxBytes?: number, grimPath?: string, signal?: AbortSignal }} options
 */
export async function capture(options) {
  const format = options.format ?? 'jpeg'
  if (!MEDIA_TYPES[format]) fail(Code.INVALID_ARGUMENT, 'Unsupported capture format "' + format + '". Use jpeg, png or webp.')
  const grimFormat = GRIM_FORMATS.has(format) ? format : 'png'
  const args = []
  if (options.cursor === true) args.push('-c')
  if (options.monitor) args.push('-o', options.monitor)
  if (options.region) {
    const region = options.region
    args.push('-g', Math.round(region.x) + ',' + Math.round(region.y) + ' ' + Math.round(region.w) + 'x' + Math.round(region.h))
  }
  if (options.scale !== 'native') args.push('-s', String(options.scale ?? 1))
  if (grimFormat === 'jpeg') {
    args.push('-t', 'jpeg')
    args.push('-q', String(options.quality ?? 80))
  } else if (grimFormat === 'png') {
    args.push('-t', 'png')
    if (Number.isFinite(options.pngLevel)) args.push('-l', String(Math.max(0, Math.min(9, options.pngLevel))))
  }
  args.push('-')
  // Checking grim first avoids a spawn that fails: a failed spawn fires error
  // without closing the pipe sockets, and the two of them keep the process
  // alive. A missing program is also NOT_SUPPORTED, not a capture that failed.
  const grimPath = options.grimPath ?? 'grim'
  if (!(await hasProgram(grimPath, options.env ?? process.env))) failMissing('grim')
  const result = await runGrim(grimPath, args, {
    env: captureEnv(options.env ?? process.env, options.waylandSocket),
    timeoutMs: options.timeoutMs ?? 6000,
    maxBytes: options.maxBytes ?? 8 * 1024 * 1024,
    signal: options.signal,
  })
  if (!result.ok) {
    const message = result.stderr.trim() || 'grim exited with code ' + result.code
    // A non-zero exit with a message from grim is a capture problem (the
    // geometry missed every output, the permission was refused); only a spawn
    // failure means the binary is missing, and only then is the install hint
    // true. It used to be appended to every failure.
    const missing = /ENOENT|not found|No such file/i.test(message) && result.code === null
    // The size limit is a different failure: the capture happened and was too
    // large. Reporting it as CAPTURE_FAILED told a caller the screen could not
    // be read when it could, and CAPTURE_TOO_LARGE was never thrown at all.
    if (/^(?:output|capture) exceeded \d+ bytes$/.test(message)) {
      fail(
        Code.CAPTURE_TOO_LARGE,
        'grim produced more than capture.maxBytes (' + String(options.maxBytes ?? 8 * 1024 * 1024) +
          ' bytes). Raise capture.maxBytes, lower capture.scale, or capture a region.',
      )
    }
    // grim missing is not a capture that failed: nothing tried to capture. It
    // reports NOT_SUPPORTED with the install command, like every other missing
    // program; CAPTURE_FAILED stays for a capture that was attempted.
    if (missing) failMissing('grim')
    fail(Code.CAPTURE_FAILED, 'grim could not capture the screen: ' + message)
   
  }
  let data = result.data
  if (!GRIM_FORMATS.has(format)) {
    // grim cannot encode this format; convert the PNG through ImageMagick.
    const converted = await runTool('magick', ['png:-', '-quality', String(options.quality ?? 80), format + ':-'], {
      input: data,
      env: options.env ?? process.env,
      timeoutMs: options.timeoutMs ?? 6000,
    })
    if (!converted.ok || converted.data.length === 0) {
      fail(Code.CAPTURE_FAILED, 'Could not encode the capture as ' + format + ': ' + (converted.stderr.trim() || 'magick failed'))
    }
    data = converted.data
  }
  const size = imageSize(data, format)
  if (!size) fail(Code.CAPTURE_FAILED, 'grim returned data that is not a recognizable ' + format + ' image.')
  return {
    data,
    format,
    mediaType: MEDIA_TYPES[format],
    width: size.width,
    height: size.height,
    bytes: data.length,
    scale: options.scale === 'native' ? 'native' : Number(options.scale ?? 1),
  }
}

/** Run a helper process with optional stdin and collect stdout. */
async function runTool(command, args, { input, env, timeoutMs = 8000, maxBytes = 64 * 1024 * 1024 } = {}) {
  const { spawn } = await import('node:child_process')
  return new Promise((resolve) => {
    let child
    try {
      child = spawn(command, args, { env, stdio: ['pipe', 'pipe', 'pipe'] })
    } catch (error) {
      resolve({ ok: false, data: Buffer.alloc(0), stderr: String(error?.message ?? error) })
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
      finish({ ok: false, data: Buffer.alloc(0), stderr: 'timeout after ' + timeoutMs + 'ms' })
    }, timeoutMs)
    child.stdout.on('data', (chunk) => {
      bytes += chunk.length
      if (bytes > maxBytes) {
        child.kill('SIGKILL')
        finish({ ok: false, data: Buffer.alloc(0), stderr: 'output exceeded ' + maxBytes + ' bytes' })
        return
      }
      chunks.push(chunk)
    })
    child.stderr.on('data', (chunk) => stderr.push(chunk))
    child.on('error', (error) => finish({ ok: false, data: Buffer.alloc(0), stderr: String(error?.message ?? error) }))
    child.on('close', (code) =>
      finish({ ok: code === 0, code, data: Buffer.concat(chunks), stderr: Buffer.concat(stderr).toString('utf8') }),
    )
    child.stdin.end(input)
  })
}

function runGrim(grimPath, args, { env, timeoutMs, maxBytes, signal }) {
  return new Promise((resolve) => {
    let child
    try {
      child = spawn(grimPath, args, { env, stdio: ['ignore', 'pipe', 'pipe'] })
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
      signal?.removeEventListener('abort', onAbort)
      // A spawn that failed (grim missing) fires error without ever closing the
      // pipe sockets, and three of them keep the process alive: a test that runs
      // the plugin once would hang instead of finishing.
      for (const stream of [child.stdin, child.stdout, child.stderr]) {
        try {
          stream?.destroy()
        } catch {
          /* already closed */
        }
      }
      resolve(result)
    }
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      finish({ ok: false, code: null, data: Buffer.alloc(0), stderr: 'grim timed out after ' + timeoutMs + 'ms' })
    }, timeoutMs)
    const onAbort = () => {
      child.kill('SIGKILL')
      finish({ ok: false, code: null, data: Buffer.alloc(0), stderr: 'aborted' })
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    child.stdout.on('data', (chunk) => {
      bytes += chunk.length
      if (bytes > maxBytes) {
        child.kill('SIGKILL')
        finish({ ok: false, code: null, data: Buffer.alloc(0), stderr: 'capture exceeded ' + maxBytes + ' bytes' })
        return
      }
      chunks.push(chunk)
    })
    child.stderr.on('data', (chunk) => stderr.push(chunk))
    child.on('error', (error) => {
      finish({ ok: false, code: null, data: Buffer.alloc(0), stderr: String(error?.message ?? error) })
    })
    child.on('close', (code) => {
      finish({
        ok: code === 0,
        code,
        data: Buffer.concat(chunks),
        stderr: Buffer.concat(stderr).toString('utf8'),
      })
    })
  })
}

/**
 * Persist one capture under the plugin cache directory.
 *
 * The name carries milliseconds, and the file is still created exclusively: ten
 * concurrent captures returned six distinct paths, so four of them wrote over an
 * earlier file. A collision now takes the next free suffix instead.
 */
export async function saveCapture(directory, captureResult) {
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const extension = captureResult.format === 'jpeg' ? 'jpg' : captureResult.format
  const { writeFile } = await import('node:fs/promises')
  // "wx" fails with EEXIST instead of overwriting, which is what makes the
  // retry below safe rather than a race of its own.
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const suffix = attempt === 0 ? '' : '-' + attempt
    const path = join(directory, 'hypr-' + stamp + suffix + '.' + extension)
    try {
      await writeFile(path, captureResult.data, { mode: 0o600, flag: 'wx' })
      return path
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error
    }
  }
  fail(Code.CAPTURE_FAILED, 'Could not find a free name for the capture in ' + directory + '.')
}

/** Delete everything but the newest `keep` capture files. */
export async function pruneCaptures(directory, keep) {
  if (!(keep >= 0)) return
  let names
  try {
    names = await readdir(directory)
  } catch {
    return
  }
  const files = []
  for (const name of names) {
    if (!/^hypr-.*\.(jpg|png|webp)$/.test(name)) continue
    const path = join(directory, name)
    try {
      files.push({ path, mtimeMs: (await stat(path)).mtimeMs })
    } catch {
      /* raced with another prune */
    }
  }
  files.sort((a, b) => b.mtimeMs - a.mtimeMs)
  for (const file of files.slice(keep)) {
    try {
      await rm(file.path, { force: true })
    } catch {
      /* best effort */
    }
  }
}
