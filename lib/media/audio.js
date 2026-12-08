/**
 * The microphone: list the sources this machine has and record from one.
 *
 * Measured on this machine (PipeWire 1.6.12, `wpctl status`):
 *
 * - A source line looks like `│  *   58. Built-in Audio Analog Stereo   [vol: 1.00]`:
 *   the star marks the default, the number is the node id, and the volume in
 *   brackets is optional. The `Sources:` block appears under `Audio` AND under
 *   `Video`, so the block is read inside the Audio section only.
 * - `ffmpeg -f pulse -i default` records from PipeWire through the PulseAudio
 *   compatibility server, which is the only stable path: `-f pipewire` is a
 *   capture-device format on this build and answers nothing as an input.
 * - A 2 second 48 kHz stereo recording measured 394354 bytes, which is what a
 *   complete file looks like: a smaller one means the source was not opened.
 * @module dsh-hyprland/media/audio
 */
import { spawn } from 'node:child_process'
import { mkdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { Code, fail } from '../core/errors.js'
import { failMissing, hasProgram } from '../core/dependency.js'

/** Where a recording goes when the caller names no directory. */
export const AUDIO_DIR = 'audio'

/** The longest one recording runs, in milliseconds. */
export const MAX_DURATION_MS = 1800000

/** The shortest one recording runs, in milliseconds. */
export const MIN_DURATION_MS = 100

/** The rates this plugin accepts, which every card supports one of. */
export const MIN_SAMPLE_RATE = 8000
export const MAX_SAMPLE_RATE = 192000

/**
 * One input source.
 * @typedef {{ id: number|null, name: string, default: boolean, volume: string|null, raw: string }} AudioSource
 */

/**
 * Parse `wpctl status` into the audio input sources it lists.
 *
 * The block is read inside the `Audio` section: `Video` lists its own `Sinks`
 * and `Sources`, and a camera taken for a microphone is a recording that
 * answers silence.
 * @param {string} text
 * @returns {{ sources: AudioSource[] }}
 */
export function parseWpctlSources(text) {
  const lines = String(text ?? '').split('\n')
  const sources = []
  let inAudio = false
  let inSources = false
  for (const line of lines) {
    // The section header is a bare word at column 0.
    if (/^Audio\s*$/.test(line)) {
      inAudio = true
      inSources = false
      continue
    }
    if (/^Video\s*$/.test(line)) {
      inAudio = false
      inSources = false
      continue
    }
    if (!inAudio) continue
    // A branch head is "├─ Sources:" or "└─ Sources:"; anything else leaves the
    // block.
    const branch = /^[\s│]*[├└]─\s*([A-Za-z]+):\s*$/.exec(line)
    if (branch !== null) {
      inSources = branch[1] === 'Sources'
      continue
    }
    if (!inSources) continue
    // A source line: optional star, id, name and an optional [volume] tail.
    const entry = /^[\s│]*(\*)?\s*(\d+)\.\s+(.*?)\s*(\[[^\]]*\])?\s*$/.exec(line)
    if (entry === null) continue
    const name = String(entry[3] ?? '').trim()
    if (name === '') continue
    sources.push({
      id: Number(entry[2]),
      name,
      default: entry[1] === '*',
      volume: entry[4] === undefined ? null : String(entry[4]).slice(1, -1),
      raw: line.trim(),
    })
  }
  return { sources }
}

/** The codec and bitrate one output extension means. */
export function pickAudioFormat(extension) {
  const text = String(extension ?? '').toLowerCase().replace(/^\./, '')
  if (text === 'mp3') return { format: 'mp3', codec: 'libmp3lame', extra: ['-b:a', '192k'] }
  if (text === 'opus') return { format: 'opus', codec: 'libopus', extra: ['-b:a', '128k'] }
  if (text === 'flac') return { format: 'flac', codec: 'flac', extra: [] }
  if (text === 'm4a') return { format: 'm4a', codec: 'aac', extra: ['-b:a', '192k'] }
  // Everything else is a wave, including a name with no extension: a wav is the
  // one container that records whatever the source answers without a codec.
  return { format: 'wav', codec: null, extra: [] }
}

/**
 * The argv that records one bounded take.
 *
 * `-t` bounds it, because an unbounded ffmpeg is a call that never answers, and
 * `-y` overwrites so a rerun does not stop on a prompt.
 * @param {{ device?: string, durationMs?: number, sampleRate?: number, channels?: number, extension?: string, output: string }} options
 */
export function audioArgs(options) {
  const given = options.durationMs === undefined || options.durationMs === null ? 3000 : Number(options.durationMs)
  const seconds = Math.max(MIN_DURATION_MS / 1000, (Number.isFinite(given) ? given : 3000) / 1000)
  // A negative rate or channel count is refused: `Number(-1) || 48000` is -1
  // (it is truthy), and the argv carried `-ar -1 -ac -1`, which ffmpeg rejects
  // with a message about the encoder and not about the argument.
  const askedRate = Number(options.sampleRate)
  if (Number.isFinite(askedRate) && askedRate < 0) {
    fail(Code.INVALID_ARGUMENT, 'sampleRate must not be negative; got ' + askedRate + '.')
  }
  const askedChannels = Number(options.channels)
  if (Number.isFinite(askedChannels) && askedChannels < 0) {
    fail(Code.INVALID_ARGUMENT, 'channels must not be negative; got ' + askedChannels + '.')
  }
  const rate = askedRate || 48000
  const channels = askedChannels || 2
  const codec = pickAudioFormat(options.extension)
  const argv = ['-hide_banner', '-loglevel', 'error', '-f', 'pulse']
  // The source is named on the input, and "default" is what PipeWire answers when
  // the caller named none.
  argv.push('-i', typeof options.device === 'string' && options.device !== '' ? options.device : 'default')
  argv.push('-t', String(seconds), '-ar', String(rate), '-ac', String(channels))
  if (codec.codec !== null) argv.push('-c:a', codec.codec, ...codec.extra)
  argv.push('-y', options.output)
  return { argv, output: options.output, seconds, codec: codec.format, sampleRate: rate, channels }
}

/** Where a recording goes. */
export function audioDir(env = process.env) {
  const base = env.XDG_CACHE_HOME ?? join(homedir(), '.cache')
  return join(base, 'dsh-hyprland', AUDIO_DIR)
}

/** The path one recording is written to. */
export function audioPath(dir, extension, now = new Date()) {
  const stamp = now.toISOString().replace(/[:.]/g, '-')
  return join(dir, 'take-' + stamp + '.' + extension)
}

/** Run one program to completion and collect its output. */
function run(argv, options = {}, signal) {
  return new Promise((resolve, reject) => {
    const child = spawn(argv[0], argv.slice(1), { stdio: ['ignore', 'pipe', 'pipe'], signal })
    const out = []
    const err = []
    let done = false
    const finish = (result, error) => {
      if (done) return
      done = true
      if (error !== undefined) reject(error)
      else resolve(result)
    }
    child.stdout?.on('data', (chunk) => out.push(Buffer.from(chunk)))
    child.stderr?.on('data', (chunk) => {
      if (err.length < 64) err.push(Buffer.from(chunk))
    })
    child.on('error', (error) => finish(null, error))
    child.on('close', (code) => finish({ code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') }))
    void options
  })
}

/**
 * Every input source this machine has.
 * @param {Record<string, string|undefined>} [env]
 * @param {{ signal?: AbortSignal }} [options]
 */
export async function listAudioSources(env = process.env, options = {}) {
  if (!(await hasProgram('wpctl', env))) {
    return { count: 0, available: false, reason: 'wpctl is not installed, so the sources cannot be listed', sources: [] }
  }
  const reply = await run(['wpctl', 'status'], {}, options.signal).catch(() => null)
  if (reply === null || reply.code !== 0) {
    if (options.signal?.aborted === true) fail(Code.ABORTED, 'the source listing was cancelled.')
    return { count: 0, available: false, reason: 'wpctl status refused: ' + String(reply?.stderr ?? '').trim().slice(0, 200), sources: [] }
  }
  const { sources } = parseWpctlSources(reply.stdout)
  return { count: sources.length, available: sources.length > 0, sources, defaultSource: sources.find((source) => source.default)?.name ?? null }
}

/**
 * Record one bounded take from a source.
 *
 * The file is checked for a non-zero size: an ffmpeg that exits 0 and writes
 * nothing is a recording that failed, and a caller reading the path would find
 * an empty file it thinks is a take.
 * @param {{ device?: string, durationMs?: number, sampleRate?: number, channels?: number, format?: string, path?: string, dir?: string }} options
 * @param {Record<string, string|undefined>} [env]
 * @param {AbortSignal} [signal]
 */
export async function recordAudio(options, env = process.env, signal) {
  if (!(await hasProgram('ffmpeg', env))) failMissing('ffmpeg')
  const durationMs = options.durationMs === undefined || options.durationMs === null ? 3000 : Number(options.durationMs)
  if (!Number.isFinite(durationMs) || durationMs < MIN_DURATION_MS || durationMs > MAX_DURATION_MS) {
    fail(Code.INVALID_ARGUMENT, 'duration_ms must be between ' + MIN_DURATION_MS + ' and ' + MAX_DURATION_MS + '.')
  }
  const sampleRate = Number(options.sampleRate ?? 48000)
  if (!Number.isFinite(sampleRate) || sampleRate < MIN_SAMPLE_RATE || sampleRate > MAX_SAMPLE_RATE) {
    fail(Code.INVALID_ARGUMENT, 'sample_rate must be between ' + MIN_SAMPLE_RATE + ' and ' + MAX_SAMPLE_RATE + '.')
  }
  const channels = Number(options.channels ?? 2)
  if (!Number.isFinite(channels) || channels < 1 || channels > 2) {
    fail(Code.INVALID_ARGUMENT, 'channels must be 1 or 2.')
  }
  // The source is checked against the ones this machine lists. PulseAudio's
  // compatibility server answers a name it does not know by recording the
  // DEFAULT source instead of failing (measured: a take from "No Such Source"
  // came back as 98414 bytes of the built-in microphone), so a caller that
  // mistyped a name would get someone else's audio with no sign of the mistake.
  const wanted = typeof options.device === 'string' && options.device !== '' ? options.device : 'default'
  if (wanted !== 'default') {
    const listed = await listAudioSources(env, { signal })
    if (listed.available === true && listed.sources.length > 0) {
      const known = listed.sources.some((source) => source.name === wanted || String(source.id) === wanted)
      if (!known) {
        const names = listed.sources.map((source) => source.name + ' (id ' + source.id + ')')
        fail(Code.INVALID_ARGUMENT, 'there is no audio source named "' + wanted + '". This machine has: ' + names.join(', ') + '.')
      }
    }
  }
  const extension = pickAudioFormat(options.format).format
  const dir = options.dir ?? audioDir(env)
  mkdirSync(dir, { recursive: true })
  const output = typeof options.path === 'string' && options.path !== '' ? (isAbsolute(options.path) ? options.path : join(dir, options.path)) : audioPath(dir, extension)
  const plan = audioArgs({ device: wanted === 'default' ? undefined : wanted, durationMs, sampleRate, channels, extension, output })
  const reply = await run(['ffmpeg', ...plan.argv], {}, signal).catch((error) => {
    // A cancelled child answers an AbortError: "ffmpeg could not start" sent the
    // caller looking for a fault in a call it cancelled on purpose.
    const name = String(error?.name ?? '')
    if (signal?.aborted === true || name === 'AbortError' || name === 'TimeoutError') {
      fail(Code.ABORTED, 'the recording was cancelled before it finished.')
    }
    fail(Code.AUDIO_FAILED, 'ffmpeg could not start: ' + String(error?.message ?? error))
  })
  if (reply.code !== 0) {
    if (signal?.aborted === true) fail(Code.ABORTED, 'the recording was cancelled before it finished.')
    const text = reply.stderr.trim()
    // A source another program holds and a source that broke need different
    // answers, and "refused" lost the difference.
    if (/Device or resource busy|EBUSY|already in use/i.test(text)) {
      fail(Code.AUDIO_UNAVAILABLE, 'another program is recording from this source: ' + text.slice(0, 260))
    }
    if (/No such device|ENODEV|cannot open/i.test(text)) {
      fail(Code.AUDIO_UNAVAILABLE, 'the source disappeared before the take started: ' + text.slice(0, 260))
    }
    fail(Code.AUDIO_FAILED, 'the source failed during the recording: ' + text.slice(0, 300))
  }
  const bytes = fileSize(output)
  // A wav carries a 44 byte header, so anything at or below that is an empty
  // file: the data section is what makes it a recording.
  if (bytes <= 44) fail(Code.AUDIO_FAILED, 'ffmpeg answered success but wrote no audio to ' + output + '.')
  return { path: output, bytes, durationMs: plan.seconds * 1000, format: plan.codec, sampleRate: plan.sampleRate, channels: plan.channels, device: options.device ?? 'default', mime: mimeFor(plan.codec) }
}

/** The MIME type one container means. */
export function mimeFor(format) {
  if (format === 'mp3') return 'audio/mpeg'
  if (format === 'opus') return 'audio/opus'
  if (format === 'flac') return 'audio/flac'
  if (format === 'm4a') return 'audio/mp4'
  return 'audio/wav'
}

/** The size of one file in bytes, 0 when it does not exist. */
export function fileSize(path) {
  try {
    return statSync(path).size
  } catch {
    return 0
  }
}
