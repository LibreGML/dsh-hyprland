/**
 * Clipboard history through cliphist, plus MIME type discovery.
 *
 * cliphist stores what the user copies (wl-paste --watch cliphist store) and
 * prints entries as "id<TAB>preview"; "cliphist decode <id>" returns the exact
 * original text. This is the way to read what the user copied earlier without
 * touching their live clipboard.
 * @module dsh-hyprland/core/clipboard
 */
import { Code, fail } from './errors.js'

async function run(command, args, { input, env, timeoutMs = 5000 } = {}) {
  const { spawn } = await import('node:child_process')
  return new Promise((resolve) => {
    let child
    try {
      child = spawn(command, args, { env, stdio: ['pipe', 'pipe', 'pipe'] })
    } catch (error) {
      resolve({ ok: false, stdout: '', stderr: String(error?.message ?? error), code: null })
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
      finish({ ok: false, stdout: '', stderr: 'timeout', code: null })
    }, timeoutMs)
    child.stdout.on('data', (chunk) => out.push(chunk))
    child.stderr.on('data', (chunk) => err.push(chunk))
    child.on('error', (error) => finish({ ok: false, stdout: '', stderr: String(error?.message ?? error), code: null }))
    child.on('close', (code) =>
      finish({ ok: code === 0, code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') }),
    )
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
