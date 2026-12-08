/**
 * Raw HTTP, for a target that is not a page in a browser.
 *
 * Everything else in this plugin reads a page through a browser that already
 * holds the session. A brute-force run against a router's login page has no such
 * browser: the target is an address and a form, and the request has to be built
 * byte for byte. That is what this module is: one request with its method,
 * headers, body, redirect policy, timeout and cookie jar, measured rather than
 * described.
 *
 * Three decisions are deliberate, and each one was a wrong answer when it was
 * the other way:
 * - redirects are NOT followed by default. A 302 after a login POST is the
 *   success signal; following it turned a hit into a 200 page and lost the
 *   evidence.
 * - a connection is never reused (`agent: false`). A brute-force run is parallel
 *   requests against a server that advertises `Keep-Alive: timeout=4`, and a
 *   reused socket answered with the previous request's state.
 * - a body is capped while it is being read, not after it arrives, because a
 *   server that answers with a 200 and a gigabyte of HTML would otherwise be
 *   read into memory once per attempt.
 * @module dsh-hyprland/browser/http
 */
import { createHash } from 'node:crypto'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { brotliDecompressSync, gunzipSync, inflateSync } from 'node:zlib'
import { Code, fail } from '../core/errors.js'

/** How long one request waits when the caller names nothing. */
export const DEFAULT_TIMEOUT_MS = 10000

/** How much of one response body is kept when the caller names nothing. */
export const DEFAULT_MAX_BODY_BYTES = 2 * 1024 * 1024

/** Redirect policies. */
export const REDIRECT_MODES = ['manual', 'follow', 'error']

/** One cookie, in the shape a jar and a result both use. */
class Cookie {
  constructor(fields) {
    this.name = fields.name
    this.value = fields.value
    this.domain = fields.domain
    this.path = fields.path
    this.secure = fields.secure === true
    this.httpOnly = fields.httpOnly === true
    this.expiresAt = fields.expiresAt ?? null
    this.creationAt = fields.creationAt ?? Date.now()
  }

  get expired() {
    return this.expiresAt !== null && this.expiresAt <= Date.now()
  }

  /** Whether this cookie is sent to a URL. */
  matches(url) {
    if (this.expired) return false
    if (this.secure && url.protocol !== 'https:') return false
    const host = url.hostname.toLowerCase()
    const domain = this.domain.replace(/^\./, '').toLowerCase()
    if (host !== domain && !host.endsWith('.' + domain)) return false
    const path = url.pathname === '' ? '/' : url.pathname
    if (path !== this.path && !path.startsWith(this.path.endsWith('/') ? this.path : this.path + '/')) return false
    return true
  }

  toJSON() {
    return {
      name: this.name,
      value: this.value,
      domain: this.domain,
      path: this.path,
      secure: this.secure,
      httpOnly: this.httpOnly,
      expiresAt: this.expiresAt === null ? 'session' : new Date(this.expiresAt).toISOString(),
    }
  }
}

/**
 * A cookie jar, shared by every request of one run.
 *
 * The cookie is what makes a login usable: reading the session cookie is the
 * only proof that a login page accepted the credential, and sending it back is
 * the only way to reach the page behind it. A jar is per-run and is cloned
 * per request, so two parallel attempts cannot overwrite each other's session.
 */
export class CookieJar {
  #cookies = new Map()

  /** How many cookies the jar holds. */
  get size() {
    return this.#cookies.size
  }

  /** Whether the jar holds nothing. */
  get empty() {
    for (const cookie of this.#cookies.values()) if (!cookie.expired) return false
    return true
  }

  #key(cookie) {
    return cookie.domain + '\u0000' + cookie.path + '\u0000' + cookie.name
  }

  /** Purge every expired cookie; a jar that keeps them grows forever. */
  purge() {
    for (const [key, cookie] of this.#cookies) if (cookie.expired) this.#cookies.delete(key)
  }

  /**
   * Store the Set-Cookie headers one response carried.
   * @param {string} requestUrl the URL the response answered
   * @param {string[]} setCookies the Set-Cookie header values, in order
   */
  store(requestUrl, setCookies) {
    let url
    try {
      url = new URL(requestUrl)
    } catch {
      return []
    }
    const stored = []
    for (const header of setCookies ?? []) {
      const cookie = parseSetCookie(String(header), url)
      if (cookie === null) continue
      const key = this.#key(cookie)
      // Max-Age=0 and an expiry in the past delete the cookie rather than
      // storing one that is already gone.
      if (cookie.expired) this.#cookies.delete(key)
      else this.#cookies.set(key, cookie)
      stored.push(cookie)
    }
    this.purge()
    return stored
  }

  /** The Cookie header for a URL, or '' when the jar has nothing for it. */
  header(url) {
    const parts = []
    for (const cookie of this.#cookies.values()) {
      if (cookie.matches(url)) parts.push(cookie.name + '=' + cookie.value)
    }
    return parts.join('; ')
  }

  /** Every cookie the jar holds, expired ones excluded. */
  list() {
    this.purge()
    return [...this.#cookies.values()].map((cookie) => cookie.toJSON())
  }

  /** Copy the jar, so one attempt's session cannot leak into another's. */
  clone() {
    const copy = new CookieJar()
    for (const [key, cookie] of this.#cookies) {
      if (!cookie.expired) copy.#cookies.set(key, new Cookie({ ...cookie }))
    }
    return copy
  }

  /** Add every cookie of another jar, later values winning. */
  merge(other) {
    if (!(other instanceof CookieJar)) return this
    for (const [key, cookie] of other.#cookies) {
      if (!cookie.expired) this.#cookies.set(key, new Cookie({ ...cookie }))
    }
    return this
  }

  /** Replace the jar from the JSON `list` produced. */
  load(entries) {
    for (const entry of Array.isArray(entries) ? entries : []) {
      if (entry === null || typeof entry !== 'object') continue
      const expiresAt = entry.expiresAt === 'session' || entry.expiresAt === undefined || entry.expiresAt === null
        ? null
        : Date.parse(String(entry.expiresAt))
      const cookie = new Cookie({
        name: String(entry.name ?? ''),
        value: String(entry.value ?? ''),
        domain: String(entry.domain ?? ''),
        path: String(entry.path ?? '/'),
        secure: entry.secure === true,
        httpOnly: entry.httpOnly === true,
        expiresAt: Number.isFinite(expiresAt) ? expiresAt : null,
      })
      if (cookie.name === '' || cookie.domain === '') continue
      this.#cookies.set(this.#key(cookie), cookie)
    }
    return this
  }
}

/**
 * Parse one Set-Cookie header into a cookie.
 *
 * A cookie with no Domain attribute belongs to the exact host that set it, not
 * to its parent domain: widening it is how a cookie leaks to a sibling host.
 * @param {string} header
 * @param {URL} url
 * @returns {Cookie|null}
 */
export function parseSetCookie(header, url) {
  const text = String(header ?? '')
  const first = text.indexOf('=')
  const semicolon = text.indexOf(';')
  if (first < 1) return null
  const end = semicolon < 0 ? text.length : semicolon
  const name = text.slice(0, first).trim()
  const value = text.slice(first + 1, end).trim()
  if (name === '') return null
  let domain = url.hostname.toLowerCase()
  let path = defaultPath(url.pathname)
  let secure = false
  let httpOnly = false
  let expiresAt = null
  const attributes = text.slice(end + 1).split(';')
  for (const attribute of attributes) {
    const at = attribute.indexOf('=')
    const key = (at < 0 ? attribute : attribute.slice(0, at)).trim().toLowerCase()
    const raw = at < 0 ? '' : attribute.slice(at + 1).trim()
    if (key === 'domain' && raw !== '') domain = raw.replace(/^\./, '').toLowerCase()
    else if (key === 'path' && raw !== '') path = raw
    else if (key === 'secure') secure = true
    else if (key === 'httponly') httpOnly = true
    else if (key === 'max-age') {
      const seconds = Number(raw)
      if (Number.isFinite(seconds)) expiresAt = Date.now() + seconds * 1000
    } else if (key === 'expires' && expiresAt === null) {
      const at2 = Date.parse(raw)
      if (Number.isFinite(at2)) expiresAt = at2
    }
  }
  // A cookie whose Domain does not cover the host that set it is refused: a
  // server cannot set a cookie for a domain it does not serve.
  const host = url.hostname.toLowerCase()
  const bare = domain.replace(/^\./, '')
  if (host !== bare && !host.endsWith('.' + bare)) return null
  return new Cookie({ name, value, domain, path, secure, httpOnly, expiresAt })
}

/** The default cookie path of a request path, per RFC 6265. */
export function defaultPath(pathname) {
  const path = String(pathname ?? '/')
  if (!path.startsWith('/')) return '/'
  const last = path.lastIndexOf('/')
  if (last <= 0) return '/'
  return path.slice(0, last)
}

/**
 * Build one header map from what a caller wrote.
 *
 * A caller has a header list in a terminal, not a JSON object, so a `Name: value`
 * per line is accepted; an object is accepted too because a tool call is JSON.
 * Names are lowercased for lookup and kept in their original case for the wire.
 * @param {string|Record<string,string|string[]>|Array<[string,string]>|undefined} input
 * @returns {Record<string,string|string[]>}
 */
export function normalizeHeaders(input) {
  const out = {}
  if (input === undefined || input === null) return out
  if (Array.isArray(input)) {
    for (const pair of input) {
      if (!Array.isArray(pair) || pair.length < 2) continue
      appendHeader(out, String(pair[0]), String(pair[1]))
    }
    return out
  }
  if (typeof input === 'object') {
    for (const [name, value] of Object.entries(input)) {
      if (Array.isArray(value)) for (const item of value) appendHeader(out, name, String(item))
      else if (value !== undefined && value !== null) appendHeader(out, name, String(value))
    }
    return out
  }
  for (const line of String(input).split(/\r?\n/)) {
    const at = line.indexOf(':')
    if (at < 1) continue
    appendHeader(out, line.slice(0, at), line.slice(at + 1).trim())
  }
  return out
}

/** Add one header value, keeping a repeated name as a list. */
function appendHeader(out, name, value) {
  const key = String(name).trim()
  if (key === '') return
  // The real name wins over a different case of the same name, because HTTP
  // header names are case-insensitive and Node sends both otherwise.
  const existing = Object.keys(out).find((known) => known.toLowerCase() === key.toLowerCase()) ?? key
  if (out[existing] === undefined) out[existing] = value
  else if (Array.isArray(out[existing])) out[existing].push(value)
  else out[existing] = [out[existing], value]
}

/** Look one header up case-insensitively. */
export function headerValue(headers, name) {
  const wanted = String(name).toLowerCase()
  for (const [key, value] of Object.entries(headers ?? {})) {
    if (key.toLowerCase() !== wanted) continue
    return Array.isArray(value) ? value.join(', ') : String(value)
  }
  return undefined
}

/** A short stable digest of a response body, for comparing two attempts. */
export function digestBody(buffer) {
  return createHash('sha256').update(buffer).digest('hex').slice(0, 16)
}

/**
 * Decode a body to text with the charset the response declared.
 *
 * LuCI answers `text/html; charset=utf-8`, and a Chinese login page read as
 * latin1 is mojibake, so the declared charset is honoured and a charset Node
 * does not know falls back to UTF-8 instead of throwing.
 * @param {Buffer} buffer
 * @param {string|undefined} contentType
 */
export function decodeText(buffer, contentType) {
  const match = /charset\s*=\s*"?([\w.+-]+)"?/i.exec(String(contentType ?? ''))
  const label = match ? match[1].toLowerCase() : 'utf-8'
  try {
    return new TextDecoder(label).decode(buffer)
  } catch {
    return buffer.toString('utf8')
  }
}

/**
 * Undo the content encoding a response declared.
 *
 * A server that answers gzip and a caller that reads bytes would compare two
 * compressed blobs and call two different pages identical, so the encoding is
 * applied here and reported in `decoded`.
 * @param {Buffer} buffer
 * @param {string|undefined} encoding
 */
export function decodeContent(buffer, encoding) {
  const value = String(encoding ?? '').toLowerCase().trim()
  const limit = { maxOutputLength: DEFAULT_MAX_BODY_BYTES * 8 }
  if (value === 'gzip' || value === 'x-gzip') return gunzipSync(buffer, limit)
  if (value === 'deflate') return inflateSync(buffer, limit)
  if (value === 'br') return brotliDecompressSync(buffer, limit)
  return buffer
}

/**
 * Send one HTTP request and measure it.
 *
 * @param {{
 *   url: string,
 *   method?: string,
 *   headers?: any,
 *   body?: string|Buffer|null,
 *   timeoutMs?: number,
 *   redirect?: 'manual'|'follow'|'error',
 *   maxRedirects?: number,
 *   insecure?: boolean,
 *   maxBodyBytes?: number,
 *   cookieJar?: CookieJar|null,
 *   saveCookies?: boolean,
 *   decompress?: boolean,
 *   signal?: AbortSignal,
 * }} options
 */
export async function sendRequest(options = {}) {
  const startedAt = Date.now()
  const redirectMode = REDIRECT_MODES.includes(options.redirect) ? options.redirect : 'manual'
  const maxRedirects = Math.max(0, Math.min(20, Number(options.maxRedirects) || 5))
  const timeoutMs = Math.max(100, Math.min(300000, Number(options.timeoutMs) || DEFAULT_TIMEOUT_MS))
  const maxBodyBytes = Math.max(1, Math.min(64 * 1024 * 1024, Number(options.maxBodyBytes) || DEFAULT_MAX_BODY_BYTES))
  const jar = options.cookieJar instanceof CookieJar ? options.cookieJar : null
  const hops = []
  let currentUrl = parseTarget(options.url)
  let method = String(options.method ?? 'GET').toUpperCase()
  let body = options.body === undefined || options.body === null ? null : Buffer.isBuffer(options.body) ? options.body : Buffer.from(String(options.body))
  const headers = normalizeHeaders(options.headers)
  let response = null
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    response = await sendOnce({
      url: currentUrl,
      method,
      headers: { ...headers, ...cookieHeaders(jar, currentUrl) },
      body,
      timeoutMs,
      insecure: options.insecure === true,
      maxBodyBytes,
      saveCookies: options.saveCookies !== false,
      decompress: options.decompress !== false,
      jar,
      signal: options.signal,
    })
    if (![301, 302, 303, 307, 308].includes(response.status) || redirectMode === 'manual') break
    const location = headerValue(response.headers, 'location')
    if (location === undefined || location === '') break
    if (redirectMode === 'error') {
      fail(Code.BROWSER_FAILED, 'The target answered ' + response.status + ' and redirects are refused (redirect:"error").')
    }
    if (hop === maxRedirects) break
    hops.push({ status: response.status, location })
    currentUrl = parseTarget(new URL(location, currentUrl).toString())
    if (response.status === 303 || ((response.status === 301 || response.status === 302) && method !== 'GET' && method !== 'HEAD')) {
      method = 'GET'
      body = null
    }
  }
  response.hops = hops
  response.durationMs = Date.now() - startedAt
  response.finalUrl = response.url
  response.requestedUrl = parseTarget(options.url).url
  return response
}

/** Whether a header map already carries a name, whatever its case. */
function hasHeader(headers, name) {
  const wanted = String(name).toLowerCase()
  return Object.keys(headers ?? {}).some((key) => key.toLowerCase() === wanted)
}

/** The Cookie header of the jar for a URL, as a header map fragment. */
function cookieHeaders(jar, url) {
  if (jar === null) return {}
  const cookie = jar.header(url)
  return cookie === '' ? {} : { cookie }
}

/** Validate one target URL and report the exact reason when it is not usable. */
export function parseTarget(value) {
  const text = String(value ?? '').trim()
  if (text === '') fail(Code.INVALID_ARGUMENT, 'A request needs a target URL.')
  let url
  try {
    url = new URL(text)
  } catch {
    fail(Code.INVALID_ARGUMENT, '"' + text + '" is not a URL. Write it with a scheme, e.g. http://192.168.1.1/cgi-bin/luci.')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    fail(Code.INVALID_ARGUMENT, 'Only http and https are supported; "' + url.protocol + '" is not.')
  }
  return url
}

/**
 * One request, one connection, no reuse.
 *
 * The socket is destroyed on timeout and the body is capped while it is read,
 * so neither a hung server nor an endless page can turn one attempt into a run
 * that never finishes.
 */
function sendOnce(options) {
  return new Promise((resolve, reject) => {
    const url = options.url
    const secure = url.protocol === 'https:'
    const transport = secure ? httpsRequest : httpRequest
    const timeoutMs = options.timeoutMs
    const maxBodyBytes = options.maxBodyBytes
    // Measured from before the connection is built, so a DNS lookup and a
    // connect are part of the duration a caller compares.
    const startAt = Date.now()
    let settled = false
    const finish = (error, value) => {
      if (settled) return
      settled = true
      if (error) reject(error)
      else resolve(value)
    }
    let request
    try {
      // A body without a Content-Length is sent chunked, and a CGI gateway
      // that reads CONTENT_LENGTH as a number answers 500: measured against
      // LuCI, `POST /cgi-bin/luci` died in protocol.lua arithmetic on a nil
      // value until the length was written. The header is added here when the
      // caller named none and the body has a known length.
      const headers = { ...options.headers }
      if (options.body !== null && options.body !== undefined && hasHeader(headers, 'content-length') === false && hasHeader(headers, 'transfer-encoding') === false) {
        headers['Content-Length'] = String(options.body.length)
      }
      request = transport(
        {
          protocol: url.protocol,
          hostname: url.hostname,
          port: url.port === '' ? (secure ? 443 : 80) : Number(url.port),
          path: url.pathname + url.search,
          method: options.method,
          headers,
          // A fresh connection per attempt: a reused socket answered with the
          // previous request's state on a server that advertises Keep-Alive.
          agent: false,
          rejectUnauthorized: options.insecure !== true,
          servername: url.hostname,
        },
        (response) => {
          const chunks = []
          let size = 0
          let truncated = false
          const setCookies = toList(response.headers['set-cookie'])
          const stored = options.jar && options.saveCookies !== false ? options.jar.store(url.toString(), setCookies) : []
          response.on('data', (chunk) => {
            if (truncated) return
            size += chunk.length
            if (size > maxBodyBytes) {
              chunks.push(chunk.subarray(0, Math.max(0, chunk.length - (size - maxBodyBytes))))
              truncated = true
              // The rest of the body is not read: a caller asked for a capped
              // answer, not for the whole page.
              response.destroy()
              return
            }
            chunks.push(chunk)
          })
          const done = () => {
            let raw = Buffer.concat(chunks)
            let decoded = false
            if (options.decompress !== false && raw.length > 0) {
              try {
                const next = decodeContent(raw, headerValue(response.headers, 'content-encoding'))
                if (next !== raw) {
                  decoded = true
                  raw = next.length > maxBodyBytes ? next.subarray(0, maxBodyBytes) : next
                  if (next.length > maxBodyBytes) truncated = true
                }
              } catch {
                /* an encoding this run cannot undo is returned as it arrived */
              }
            }
            const contentType = headerValue(response.headers, 'content-type')
            finish(null, {
              url: url.toString(),
              method: options.method,
              status: response.statusCode ?? 0,
              statusText: response.statusMessage ?? '',
              headers: response.headers,
              httpVersion: response.httpVersion ?? '',
              remoteAddress: response.socket?.remoteAddress ?? null,
              body: raw,
              text: decodeText(raw, contentType),
              bytes: raw.length,
              digest: digestBody(raw),
              setCookies,
              cookies: stored.map((cookie) => cookie.toJSON()),
              truncated,
              decoded,
              elapsedMs: Date.now() - startAt,
            })
          }
          response.on('end', done)
          response.on('close', done)
          response.on('error', () => done())
        },
      )
    } catch (error) {
      finish(mapError(error, url))
      return
    }
    request.setTimeout(timeoutMs, () => {
      request.destroy(mapError(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }), url, ' timed out after ' + timeoutMs + 'ms'))
    })
    request.on('error', (error) => finish(mapError(error, url)))
    if (options.signal !== undefined) {
      if (options.signal.aborted) {
        request.destroy()
        finish(new Error('aborted'))
        return
      }
      options.signal.addEventListener('abort', () => {
        request.destroy()
        finish(new Error('aborted'))
      }, { once: true })
    }
    if (options.body !== null && options.body !== undefined) request.write(options.body)
    request.end()
  })
}

/** Normalize a Node header value into a list of strings. */
function toList(value) {
  if (value === undefined) return []
  return Array.isArray(value) ? value.map((item) => String(item)) : [String(value)]
}

/** Turn a socket failure into the stable code a caller can branch on. */
function mapError(error, url, extra = '') {
  const code = String(error?.code ?? '')
  const target = url.hostname + (url.port === '' ? '' : ':' + url.port)
  if (code === 'ECONNREFUSED') return failAndReturn(Code.BROWSER_UNAVAILABLE, 'Nothing accepted a connection on ' + target + extra + '.')
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return failAndReturn(Code.BROWSER_UNAVAILABLE, 'The host "' + url.hostname + '" did not resolve.')
  if (code === 'ETIMEDOUT' || code === 'ESOCKETTIMEDOUT') return failAndReturn(Code.BROWSER_TIMEOUT, target + extra + '.')
  if (code === 'ECONNRESET' || code === 'EPIPE') return failAndReturn(Code.BROWSER_FAILED, target + ' reset the connection' + extra + '.')
  if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH') return failAndReturn(Code.BROWSER_UNAVAILABLE, target + ' is unreachable from this machine.')
  if (/certificate|self.signed|SSL|TLS/i.test(String(error?.message ?? ''))) {
    return failAndReturn(Code.BROWSER_FAILED, 'TLS with ' + target + ' failed: ' + String(error?.message ?? error) + '. Pass insecure:true for a self-signed certificate.')
  }
  return failAndReturn(Code.BROWSER_FAILED, 'The request to ' + target + ' failed: ' + String(error?.message ?? error) + extra + '.')
}

/**
 * Build the error object a rejection carries, without throwing here.
 *
 * The message starts with the stable code, because a caller that reads only
 * `error.message` (the tool layer does) otherwise cannot tell a refused
 * connection from a timeout.
 */
function failAndReturn(code, message) {
  const error = new Error(code + ': ' + message)
  error.code = code
  return error
}

/**
 * Read the version and title of a page, which is what identifies a login page.
 *
 * A brute-force hit is often not a status code but the disappearance of the
 * login form, so the fields a caller compares are read here: the title, whether
 * a password field is present, and the size.
 * @param {string} text
 */
export function describePage(text) {
  const html = String(text ?? '')
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]?.trim() ?? ''
  const passwordField = /type\s*=\s*["']?password/i.test(html)
  const formAction = /<form[^>]*action\s*=\s*["']([^"']*)["']/i.exec(html)?.[1] ?? ''
  return {
    title: title.replace(/\s+/g, ' ').slice(0, 200),
    passwordField,
    formAction,
    hasLoginForm: passwordField || /login/i.test(html) && /password|psd/i.test(html),
  }
}
