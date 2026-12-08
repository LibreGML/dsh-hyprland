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
import { accessSync, constants, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { Code, fail } from '../core/errors.js'
import { optionalInteger } from '../tools/helpers.js'
import { dependencyMessage, failMissing } from '../core/dependency.js'
import { which } from './act.js'

/** The recording this machine runs, keyed by the service that owns it. */
const sessions = new WeakMap()

/**
 * The last recording that ended, kept after its session is gone.
 *
 * A recording that stops itself (record.maxDurationMs, record.maxBytes) deletes
 * its session, and a caller that asks afterwards would read "nothing was
 * recorded" with no hint that a limit stopped it.
 */
const finished = new WeakMap()

// A container holds only some codecs, and the check below has to know which:
// webm has no H.264, so wf-recorder fails at the muxer with a message that
// names neither the codec nor the container.
const CODECS = {
  mp4: ['libx264', 'libx265', 'h264_vaapi', 'hevc_vaapi', 'libaom-av1', 'av1_vaapi'],
  mkv: ['libx264', 'libx265', 'h264_vaapi', 'hevc_vaapi', 'libvpx-vp9', 'libaom-av1', 'av1_vaapi'],
  webm: ['libvpx', 'libvpx-vp9', 'libaom-av1'],
}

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
  const pad = (value, width = 2) => String(value).padStart(width, '0')
  // Milliseconds are part of the name: whole seconds made two starts in
  // one second return the same path, and the second overwrote the first
  // recording. The width is fixed so the names still sort by time.
  const stamp =
    now.getFullYear() + pad(now.getMonth() + 1) + pad(now.getDate()) + '-' +
    pad(now.getHours()) + pad(now.getMinutes()) + pad(now.getSeconds()) + '-' +
    pad(now.getMilliseconds(), 3)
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
  // audioDevice only reaches wf-recorder through -a, so passing it without
  // audio silently recorded a video with no sound at all.
  if (options.audio !== true && options.audioDevice !== undefined && String(options.audioDevice) !== '') {
    fail(Code.INVALID_ARGUMENT, 'audioDevice requires audio:true: without -a wf-recorder records no sound at all.')
  }
  if (options.framerate > 0) args.push('-r', String(options.framerate))
  if (options.codec !== 'auto') {
    // The container comes from format when it is given and from the file name
    // otherwise: recordingArgs is public, and a caller that names the path
    // /a.webm has named the container.
    const container = options.format ?? String(options.path ?? '').split('.').pop().toLowerCase()
    const allowed = CODECS[container]
    if (allowed !== undefined && !allowed.includes(options.codec)) {
      fail(Code.INVALID_ARGUMENT, container + ' cannot hold the codec ' + options.codec + '. Use: ' + allowed.join(', ') + '.')
    }
    args.push('-c', options.codec)
  }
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
    failMissing('wf-recorder')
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
  // A negative frame rate used to clamp to 0, which means "use the default",
  // so framerate:-1 quietly recorded at 60 fps instead of naming the mistake.
  const framerate = optionalInteger(options.framerate ?? settings.framerate, 0, 'framerate', 240)
  const codec = String(options.codec ?? settings.codec ?? 'auto')
  const audioDevice = options.audioDevice ?? settings.audioDevice ?? ''
  const audio = options.audio === true || (options.audio === undefined && settings.audio === true)
  const args = recordingArgs({ path, target, monitor, region: options.region, framerate, codec, audio, audioDevice })
  if (service.config.dryRun) {
    return { dryRun: true, would: { action: 'start', path, format, args, monitor, target, audio, framerate, codec } }
  }
  const child = spawn(binary, args, { stdio: ['ignore', 'pipe', 'pipe'] })
  // A recording runs unattended, so it has to stop itself: a caller that
  // forgets to stop it would leave a child recording forever.
  const limits = {
    maxDurationMs: Math.max(0, Number(settings.maxDurationMs) || 0),
    maxBytes: Math.max(0, Number(settings.maxBytes) || 0),
    recordWarnMs: Math.max(1000, Math.min(60000, Number(settings.recordWarnMs) || 5000)),
  }
  const state = {
    path, format, target, monitor, audio, framerate, codec, startedAt: Date.now(), child, stderr: '', exit: null,
    limits, autoStop: null, timer: null, pollTimer: null,
  }
  // wf-recorder reports its failures on stderr, so the tail is the only
  // diagnostic a caller has to act on.
  child.stderr.on('data', (chunk) => {
    state.stderr = (state.stderr + chunk.toString()).slice(-4096)
  })
  child.on('exit', (code, signal) => { state.exit = { code, signal } })
  child.on('error', (error) => { state.exit = { code: null, signal: null, error: String(error?.message ?? error) } })
  sessions.set(service, state)
  // A recording that refused the geometry or the codec must not be reported
  // as started. A fixed 300 ms was not enough: measured, wf-recorder
  // takes 349 ms to refuse an unknown output, so the check raced it and
  // reported a recording that had already died. The wait is on the child
  // instead: it either exits, or starts writing the file, within 2 s.
  const deadline = Date.now() + 2000
  while (state.exit === null && Date.now() < deadline) {
    const size = fileSize(path)
    if (size !== null && size > 0) break
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  if (state.exit !== null) {
    sessions.delete(service)
    fail(Code.CAPTURE_FAILED, 'wf-recorder stopped immediately: ' + (state.stderr.trim().slice(-300) || state.exit.error || 'no output'))
  }
  // The timers are unref'd so they never keep a caller alive, and both
  // record why they fired: a stop nobody asked for has to be explainable.
  if (limits.maxDurationMs > 0) {
    state.timer = setTimeout(() => {
      state.autoStop = { reason: 'duration', limit: limits.maxDurationMs }
      stopRecording(service, {}).catch(() => {})
    }, limits.maxDurationMs)
    state.timer.unref?.()
  }
  if (limits.maxBytes > 0) {
    state.pollTimer = setInterval(() => {
      const size = fileSize(state.path)
      if (size === null || size < limits.maxBytes) return
      state.autoStop = { reason: 'bytes', limit: limits.maxBytes, bytes: size }
      stopRecording(service, {}).catch(() => {})
    }, limits.recordWarnMs)
    state.pollTimer.unref?.()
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
  clearTimeout(state.timer)
  clearInterval(state.pollTimer)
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
  // A session that stopped itself says why, so a caller reads the reason
  // instead of finding the recording gone with no explanation.
  const autoStop = state.autoStop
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
    // Which output was recorded: with two monitors attached, "it recorded"
    // without the name leaves a caller unable to tell which one.
    monitor: state.target === 'monitor' ? state.monitor : null,
  }
  if (outcome.escalated) value.escalated = outcome.escalated
  if (!outcome.complete) value.note = 'The recording was killed before wf-recorder finished the file, so it may be unplayable.'
  const detail = await probeRecording(state.path, service.env ?? process.env)
  if (detail.probed) value.video = detail.video
  if (detail.probed && detail.audio) value.audio = detail.audio
  if (!detail.probed) value.probed = false
  if (autoStop !== null) {
    value.autoStopped = true
    value.stopReason = autoStop.reason
    value.stopLimit = autoStop.limit
    if (autoStop.bytes !== undefined) value.stopBytes = autoStop.bytes
  }
  finished.set(service, value)
  return value
}

/** Read the recording this service is running, if any. */
export function recordingStatus(service) {
  const state = sessions.get(service)
  if (!state) {
    // A recording that stopped itself is still the answer: reporting
    // "nothing is recording" hides why it ended.
    const last = finished.get(service)
    if (!last) return { action: 'status', recording: false }
    return {
      action: 'status',
      recording: false,
      ended: true,
      path: last.path,
      monitor: last.monitor ?? null,
      bytes: last.bytes ?? null,
      durationMs: last.durationMs ?? null,
      complete: last.complete,
      autoStopped: last.autoStopped === true,
      ...(last.autoStopped === true
        ? { stopReason: last.stopReason, stopLimit: last.stopLimit, ...(last.stopBytes === undefined ? {} : { stopBytes: last.stopBytes }) }
        : {}),
    }
  }
  return {
    action: 'status',
    recording: state.exit === null,
    pid: state.child.pid,
    path: state.path,
    format: state.format,
    target: state.target,
    monitor: state.target === 'monitor' ? state.monitor : null,
    audio: state.audio,
    durationMs: Date.now() - state.startedAt,
    bytes: fileSize(state.path),
    exited: state.exit !== null,
    limits: state.limits,
    autoStopped: state.autoStop !== null,
    ...(state.autoStop === null ? {} : { stopReason: state.autoStop.reason, stopLimit: state.autoStop.limit }),
  }
}

/** Read a finished file with ffprobe, without failing when it is missing. */
export async function probeRecording(path, env = process.env) {
  const binary = await which('ffprobe', env)
  if (!binary) return { probed: false, error: dependencyMessage('ffprobe') }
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
  // The timers would fire on a disposed service and keep the process alive.
  clearTimeout(state.timer)
  clearInterval(state.pollTimer)
  try {
    state.child.kill('SIGINT')
  } catch {
    /* already gone */
  }
  sessions.delete(service)
}

/**
 * Whether this machine can composite a screen, a camera and a microphone into one
 * file.
 *
 * It cannot on this build, and the answer says so: `ffmpeg -devices` here lists
 * `pulse`, `v4l2` and `x11grab` and NOT `pipewire` or `kmsgrab`, so an ffmpeg
 * composite has no screen source at all on Wayland (`x11grab` captures an X
 * server this session does not run). Measured: `-f pipewire` answered "Unknown
 * input format".
 *
 * The alternative is NOT a silent downgrade: wf-recorder records the screen and
 * the microphone in ONE file (measured: `-a <source>` produced `h264,video` and
 * `aac,audio`), and the camera is recorded beside it as its own clip. A caller
 * that asked for one composite file is told which of the two it gets instead of
 * being handed a file that is missing two thirds of what it named.
 * @param {Record<string, string|undefined>} [env]
 */
export async function compositeSupport(env = process.env) {
  const ffmpeg = await which('ffmpeg', env)
  if (ffmpeg === null) {
    return { composite: false, reason: 'ffmpeg is not installed', screenSource: null, audioInScreen: true }
  }
  const devices = await new Promise((resolve) => {
    const child = spawn(ffmpeg, ['-hide_banner', '-devices'], { stdio: ['ignore', 'pipe', 'ignore'] })
    const out = []
    child.stdout?.on('data', (chunk) => out.push(Buffer.from(chunk)))
    child.on('error', () => resolve(''))
    child.on('close', () => resolve(Buffer.concat(out).toString('utf8')))
  })
  // A device being LISTED is not a device that works, and this machine proves it:
  // `kmsgrab` is listed and answers "Failed to open DRM device" (it needs root or
  // CAP_SYS_ADMIN, and /dev/dri is not readable here), and `x11grab` is listed and
  // captures an X server this Wayland session does not run. Only `pipewire` would
  // work unprivileged, and this build does not have it.
  const listed = (name) => new RegExp('^\\s*[DE.]+\\s+' + name + '\\b', 'm').test(devices)
  const drmReadable = existsSync('/dev/dri/card0') === true && canRead('/dev/dri/card0') === true
  const hasAdmin = hasCapSysAdmin()
  let screenSource = null
  let reason = null
  if (listed('pipewire')) {
    screenSource = 'pipewire'
  } else if (listed('kmsgrab') && drmReadable && hasAdmin) {
    screenSource = 'kmsgrab'
  } else if (listed('x11grab') && env.DISPLAY !== undefined && env.DISPLAY !== '') {
    // A DISPLAY is set on this machine (`:1`) and x11grab even answers a frame,
    // but the session is Wayland: XWayland serves the X clients and its root
    // window is EMPTY. Measured: x11grab produced a 4863 byte 1280x720 PNG (a
    // flat colour) while grim produced 950582 bytes of the real screen. A probe
    // that only checked the exit code called that a working capture, so the
    // session type is what decides.
    if (env.WAYLAND_DISPLAY !== undefined && env.WAYLAND_DISPLAY !== '') {
      reason = 'x11grab would capture XWayland\'s empty root window, not this Wayland desktop (measured: 4.8 KB of flat colour against 950 KB from grim)'
    } else {
      const probe = await probeX11(ffmpeg, env)
      if (probe.ok) screenSource = 'x11grab'
      else reason = 'x11grab cannot capture this session: ' + probe.reason
    }
  } else {
    const missing = []
    if (!listed('pipewire')) missing.push('pipewire is not built into this ffmpeg')
    if (listed('kmsgrab')) {
      if (!drmReadable) missing.push('kmsgrab needs a readable /dev/dri/card0')
      if (!hasAdmin) missing.push('kmsgrab needs CAP_SYS_ADMIN, which this process does not have')
    }
    if (!listed('x11grab')) missing.push('x11grab is not built into this ffmpeg')
    else if (env.DISPLAY === undefined || env.DISPLAY === '') missing.push('x11grab needs an X server and this session runs Wayland')
    reason = 'this ffmpeg cannot capture the screen here: ' + missing.join('; ')
  }
  if (screenSource === 'x11grab' && reason !== null) screenSource = null
  return {
    composite: screenSource !== null,
    reason,
    screenSource,
    // wf-recorder takes the microphone in the same file, which is the path this
    // machine really uses.
    audioInScreen: true,
  }
}

/**
 * Whether x11grab really captures this session.
 *
 * One second of capture into the null muxer is the only honest test: a DISPLAY
 * variable is set on a Wayland session with XWayland, and asking ffmpeg is the
 * difference between "the device exists" and "the device works here".
 */
async function probeX11(ffmpeg, env, timeoutMs = 6000) {
  return new Promise((resolve) => {
    let child
    try {
      child = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'x11grab', '-t', '0.2', '-i', String(env.DISPLAY), '-f', 'null', '-'], { stdio: ['ignore', 'ignore', 'pipe'], env })
    } catch (error) {
      resolve({ ok: false, reason: String(error?.message ?? error).slice(0, 200) })
      return
    }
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
      finish({ ok: false, reason: 'the x11grab probe did not answer in ' + timeoutMs + 'ms' })
    }, timeoutMs)
    child.stderr?.on('data', (chunk) => err.push(Buffer.from(chunk)))
    child.on('error', (error) => finish({ ok: false, reason: String(error?.message ?? error).slice(0, 200) }))
    child.on('close', (code) => {
      if (code === 0) finish({ ok: true })
      else finish({ ok: false, reason: Buffer.concat(err).toString('utf8').trim().split('\n')[0].slice(0, 200) || 'ffmpeg exited ' + code })
    })
  })
}

/** Whether this process can read one path. */
function canRead(path) {
  try {
    accessSync(path, constants.R_OK)
    return true
  } catch {
    return false
  }
}

/** Whether this process carries CAP_SYS_ADMIN, which kmsgrab needs. */
function hasCapSysAdmin() {
  try {
    // CapEff bit 21 is CAP_SYS_ADMIN. The file is present on every Linux.
    const status = readFileSync('/proc/self/status', 'utf8')
    const match = /^CapEff:\s*([0-9a-f]+)$/m.exec(status)
    if (match === null) return false
    return (BigInt('0x' + match[1]) & (1n << 21n)) !== 0n
  } catch {
    return false
  }
}

/**
 * Record the screen and the microphone as one file, with the camera beside it.
 *
 * This is what a multi-source take means on Wayland: the screen and its sound in
 * one file, and each camera as its own clip, because ffmpeg here has no screen
 * source to overlay onto.
 * @param {import('../service.js').HyprlandService} service
 * @param {{ camera?: boolean, cameraDevice?: string, mic?: boolean, micDevice?: string, format?: string, framerate?: number, target?: string, monitor?: string, region?: object, path?: string }} options
 * @param {AbortSignal} [signal]
 */
export async function startComposite(service, options = {}, signal) {
  const env = service.env ?? process.env
  const support = await compositeSupport(env)
  if (support.composite === true) {
    fail(Code.NOT_SUPPORTED, 'a single-file composite is not implemented on this build; use target:"monitor" with audio:true and record the camera separately.')
  }
  // The screen and the microphone go through wf-recorder, which really takes both.
  const screenOptions = {
    target: options.target ?? 'monitor',
    monitor: options.monitor,
    region: options.region,
    format: options.format ?? 'mp4',
    framerate: options.framerate,
    audio: options.mic === true,
    audioDevice: options.micDevice,
    path: options.path,
  }
  const screen = await startRecording(service, screenOptions, signal)
  // The camera is a separate clip, started in parallel and owned by its own
  // session, so a camera that fails leaves a complete screen recording behind.
  let camera = null
  if (options.camera === true) {
    const { recordVideo, captureDir } = await import('../media/camera.js')
    const { join } = await import('node:path')
    const dir = captureDir(env)
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    camera = await recordVideo({
      device: options.cameraDevice,
      durationMs: Number(options.cameraDurationMs) || 10000,
      dir,
      path: join(dir, 'camera-' + stamp + '.mp4'),
    }, env, signal).catch((error) => ({ failed: true, reason: String(error?.code ?? '') + ' ' + String(error?.message ?? error).slice(0, 200) }))
  }
  return {
    composite: false,
    reason: support.reason ?? 'this build cannot overlay a camera onto a screen recording',
    screen,
    // The two sources are named as what they are, never as one file that is not
    // there.
    sources: { screen: screen.path, audio: options.mic === true ? 'in the screen file' : null, camera: camera?.path ?? null },
    cameraFailed: camera?.failed === true ? camera.reason : null,
  }
}
