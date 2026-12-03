/**
 * Screen recording, driven by wf-recorder.
 *
 * A recording is a session, not an action: it starts, runs for a while and stops,
 * so the child process and the output path outlive one tool call. The state lives
 * here rather than in the tool, so a second call finds the recording the first
 * one started.
 *
 * Measured on wf-recorder 0.6.0: SIGINT stops it in about 30 ms with exit code
 * 0 and a complete file; -o is required when more than one output is attached
 * (without it wf-recorder waits on stdin for a number); -r is the framerate and
 * -g takes logical coordinates while the file carries physical pixels.
 * @module dsh-hyprland/desktop/record
 */
import { spawn } from 'node:child_process'
import { mkdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { Code, fail } from '../core/errors.js'
import { which } from './act.js'

/** The recording this machine runs, keyed by the service that owns it. */
const sessions = new WeakMap()

/** The container names a caller may ask for. */
const FORMATS = { mp4: 'mp4', mkv: 'matroska', webm: 'webm' }

/** Where a recording goes when the caller does not name a file. */
export function defaultRecordingDir(env = process.env) {
  const videos = env.XDG_VIDEOS_DIR
  if (videos) return videos
  return join(env.HOME ?? homedir(), 'Videos')
}

/** A timestamped file name, so two recordings never collide. */
export function recordingPath(dir, format, now = new Date()) {
  const pad = (value) => String(value).padStart(2, '0')
  const stamp =
    now.getFullYear() + pad(now.getMonth() + 1) + pad(now.getDate()) + '-' +
    pad(now.getHours()) + pad(now.getMinutes()) + pad(now.getSeconds())
  return join(dir, 'recording-' + stamp + '.' + format)
}

/** Format the wf-recorder arguments one recording needs. */
export function recordingArgs(options) {
  const args = ['-f', options.path]
  if (options.target === 'region') {
    args.push('-g', options.region.x + ',' + options.region.y + ' ' + options.region.w + 'x' + options.region.h)
  } else {
    // -o is not optional: with two outputs attached wf-recorder asks on stdin
    // which one to capture and waits for a number.
    args.push('-o', options.monitor)
  }
  if (options.framerate > 0) args.push('-r', String(options.framerate))
  if (options.codec !== 'auto') args.push('-c', options.codec)
  if (options.audio === true) args.push(options.audioDevice ? '-a' + options.audioDevice : '-a')
  return args
}

/**
 * Start one recording.
 *
 * The output is always named: wf-recorder with more than one output attached
 * asks on stdin which one to capture, and a recording that hangs waiting for a
 * number reads exactly like a working one.
 */
export async function startRecording(service, options = {}, signal) {
  const env = service.env ?? process.env
  if (sessions.has(service)) {
    const current = sessions.get(service)
    fail(Code.INVALID_ARGUMENT, 'A recording is already running: ' + current.path + '. Stop it first.')
  }
  const settings = service.config.record ?? {}
  if (settings.enabled === false) fail(Code.BLOCKED, 'Recording is disabled by the "record.enabled" option.')
  const binary = await which('wf-recorder', env)
  if (!binary) {
    fail(Code.NOT_SUPPORTED, 'wf-recorder is not installed, so the screen cannot be recorded. Install it with: sudo pacman -S wf-recorder')
  }
  const format = String(options.format ?? settings.format ?? 'mp4').toLowerCase()
  if (!FORMATS[format]) fail(Code.INVALID_ARGUMENT, 'Unsupported recording format "' + format + '". Use: ' + Object.keys(FORMATS).join(', ') + '.')
  const target = options.target ?? 'monitor'
  if (target !== 'monitor' && target !== 'region') fail(Code.INVALID_ARGUMENT, 'target must be "monitor" or "region".')
  if (target === 'region') {
    const region = options.region
    if (!region || typeof region !== 'object') fail(Code.INVALID_ARGUMENT, 'target:"region" requires region {x, y, w, h}.')
    for (const key of ['x', 'y', 'w', 'h']) {
      if (!Number.isFinite(Number(region[key]))) fail(Code.INVALID_ARGUMENT, 'region.' + key + ' must be a number.')
    }
    if (Number(region.w) <= 0 || Number(region.h) <= 0) fail(Code.INVALID_ARGUMENT, 'region.w and region.h must be positive.')
  }
  let monitor = typeof options.monitor === 'string' && options.monitor !== '' ? options.monitor : null
  if (target === 'monitor' && monitor === null) {
    const { monitors } = await service.monitors({ signal })
    const focused = monitors.find((entry) => entry.focused === true)
    if (!focused) fail(Code.INVALID_ARGUMENT, 'No monitor is focused, so the output is unclear. Pass monitor.')
    monitor = focused.name
  }
  const dir = options.dir ?? (typeof settings.dir === 'string' && settings.dir !== '' ? settings.dir : defaultRecordingDir(env))
  const path = options.path !== undefined ? String(options.path) : recordingPath(dir, format)
  if (!isAbsolute(path)) fail(Code.INVALID_ARGUMENT, 'path must be absolute: ' + path)
  try {
    mkdirSync(dirname(path), { recursive: true })
  } catch (error) {
    fail(Code.INVALID_ARGUMENT, 'The output directory cannot be created: ' + String(error?.message ?? error))
  }
  const framerate = Math.max(0, Math.min(240, Math.round(Number(options.framerate ?? settings.framerate ?? 0))))
  const codec = String(options.codec ?? settings.codec ?? 'auto')
  const audioDevice = options.audioDevice ?? settings.audioDevice ?? ''
  const audio = options.audio === true || (options.audio === undefined && settings.audio === true)
  const args = recordingArgs({ path, target, monitor, region: options.region, framerate, codec, audio, audioDevice })
  if (service.config.dryRun) {
    return { dryRun: true, would: { action: 'start', path, format, args, monitor, target, audio, framerate, codec } }
  }
  const child = spawn(binary, args, { stdio: ['ignore', 'pipe', 'pipe'] })
  const state = { path, format, target, monitor, audio, framerate, codec, startedAt: Date.now(), child, stderr: '', exit: null }
  // wf-recorder reports its failures on stderr, so the tail is the only
  // diagnostic a caller has to act on.
  child.stderr.on('data', (chunk) => {
    state.stderr = (state.stderr + chunk.toString()).slice(-4096)
  })
  child.on('exit', (code, signal) => { state.exit = { code, signal } })
  child.on('error', (error) => { state.exit = { code: null, signal: null, error: String(error?.message ?? error) } })
  sessions.set(service, state)
  // A recording that died within 300 ms must not be reported as started:
  // wf-recorder can refuse the geometry or the codec and exit at once.
  await new Promise((resolve) => setTimeout(resolve, 300))
  if (state.exit !== null) {
    sessions.delete(service)
    fail(Code.CAPTURE_FAILED, 'wf-recorder stopped immediately: ' + (state.stderr.trim().slice(-300) || state.exit.error || 'no output'))
  }
  return {
    action: 'start',
    recording: true,
    pid: child.pid,
    path,
    format,
    target,
    monitor: target === 'monitor' ? monitor : null,
    audio,
    framerate,
    codec,
    startedAt: new Date(state.startedAt).toISOString(),
  }
}

/**
 * Stop the recording this service is running.
 *
 * SIGINT is what wf-recorder documents, and it finishes the file: measured, it
 * stopped in about 30 ms with exit code 0. A child that ignores it is escalated
 * to SIGTERM and then SIGKILL, and the reply says the file may be incomplete
 * instead of claiming a clean stop.
 */
export async function stopRecording(service, options = {}) {
  const state = sessions.get(service)
  if (!state) fail(Code.INVALID_ARGUMENT, 'Nothing is being recorded, so there is nothing to stop.')
  const signal = options.signal
  const timeoutMs = Math.max(1000, Math.min(60000, Number(service.config.record?.stopTimeoutMs) || 10000))
  if (service.config.dryRun) {
    sessions.delete(service)
    return { dryRun: true, would: { action: 'stop', path: state.path } }
  }
  const stop = (name) => {
    try {
      state.child.kill(name)
    } catch {
      /* already gone */
    }
  }
  stop('SIGINT')
  const outcome = await new Promise((resolve) => {
    let settled = false
    const finish = (value) => {
      if (settled) return
      settled = true
      clearTimeout(soft)
      clearTimeout(hard)
      resolve(value)
    }
    const soft = setTimeout(() => {
      stop('SIGTERM')
      hard = setTimeout(() => {
        // SIGKILL leaves a truncated file: the reply says so instead of
        // reporting a clean stop.
        stop('SIGKILL')
        finish({ complete: false, escalated: 'SIGKILL' })
      }, 2000)
    }, timeoutMs)
    let hard
    state.child.on('exit', () => finish({ complete: true }))
    state.child.on('error', () => finish({ complete: false, escalated: 'error' }))
    if (signal) signal.addEventListener('abort', () => finish({ complete: false, escalated: 'abort' }), { once: true })
  })
  sessions.delete(service)
  // Wait for the muxer to flush: an exit event is reported before the file
  // handle is closed on some systems, so a size read can still be short.
  await new Promise((resolve) => setTimeout(resolve, 120))
  const bytes = fileSize(state.path)
  const value = {
    action: 'stop',
    recording: false,
    path: state.path,
    bytes,
    durationMs: Date.now() - state.startedAt,
    complete: outcome.complete,
    format: state.format,
    target: state.target,
  }
  if (outcome.escalated) value.escalated = outcome.escalated
  if (!outcome.complete) value.note = 'The recording was killed before wf-recorder finished the file, so it may be unplayable.'
  const detail = await probeRecording(state.path, service.env ?? process.env)
  if (detail.probed) value.video = detail.video
  if (detail.probed && detail.audio) value.audio = detail.audio
  if (!detail.probed) value.probed = false
  return value
}

/** Read the recording this service is running, if any. */
export function recordingStatus(service) {
  const state = sessions.get(service)
  if (!state) return { action: 'status', recording: false }
  return {
    action: 'status',
    recording: state.exit === null,
    pid: state.child.pid,
    path: state.path,
    format: state.format,
    target: state.target,
    audio: state.audio,
    durationMs: Date.now() - state.startedAt,
    bytes: fileSize(state.path),
    exited: state.exit !== null,
  }
}

/** Read a finished file with ffprobe, without failing when it is missing. */
export async function probeRecording(path, env = process.env) {
  const binary = await which('ffprobe', env)
  if (!binary) return { probed: false, error: 'ffprobe is not installed.' }
  const args = ['-v', 'error', '-show_entries', 'format=duration,size:stream=codec_name,codec_type,width,height,avg_frame_rate,channels', '-of', 'json', path]
  const result = await runProbe(binary, args, env)
  if (!result.ok) return { probed: false, error: result.stderr.trim().slice(0, 200) }
  try {
    const parsed = JSON.parse(result.stdout)
    const streams = parsed.streams ?? []
    const video = streams.find((stream) => stream.codec_type === 'video')
    const audio = streams.find((stream) => stream.codec_type === 'audio')
    const value = { probed: true, durationMs: Math.round(Number(parsed.format?.duration ?? 0) * 1000), bytes: Number(parsed.format?.size ?? 0) }
    if (video) {
      value.video = { codec: video.codec_name, width: Number(video.width), height: Number(video.height) }
      const rate = String(video.avg_frame_rate ?? '')
      const [num, den] = rate.split('/').map(Number)
      if (Number.isFinite(num) && Number.isFinite(den) && den > 0) value.video.fps = Math.round((num / den) * 100) / 100
    }
    if (audio) value.audio = { codec: audio.codec_name, channels: Number(audio.channels) }
    return value
  } catch (error) {
    return { probed: false, error: 'ffprobe returned unreadable JSON: ' + String(error?.message ?? error) }
  }
}

/** A finished file's size, or null when it does not exist yet. */
export function fileSize(path) {
  try {
    return statSync(path).size
  } catch {
    return null
  }
}

/** Run ffprobe to completion, keeping its output. */
function runProbe(binary, args, env) {
  return new Promise((resolve) => {
    let child
    try {
      child = spawn(binary, args, { env, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (error) {
      resolve({ ok: false, stdout: '', stderr: String(error?.message ?? error) })
      return
    }
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('error', (error) => resolve({ ok: false, stdout, stderr: String(error?.message ?? error) }))
    child.on('close', (code) => resolve({ ok: code === 0, stdout, stderr }))
  })
}

/** Stop any recording this service owns, for teardown. */
export function closeRecording(service) {
  const state = sessions.get(service)
  if (!state) return
  try {
    state.child.kill('SIGINT')
  } catch {
    /* already gone */
  }
  sessions.delete(service)
}
