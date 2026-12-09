/**
 * Clipboard history through cliphist, plus MIME type discovery.
 *
 * cliphist stores what the user copies (wl-paste --watch cliphist store) and
 * prints entries as "id<TAB>preview"; "cliphist decode <id>" returns the exact
 * original text. This is the way to read what the user copied earlier without
 * touching their live clipboard.
 * @module dsh-hyprland/core/clipboard
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { dependencyMessage } from './dependency.js'
import { Code, fail } from './errors.js'

/** The largest image this plugin moves through the clipboard, in bytes. */
export const MAX_IMAGE_BYTES = 50 * 1024 * 1024

/**
 * Run one program, keeping its bytes.
 *
 * `buffer` carries the raw output because `stdout` is decoded as UTF-8: an image
 * put through that decode is a sequence of U+FFFD, which wrote a file no viewer
 * opens. `maxBytes` stops a stream larger than the caller will take instead of
 * buffering it until the machine runs out of memory.
 */
async function run(command, args, { input, env, timeoutMs = 5000, maxBytes } = {}) {
  const { spawn } = await import('node:child_process')
  return new Promise((resolve) => {
    let child
    try {
      child = spawn(command, args, { env, stdio: ['pipe', 'pipe', 'pipe'] })
    } catch (error) {
      resolve({ ok: false, stdout: '', buffer: Buffer.alloc(0), stderr: String(error?.message ?? error), code: null })
      return
    }
    const out = []
    const err = []
    let size = 0
    let tooLarge = false
    let settled = false
    const finish = (result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      finish({ ok: false, stdout: '', buffer: Buffer.alloc(0), stderr: 'timeout', code: null })
    }, timeoutMs)
    child.stdout.on('data', (chunk) => {
      size += chunk.length
      if (maxBytes !== undefined && size > maxBytes) {
        tooLarge = true
        child.kill('SIGKILL')
        return
      }
      out.push(chunk)
    })
    child.stderr.on('data', (chunk) => err.push(chunk))
    child.on('error', (error) => finish({ ok: false, stdout: '', buffer: Buffer.alloc(0), stderr: String(error?.message ?? error), code: null }))
    child.on('close', (code) => {
      if (tooLarge === true) {
        finish({ ok: false, stdout: '', buffer: Buffer.alloc(0), stderr: 'too large', code: null, tooLarge: true })
        return
      }
      const buffer = Buffer.concat(out)
      finish({ ok: code === 0, code, buffer, stdout: buffer.toString('utf8'), stderr: Buffer.concat(err).toString('utf8') })
    })
    child.stdin.end(input)
  })
}

/** MIME types the current clipboard offers. */
export async function clipboardTypes(env) {
  const result = await run('wl-paste', ['--list-types'], { env })
  if (!result.ok) return []
  return result.stdout
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
}

/** Whether cliphist is installed and answers. */
export async function historyAvailable(env) {
  const result = await run('cliphist', ['list'], { env, timeoutMs: 4000 })
  return result.ok
}

/** List stored clipboard entries, newest first. */
export async function readClipboardHistory(env, options = {}) {
  // A negative limit used to clamp to 1, so cliphist answered one row instead of
  // refusing, which is the same silent floor the tools layer now refuses.
  const asked = options.limit === undefined || options.limit === null || options.limit === '' ? 0 : Number(options.limit)
  if (Number.isFinite(asked) && asked < 0) fail(Code.INVALID_ARGUMENT, '"limit" must be positive, not ' + asked + '.')
  const limit = Number.isFinite(asked) && asked > 0 ? Math.min(200, Math.trunc(asked)) : 20
  const result = await run('cliphist', ['list'], { env, timeoutMs: 6000 })
  if (!result.ok) return []
  const entries = []
  const query = String(options.query ?? '').toLowerCase()
  for (const line of result.stdout.split('\n')) {
    if (line.trim() === '') continue
    const tab = line.indexOf(String.fromCharCode(9))
    const id = tab >= 0 ? line.slice(0, tab) : line
    const preview = tab >= 0 ? line.slice(tab + 1) : ''
    if (query !== '' && !preview.toLowerCase().includes(query)) continue
    const binary = preview.startsWith('[[ binary data')
    const entry = { id, preview, binary }
    if (!binary) entry.text = preview
    entries.push(entry)
    if (entries.length >= limit) break
  }
  return entries
}

/** Decode one cliphist entry by id (exact original text). */
export async function decodeClipboardEntry(env, id) {
  const result = await run('cliphist', ['decode', String(id)], { env, timeoutMs: 6000 })
  if (!result.ok) return ''
  return result.stdout
}

/**
 * The image format one buffer holds, read from its own magic bytes.
 *
 * The clipboard offers a MIME type, but a client can publish `image/png` over
 * bytes that are not a PNG: the magic is the only answer that decides what a
 * file really is, and it also gives the size without decoding the image.
 * @param {Buffer|Uint8Array} bytes
 * @returns {{ mime: string, width: number|null, height: number|null } | null}
 */
export function sniffImage(bytes) {
  // A value that is not bytes is a caller mistake: Buffer.from(0) threw
  // ERR_INVALID_ARG_TYPE out of a function whose whole job is to answer null.
  if (bytes !== undefined && bytes !== null && Buffer.isBuffer(bytes) === false && (bytes instanceof Uint8Array) === false) {
    return null
  }
  const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes ?? [])
  // A PNG starts with the 8 byte signature, and its IHDR carries the size at a
  // fixed offset: 24 bytes are enough to know both.
  if (buffer.length >= 24 && buffer.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') {
    return { mime: 'image/png', ...plausibleSize(buffer.readUInt32BE(16), buffer.readUInt32BE(20)) }
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mime: 'image/jpeg', ...jpegSize(buffer) }
  }
  if (buffer.length >= 10 && buffer.subarray(0, 3).toString('ascii') === 'GIF') {
    return { mime: 'image/gif', ...plausibleSize(buffer.readUInt16LE(6), buffer.readUInt16LE(8)) }
  }
  // A WebP is a RIFF container whose payload names its own flavour.
  if (buffer.length >= 16 && buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') {
    return { mime: 'image/webp', width: null, height: null }
  }
  return null
}

/**
 * One reported size, or two nulls when it cannot be a real image.
 *
 * A header can carry anything: a PNG whose width field reads 0xFFFFFFFF reported
 * 4294967295 by 4294967295 pixels, a size no image has and one a caller could
 * allocate for. The ceiling is the largest image any camera or screen produces.
 * The header is not edited, only what it reports.
 * @param {number} width
 * @param {number} height
 */
export function plausibleSize(width, height) {
  const ok = (value) => Number.isFinite(value) && value > 0 && value <= 65535
  if (ok(width) === false || ok(height) === false) return { width: null, height: null }
  return { width, height }
}

/**
 * The size of a JPEG, walked frame by frame.
 *
 * A JPEG has no fixed header: each segment names its own length, and the frame
 * header (SOFn) is the one that carries the dimensions. A walk that stops at the
 * first segment answered null for every real photo.
 * @param {Buffer} buffer
 */
function jpegSize(buffer) {
  let at = 2
  while (at + 9 < buffer.length) {
    if (buffer[at] !== 0xff) return { width: null, height: null }
    const marker = buffer[at + 1]
    // SOF0..SOF15 carry the size; C4, C8 and CC are not frame headers.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return plausibleSize(buffer.readUInt16BE(at + 7), buffer.readUInt16BE(at + 5))
    }
    const length = buffer.readUInt16BE(at + 2)
    if (length < 2) return { width: null, height: null }
    at += 2 + length
  }
  return { width: null, height: null }
}

/**
 * Whether the clipboard currently offers an image.
 *
 * A clipboard that offers only text is not an empty clipboard, and the two are
 * different answers: the first means "copy an image first", the second means
 * "nothing was copied at all".
 * @param {Record<string, string|undefined>} [env]
 * @param {{ signal?: AbortSignal, timeoutMs?: number }} [options]
 */
export async function clipboardHasImage(env = process.env, options = {}) {
  const types = await clipboardTypes(env)
  const image = types.find((type) => type.startsWith('image/'))
  return { hasImage: image !== undefined, mime: image ?? null, types }
}

/**
 * Read the image the clipboard holds into a file.
 *
 * The bytes are written as they come and then identified from their magic, so a
 * client that published `image/png` over a JPEG still lands as a readable file
 * with the right extension.
 * @param {Record<string, string|undefined>} [env]
 * @param {{ path?: string, dir?: string, signal?: AbortSignal, maxBytes?: number }} [options]
 */
export async function readClipboardImage(env = process.env, options = {}) {
  const offered = await clipboardHasImage(env, options)
  if (offered.hasImage !== true) {
    fail(Code.NOT_SUPPORTED, 'the clipboard holds no image' + (offered.types.length === 0 ? ' (it is empty)' : ' (it offers: ' + offered.types.join(', ') + ')') + '. Copy an image first.')
  }
  const limit = Math.max(1, Number(options.maxBytes ?? MAX_IMAGE_BYTES))
  const result = await run('wl-paste', ['--type', offered.mime, '--no-newline'], { env, timeoutMs: 8000, maxBytes: limit })
  if (!result.ok) {
    if (result.tooLarge === true) fail(Code.CAPTURE_TOO_LARGE, 'the clipboard image is larger than ' + limit + ' bytes.')
    const missing = /ENOENT|not found|No such file/i.test(result.stderr ?? '')
    if (missing) fail(Code.NOT_SUPPORTED, dependencyMessage('wl-paste'))
    fail(Code.CAPTURE_FAILED, 'the clipboard image could not be read: ' + String(result.stderr ?? '').trim().slice(0, 200))
  }
  const bytes = result.buffer ?? Buffer.from(result.stdout ?? '', 'binary')
  if (bytes.length === 0) fail(Code.NOT_SUPPORTED, 'the clipboard offered ' + offered.mime + ' but answered no bytes.')
  const sniffed = sniffImage(bytes)
  if (sniffed === null) {
    fail(Code.CAPTURE_FAILED, 'the clipboard offered ' + offered.mime + ' but the bytes are not an image (' + bytes.length + ' bytes, head ' + bytes.subarray(0, 8).toString('hex') + ').')
  }
  const extension = sniffed.mime.split('/')[1].replace('jpeg', 'jpg')
  const dir = options.dir ?? clipboardImageDir(env)
  mkdirSync(dir, { recursive: true })
  const path = typeof options.path === 'string' && options.path !== '' ? (isAbsolute(options.path) ? options.path : join(dir, options.path)) : join(dir, 'clip-' + new Date().toISOString().replace(/[:.]/g, '-') + '.' + extension)
  writeFileSync(path, bytes)
  return { path, bytes: bytes.length, mime: sniffed.mime, width: sniffed.width, height: sniffed.height, offered: offered.mime }
}

/**
 * Put one local image file on the clipboard.
 * @param {string} path
 * @param {Record<string, string|undefined>} [env]
 * @param {{ signal?: AbortSignal, timeoutMs?: number, maxBytes?: number }} [options]
 */
export async function writeClipboardImage(path, env = process.env, options = {}) {
  const source = String(path ?? '')
  if (source === '') fail(Code.INVALID_ARGUMENT, 'writeClipboardImage needs a "path".')
  if (!existsSync(source)) fail(Code.INVALID_ARGUMENT, 'there is no file at ' + source + '.')
  const limit = Math.max(1, Number(options.maxBytes ?? MAX_IMAGE_BYTES))
  const size = statSync(source).size
  if (size > limit) fail(Code.CAPTURE_TOO_LARGE, 'the image is ' + size + ' bytes, over the ' + limit + ' byte clipboard limit.')
  if (size === 0) fail(Code.INVALID_ARGUMENT, 'the file at ' + source + ' is empty.')
  const bytes = readFileSync(source)
  const sniffed = sniffImage(bytes)
  if (sniffed === null) {
    fail(Code.INVALID_ARGUMENT, 'the file at ' + source + ' is not an image this plugin recognizes (png, jpeg, gif, webp); head ' + bytes.subarray(0, 8).toString('hex') + '.')
  }
  const result = await run('wl-copy', ['--type', sniffed.mime], { env, timeoutMs: 6000, input: bytes })
  if (!result.ok) {
    const missing = /ENOENT|not found|No such file/i.test(result.stderr ?? '')
    if (missing) fail(Code.NOT_SUPPORTED, dependencyMessage('wl-copy'))
    fail(Code.CAPTURE_FAILED, 'the image could not be put on the clipboard: ' + String(result.stderr ?? '').trim().slice(0, 200))
  }
  // wl-copy forks to keep the selection alive, so the compositor needs a moment
  // before an immediate wl-paste sees it.
  await new Promise((resolve) => setTimeout(resolve, 120))
  return { path: source, bytes: size, mime: sniffed.mime, width: sniffed.width, height: sniffed.height, written: true }
}

/**
 * One path as a `file://` URI, escaped the way a file manager writes it.
 *
 * A URI-list is not a path with a scheme in front: a space becomes %20, a Chinese
 * name becomes its UTF-8 percent encoding, and an unescaped space made the paste
 * in a chat client stop at the space and send nothing. `encodeURI` leaves the
 * separators a URI needs and encodes the rest.
 * @param {string} path
 */
export function fileUri(path) {
  // An empty path is a caller that named nothing, and join() turned it into the
  // working DIRECTORY: a URI for a directory nobody asked for (measured).
  if (typeof path !== 'string' || path.trim() === '') {
    fail(Code.INVALID_ARGUMENT, 'a file URI needs a path; got ' + JSON.stringify(path) + '.')
  }
  const absolute = path.startsWith('/') ? path : join(process.cwd(), path)
  // A trailing slash on a directory is dropped: a file manager writes one URI per
  // item and a directory is not reached by a slash in every client.
  const trimmed = absolute.length > 1 && absolute.endsWith('/') ? absolute.slice(0, -1) : absolute
  // encodeURI leaves "#" and "?" alone because in a URL they START the fragment and
  // the query — in a PATH SEGMENT they are ordinary characters and RFC 3986 requires
  // them percent encoded. A raw "#" truncates the URI at that point for a strict
  // reader, which is a file the client would look for under the wrong name (the
  // WeChat client tolerated it, but a strict client does not).
  return 'file://' + encodeURI(trimmed).replace(/#/g, '%23').replace(/\?/g, '%3F')
}

/**
 * The `text/uri-list` payload for some paths.
 *
 * The format is one URI per line, CRLF terminated, in the words of RFC 2483. A
 * trailing newline is required: a client that reads line by line drops the last
 * URI when the last line has no terminator.
 * @param {string[]} paths
 */
export function fileUriList(paths) {
  const rows = paths.map((path) => fileUri(path))
  return rows.map((uri) => uri + '\r\n').join('')
}

/**
 * Whether the clipboard offers a file list.
 *
 * A file manager copy offers `text/uri-list` and `x-special/gnome-copied-files`,
 * and a chat client pastes a file only from the first. A clipboard with only
 * `text/plain` holds the PATH as words, which a chat client sends as a message.
 * @param {string[]} types
 */
export function hasUriList(types) {
  return (Array.isArray(types) ? types : []).some((type) => /^text\/uri-list/i.test(String(type)))
}

/** Read one URI-list value back into paths. */
export function parseUriList(text) {
  const rows = String(text ?? '').split(/\r?\n/)
  const paths = []
  for (const row of rows) {
    const line = row.trim()
    // A comment line starts with #, which RFC 2483 allows.
    if (line === '' || line.startsWith('#')) continue
    // A URI scheme is case-insensitive (RFC 3986), so `FILE://` is the same
    // scheme: matching only lowercase skipped it (measured).
    const scheme = /^file:\/\//i.exec(line)
    if (scheme === null) continue
    const rest = line.slice(scheme[0].length)
    // `file://` alone carries no path, and answering "" is a path no caller
    // can open (measured: parseUriList answered [""]).
    if (rest === '') continue
    try {
      paths.push(decodeURIComponent(rest))
    } catch {
      // A URI that does not decode is not a path this machine can open.
      continue
    }
  }
  return paths
}

/**
 * Put files on the clipboard the way a file manager does.
 *
 * This is the FIRST step of sending files to a chat client, and the drop target
 * sees exactly what a Ctrl+C in a file manager leaves: `text/uri-list`. wl-copy
 * forks to keep the selection alive, so it is waited for the way an image write
 * is. With `pasteOnce` it serves ONE paste and exits, which is how a caller can
 * tell that the paste really happened.
 * @param {string[]} paths
 * @param {Record<string,string|undefined>} env
 * @param {{ pasteOnce?: boolean, timeoutMs?: number }} options
 */
/** The GTK4 helper that keeps a file list on the clipboard. */
const PROVIDER_SCRIPT = fileURLToPath(new URL('../desktop/clipboard-files.py', import.meta.url))

/**
 * Whether one pid is a holder started by this module.
 *
 * A pid file outlives the process it names, and a pid number is reused: the
 * command line is what distinguishes this provider from whatever process now
 * holds that number.
 * @param {number} pid
 */
function isProviderProcess(pid) {
  try {
    return readFileSync('/proc/' + pid + '/cmdline', 'utf8').includes('clipboard-files.py')
  } catch {
    return false
  }
}

/**
 * Every holder process this module started, by scanning /proc.
 *
 * The pid file names the last holder, but it can be lost or overwritten and a
 * holder can outlive it (measured: three holders were left after a test
 * overwrote the file). The command line is the identity, so every process that
 * carries it is a holder this module may replace.
 */
function previousProviderPids() {
  const pids = []
  try {
    for (const name of readdirSync('/proc')) {
      if (/^[0-9]+$/.test(name) === false) continue
      const pid = Number(name)
      if (pid === process.pid || pid === 1) continue
      if (isProviderProcess(pid)) pids.push(pid)
    }
  } catch {
    /* no /proc: the pid file is the only hint */
  }
  return pids
}

/**
 * Put a file list on the clipboard through a GTK4 Gdk.FileList provider.
 *
 * Why wl-copy alone is not enough: wl-copy advertises text/plain with the SAME
 * bytes as text/uri-list, and a client that reads text/plain pastes the URI as
 * WORDS instead of a file. The WeChat Linux client does exactly that (measured:
 * its input held `file:///tmp/...` as text). A GNOME file manager publishes a
 * Gdk.FileList provider, and only a provider like it made the client show a file
 * card (measured). So this path is tried FIRST, and wl-copy stays the fallback
 * for a machine without python3-gi.
 *
 * The provider process stays alive on purpose: Wayland serves a clipboard from
 * the process that owns it, so exit empties it. `detached` plus `unref` lets it
 * outlive this call, and the pid file lets the next write replace the previous
 * holder instead of stacking one process per call.
 * @param {string[]} paths absolute paths, already checked to exist
 * @param {NodeJS.ProcessEnv} env
 * @param {{ pasteOnce?: boolean }} options
 */
async function writeWithFileListProvider(paths, env, options) {
  const { spawn } = await import('node:child_process')
  const { cacheDir } = await import('./config.js')
  const pidFile = join(cacheDir(env), 'clipboard-files.pid')
  // A pid in the file is a pid from an EARLIER run: pids are reused, so a
  // plain kill() would SIGTERM whatever process now owns that number (measured:
  // a stale file naming an unrelated process killed it). Only a process whose
  // command line is this provider is replaced, and /proc is scanned because the
  // pid file can be lost while a holder survives.
  for (const pid of previousProviderPids()) {
    try {
      process.kill(pid, 'SIGTERM')
    } catch {
      /* it exited between the scan and the signal */
    }
  }
  const child = spawn('python3', [PROVIDER_SCRIPT], { env, detached: true, stdio: ['pipe', 'pipe', 'pipe'] })
  let stderr = ''
  const ready = await new Promise((resolve) => {
    let stdout = ''
    const timer = setTimeout(() => resolve({ ok: false, reason: 'the provider did not answer in 6 s' }), 6000)
    const settle = (answer) => {
      clearTimeout(timer)
      resolve(answer)
    }
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk)
      if (stdout.includes('SET')) settle({ ok: true })
    })
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk)
    })
    child.on('error', (error) => settle({ ok: false, reason: String(error?.message ?? error) }))
    child.on('exit', (code) => settle({ ok: false, reason: 'the provider exited with ' + code + ' ' + String(stderr).trim().slice(0, 120) }))
    child.stdin.end(JSON.stringify({ paths }) + '\n')
  })
  if (ready.ok !== true) return { ok: false, reason: ready.reason }
  // A one-shot list is a copy a client may consume; the provider itself reads
  // nothing, so paste-once is dropped here rather than served once on the way in.
  child.removeAllListeners('exit')
  child.stdout.removeAllListeners('data')
  child.stderr.removeAllListeners('data')
  // The three pipes are descriptors this side owns: destroying them after the
  // handshake is what keeps the writer from leaking one per call (measured: the
  // verify script counted six leaked descriptors).
  child.stdin.destroy()
  child.stdout.destroy()
  child.stderr.destroy()
  child.unref()
  // The handshake proves the provider ACCEPTED the list, not that the compositor
  // can already serve it: a paste sent in the same millisecond pasted nothing
  // (measured: the same list pasted a moment later). A short settle here makes
  // the caller's paste land on the first try.
  await new Promise((resolve) => setTimeout(resolve, 250))
  try {
    mkdirSync(cacheDir(env), { recursive: true })
    writeFileSync(pidFile, String(child.pid ?? '') + '\n')
  } catch {
    /* the cache is not writable: the list is still on the clipboard */
  }
  return { ok: true, provider: 'gtk4', pasteOnce: options?.pasteOnce === true ? 'not available from the provider' : undefined }
}

export async function writeClipboardFiles(paths, env = process.env, options = {}) {
  const list = (Array.isArray(paths) ? paths : [paths]).filter((path) => typeof path === 'string' && path !== '')
  if (list.length === 0) fail(Code.INVALID_ARGUMENT, 'set-files needs at least one path.')
  const missing = []
  const found = []
  // A DIRECTORY is refused: a chat client sends FILES, and a directory on the
  // clipboard was pasted into the message field as its PATH as words (measured:
  // the WeChat input held /home/.../dsh-hyprland/.tmp twice, as text).
  const directories = []
  for (const path of list) {
    const absolute = path.startsWith('/') ? path : join(process.cwd(), path)
    try {
      if (statSync(absolute).isFile() === false) {
        directories.push(absolute)
        continue
      }
      found.push(absolute)
    } catch {
      missing.push(absolute)
    }
  }
  if (directories.length > 0) {
    fail(
      Code.INVALID_ARGUMENT,
      'a chat client sends files, not a directory: ' + directories.join(', ') +
        '. Choose the files inside it instead.',
    )
  }
  // A path that is not here is refused BEFORE the clipboard is touched: pasting a
  // list with one missing file sends nothing in most clients, and the caller has
  // no way to know which one was wrong.
  if (missing.length > 0) {
    fail(Code.INVALID_ARGUMENT, 'there is no file at ' + missing.join(', ') + '.')
  }
  // The GTK4 provider FIRST: it is the only path a chat client recognises as
  // FILES. wl-copy advertises text/plain with the same bytes, and a client that
  // reads text/plain pastes the URI as words (measured on the WeChat Linux
  // client: its input showed file:///tmp/... as text).
  // paste-once is a wl-copy capability: the GTK4 provider serves a list until it
  // is replaced, so a one-shot request goes straight to the fallback instead of
  // answering a list that will not empty itself (measured: the one-shot check
  // read count 1 after the paste).
  const viaProvider =
    options.pasteOnce === true ? { ok: false } : await writeWithFileListProvider(found, env, options).catch(() => ({ ok: false }))
  if (viaProvider.ok === true) {
    return {
      files: found,
      count: found.length,
      uris: found.map((path) => fileUri(path)),
      mime: 'text/uri-list',
      provider: 'gtk4',
      pasteOnce: options.pasteOnce === true ? 'the GTK4 provider keeps the list; paste-once needs wl-copy' : false,
    }
  }

  // The fallback: a machine without python3-gi still gets the list on the
  // clipboard, and the answer says which program put it there.
  const payload = fileUriList(found)
  const args = ['--type', 'text/uri-list']
  // paste-once is OPT-IN: a file manager's copy keeps the selection so it can be
  // pasted more than once, and the default consumed the only paste when this
  // module read the clipboard back (measured: set-files then has-files answered
  // no files while the types still offered text/uri-list).
  if (options.pasteOnce === true) args.push('--paste-once')
  const result = await run('wl-copy', args, { env, timeoutMs: Math.max(2000, Number(options.timeoutMs) || 6000), input: payload })
  if (!result.ok) {
    const missingProgram = /ENOENT|not found|No such file/i.test(result.stderr ?? '')
    if (missingProgram) fail(Code.NOT_SUPPORTED, dependencyMessage('wl-copy'))
    fail(Code.CAPTURE_FAILED, 'the file list could not be put on the clipboard: ' + String(result.stderr ?? '').trim().slice(0, 200))
  }
  return { files: found, count: found.length, uris: found.map((path) => fileUri(path)), mime: 'text/uri-list', provider: 'wl-copy', pasteOnce: options.pasteOnce === true }
}

/** Read the file list the clipboard holds, and whether it holds one at all. */
export async function readClipboardFiles(env = process.env) {
  // clipboardTypes answers the LIST, not an object that carries one: reading
  // `.types` off it answered undefined, so a clipboard with a uri-list read back
  // as empty (measured: two files written, count 0 read).
  const types = await clipboardTypes(env)
  if (hasUriList(types) === false) {
    return { hasFiles: false, types, files: [], count: 0 }
  }
  const reply = await run('wl-paste', ['--type', 'text/uri-list', '--no-newline'], { env, timeoutMs: 6000 })
  if (!reply.ok) {
    return { hasFiles: false, types, files: [], count: 0 }
  }
  const files = parseUriList(reply.stdout)
  return { hasFiles: files.length > 0, types, files, count: files.length }
}

/** Where a clipboard image is written. */
export function clipboardImageDir(env = process.env) {
  const base = env.XDG_CACHE_HOME ?? join(homedir(), '.cache')
  return join(base, 'dsh-hyprland', 'clipboard')
}

/**
 * Put one captured image on the clipboard, converting it to PNG first.
 *
 * A clipboard write that fails does NOT fail the capture: the file is already
 * written and readable, so the answer names what went wrong beside a picture that
 * exists. Failing the whole call would throw away a capture that succeeded.
 *
 * The conversion matters because the clipboard publishes a MIME type: announcing
 * `image/png` over JPEG bytes is a selection no client can read.
 * @param {{ path: string, format?: string }} image
 * @param {Record<string, string|undefined>} [env]
 * @param {{ signal?: AbortSignal, timeoutMs?: number }} [options]
 */
export async function putCaptureOnClipboard(image, env = process.env, options = {}) {
  const source = String(image?.path ?? '')
  if (source === '') return { written: false, reason: 'the capture named no file' }
  let wanted = source
  let temporary = null
  try {
    if (image.format !== 'png') {
      // One transcode into a directory this call owns and removes.
      temporary = mkdtempSync(join(tmpdir(), 'dsh-clip-'))
      const png = join(temporary, 'image.png')
      const converted = await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', source, '-y', png], { env, timeoutMs: Math.max(5000, Number(options.timeoutMs) || 30000) })
      if (converted.ok !== true) {
        return { written: false, reason: 'the image could not be converted to png: ' + String(converted.stderr ?? '').trim().slice(0, 200) }
      }
      wanted = png
    }
    const written = await writeClipboardImage(wanted, env, { signal: options.signal })
    return { written: true, mime: written.mime, bytes: written.bytes }
  } catch (error) {
    return { written: false, reason: String(error?.code ?? '') + ' ' + String(error?.message ?? error).slice(0, 200) }
  } finally {
    if (temporary !== null) {
      try {
        rmSync(temporary, { recursive: true, force: true })
      } catch {
        /* the temporary directory is left for the system to clean */
      }
    }
  }
}
