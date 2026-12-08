/**
 * Handing a file or a URL to the desktop's default application.
 *
 * The classification is the guard: `xdg-open` answers a scheme it was given
 * without asking what it is, so `javascript:` and `file:` are refused here
 * instead of being launched. A path that does not exist is refused too, because
 * `xdg-open` on a missing path either does nothing or opens a file manager at the
 * wrong place, and neither is an answer.
 * @module dsh-hyprland/core/open
 */
import { existsSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { Code, fail } from '../core/errors.js'
import { dependencyMessage } from './dependency.js'

/** The schemes this plugin hands to the desktop. */
export const ALLOWED_SCHEMES = ['http', 'https', 'mailto', 'tel']

/** The schemes that are refused, each with what it would have done. */
export const REFUSED_SCHEMES = ['javascript', 'data', 'vbscript', 'file', 'about', 'chrome', 'jar']

/**
 * What one target is.
 *
 * A URL starts with a scheme this plugin recognizes, a path is something on
 * disk, and everything else is "unknown" — a bare word that is not a file and not
 * a URL, which `xdg-open` would hand to a search.
 * @param {string} value
 * @returns {{ kind: 'url'|'path'|'unknown'|'refused', value: string, scheme: string|null, reason: string|null }}
 */
export function classifyTarget(value) {
  const text = String(value ?? '').trim()
  if (text === '') return { kind: 'unknown', value: '', scheme: null, reason: 'the target is empty' }
  // A Windows path looks like a scheme ("C:\Windows") and is checked FIRST: the
  // scheme branch would otherwise call it an unknown "c:" scheme and refuse a path
  // it should simply say is not a path here.
  if (/^[a-z]:[\\/]/i.test(text)) {
    return { kind: 'unknown', value: text, scheme: null, reason: 'a Windows path is not a path on this machine' }
  }
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(text)
  if (scheme !== null) {
    const name = scheme[1].toLowerCase()
    if (REFUSED_SCHEMES.includes(name)) {
      return { kind: 'refused', value: text, scheme: name, reason: 'the "' + name + ':" scheme is refused: it runs content instead of opening a document' }
    }
    if (ALLOWED_SCHEMES.includes(name)) return { kind: 'url', value: text, scheme: name, reason: null }
    return { kind: 'refused', value: text, scheme: name, reason: 'the "' + name + ':" scheme is not one this plugin opens (allowed: ' + ALLOWED_SCHEMES.join(', ') + ')' }
  }
  // A path is only a path when it exists: `xdg-open someword` hands a bare word to
  // the desktop's search, which is not opening a file.
  if (existsSync(text)) return { kind: 'path', value: text, scheme: null, reason: null }
  return { kind: 'unknown', value: text, scheme: null, reason: 'there is no file at ' + text + ' and it is not a URL' }
}

/**
 * Open one target with the desktop's default application.
 *
 * The process is detached and its output ignored: a caller does not wait for an
 * application it started, and a browser that stays open for a minute must not
 * hold the call.
 * @param {string} target
 * @param {Record<string, string|undefined>} [env]
 * @param {{ dryRun?: boolean, signal?: AbortSignal, reveal?: boolean }} [options]
 */
export async function openTarget(target, env = process.env, options = {}) {
  const classified = classifyTarget(target)
  if (classified.kind === 'refused' || classified.kind === 'unknown') {
    fail(classified.kind === 'refused' ? Code.BLOCKED : Code.INVALID_ARGUMENT, classified.reason)
  }
  if (options.dryRun === true) return { opened: false, dryRun: true, kind: classified.kind, target: classified.value }
  const { spawn } = await import('node:child_process')
  const { accessSync, constants } = await import('node:fs')
  const binary = findProgram('xdg-open', env)
  if (binary === null) fail(Code.NOT_SUPPORTED, dependencyMessage('xdg-open'))
  // A directory opens its file manager and a file opens its handler; `reveal`
  // names the file manager at the parent, which is what a caller that wants to
  // show a file rather than open it asks for.
  const argument = classified.kind === 'path' && options.reveal === true && statSync(classified.value).isFile() ? join(dirname(classified.value)) : classified.value
  try {
    accessSync(binary, constants.X_OK)
  } catch {
    fail(Code.NOT_SUPPORTED, dependencyMessage('xdg-open'))
  }
  return await new Promise((resolve, reject) => {
    let child
    try {
      // `detached` so the application outlives this call, `ignore` so its output
      // never lands in the tool's answer.
      child = spawn(binary, [argument], { detached: true, stdio: 'ignore', env })
    } catch (error) {
      reject(Object.assign(new Error(String(error?.message ?? error)), { code: Code.NOT_SUPPORTED }))
      return
    }
    let settled = false
    const finish = (result, error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      child.unref()
      if (error !== undefined) reject(error)
      else resolve(result)
    }
    // The child is detached, so the exit code arrives only if it fails at once:
    // a spawn that answers ENOENT is the one case worth waiting for.
    const timer = setTimeout(() => finish({ opened: true, kind: classified.kind, target: classified.value, argument }), 400)
    child.on('error', (error) => {
      const code = String(error?.code ?? '')
      if (code === 'ENOENT') {
        finish(null, Object.assign(new Error(dependencyMessage('xdg-open')), { code: Code.NOT_SUPPORTED }))
        return
      }
      finish(null, Object.assign(new Error('xdg-open failed: ' + String(error?.message ?? error)), { code: Code.INTERNAL }))
    })
    child.on('exit', (code) => {
      if (code === 0 || code === null) finish({ opened: true, kind: classified.kind, target: classified.value, argument })
      else finish({ opened: false, kind: classified.kind, target: classified.value, exitCode: code })
    })
  })
}

/** One program on PATH, or null. */
function findProgram(name, env) {
  const path = String(env?.PATH ?? '/usr/local/bin:/usr/bin:/bin')
  for (const directory of path.split(':')) {
    if (directory === '') continue
    const candidate = join(directory, name)
    if (existsSync(candidate)) return candidate
  }
  return null
}
