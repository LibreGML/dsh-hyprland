/**
 * hypr_http: the requests a page cannot make, and the run a credential needs.
 *
 * The rest of this plugin drives a browser that already holds a session. A
 * penetration test against a gateway login page starts before any session
 * exists: the target is an address, the credential field is a form field, and
 * whether an attempt worked is a difference between two responses. This tool is
 * that: one measured request, a wordlist run under a rate ceiling, and a login
 * that keeps its session for the next request.
 *
 * `request` is the primitive — every method, header, body, redirect policy,
 * cookie jar and timeout, reported with status, byte count, digest, timing and
 * the page it answered.
 * `brute` is the run — two lists expanded (inline, a file, `{a,b}`, `{1..9}`), a
 * request template, a concurrency and a rate ceiling, and a verdict made of the
 * rules a caller names: status, a body regex, a length delta against a
 * baseline, a session cookie, a location or a header. A missed password is
 * masked; a hit is shown.
 * `login` is one form submission: the body is built from field names, the
 * session cookie is kept, and the verdict says whether it was accepted.
 * @module dsh-hyprland/tools/http
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { Code, fail } from '../core/errors.js'
import { CookieJar, describePage, normalizeHeaders, sendRequest } from '../browser/http.js'
import { buildRules, judgeResponse, maskSecret, runBrute } from '../browser/brute.js'
import { expandList } from '../browser/wordlist.js'
import { guard, optionalBoolean, optionalInteger, OUTPUT_SCHEMA, renderValue, toolParameters } from './helpers.js'

export const ACTIONS = ['request', 'brute', 'login']

export const DESCRIPTION =
  'Send HTTP to a target that is not a browser page, and run a credential list against it. ' +
  '"request" is one measured request — method, headers, body, redirect policy, timeout, cookie jar — ' +
  'answered with status, byte count, sha256 digest, timing and the page title; redirects are NOT ' +
  'followed by default because the 302 is a login acceptance. "brute" expands a user and a password ' +
  'list (inline, a file with @path, or braces like {a,b} and {1..9}), sends a request template with ' +
  '${username}/${password} placeholders, runs it with a concurrency and a rate ceiling, and judges every ' +
  'answer with the rules you name (successStatus, successRegex, successCookie, successLocation, ' +
  'successLengthDelta, successHeader): a hit shows the password, a miss is masked. "login" submits one ' +
  'form, keeps its session cookie, and reports whether it was accepted. Cookies are kept across calls ' +
  'with cookie:true or in a file with cookieFile.'

export function createHttpTool({ service }) {
  return {
    name: 'hypr_http',
    description: DESCRIPTION,
    parameters: toolParameters({
      action: { type: 'string', enum: ACTIONS, required: true, description: 'The operation: request, brute or login.' },
      url: { type: 'string', description: 'The target URL, e.g. http://192.168.1.1/cgi-bin/luci. brute: a template with ${username} and ${password}.' },
      method: { type: 'string', description: 'The HTTP method (default: POST for brute and login, GET for request).' },
      headers: { type: 'string', description: 'Headers, one "Name: value" per line. brute: placeholders are expanded here too.' },
      body: { type: 'string', description: 'The request body. brute: a template with ${username} and ${password}; omitted for login builds the form.' },
      contentType: { type: 'string', description: 'A Content-Type to send (e.g. application/x-www-form-urlencoded).' },
      redirect: { type: 'string', enum: ['manual', 'follow', 'error'], description: 'Redirect policy (default manual: a 302 is reported, not followed).' },
      maxRedirects: { type: 'integer', description: 'redirect:follow: how many hops to follow (0-20, default 5).' },
      insecure: { type: 'boolean', description: 'Accept a self-signed TLS certificate (default false).' },
      timeoutMs: { type: 'integer', description: 'Per-request timeout (100-300000, default 10000).' },
      maxBodyBytes: { type: 'integer', description: 'How much of a response body is read before it is cut (default 2 MiB).' },
      decompress: { type: 'boolean', description: 'Undo gzip/deflate/br response encoding (default true).' },
      cookie: { type: 'boolean', description: 'Use the plugin session jar, so a login here is sent by the next request (default false).' },
      cookieFile: { type: 'string', description: 'Read the cookie jar from this JSON file and write it back after the call.' },
      saveCookies: { type: 'boolean', description: 'Store the Set-Cookie of the response in the jar (default true).' },
      includeBody: { type: 'boolean', description: 'Return the response text (default true).' },
      bodyChars: { type: 'integer', description: 'request: how many response characters to return (default 4000).' },
      users: { type: 'string', description: 'brute: username list — inline (commas or newlines), a file with @path, or braces like {a,b}.' },
      passwords: { type: 'string', description: 'brute: password list in the same forms as users.' },
      combine: { type: 'string', enum: ['cartesian', 'zip', 'spray'], description: 'brute: cartesian (every pair), zip (by position) or spray (one password for every user).' },
      encoding: { type: 'string', enum: ['none', 'url', 'form', 'json'], description: 'brute/login: how a credential is encoded where it is substituted (default none).' },
      concurrency: { type: 'integer', description: 'brute: parallel attempts (1-64, default 1; capped by the rate).' },
      delayMs: { type: 'integer', description: 'brute: wait before every attempt (default 0).' },
      jitterMs: { type: 'integer', description: 'brute: add up to this much random delay per attempt (default 0).' },
      rate: { type: 'integer', description: 'brute: attempts per second ceiling (default 0: none).' },
      retries: { type: 'integer', description: 'brute: how many times a failed connection is retried (0-5, default 0).' },
      maxAttempts: { type: 'integer', description: 'brute: refuse a product larger than this (default 100000).' },
      stopOnHit: { type: 'boolean', description: 'brute: stop after the first hit (default false).' },
      maxMisses: { type: 'integer', description: 'brute: stop after this many misses in a row, for a lockout policy (default 0: never).' },
      successStatus: { type: 'string', description: 'brute/login: status or class that means accepted, e.g. "302", "2xx" or "200,302".' },
      successRegex: { type: 'string', description: 'brute/login: a regular expression the accepted body matches.' },
      successCookie: { type: 'string', description: 'brute/login: a cookie name that only an accepted response sets, e.g. sysauth.' },
      successLocation: { type: 'string', description: 'brute/login: text the Location header of an accepted response contains.' },
      successLengthDelta: { type: 'integer', description: 'brute: a body length difference from the baseline that means accepted.' },
      successHeader: { type: 'object', additionalProperties: false, properties: { name: { type: 'string', required: true }, contains: { type: 'string' } }, description: 'brute: a response header (and text) that means accepted.' },
      failureStatus: { type: 'string', description: 'brute/login: a status that means rejected, e.g. "200" for a login page that re-renders its form. A failure rule refutes a success rule.' },
      failureRegex: { type: 'string', description: 'brute/login: a regular expression a rejected body matches, e.g. "login_password". The reliable verdict when both answers are 200.' },
      lockoutStatus: { type: 'string', description: 'brute: a status that means the target locked the account, e.g. "429" or "403". A lockout stops the run instead of grinding the rest of the list.' },
      lockoutRegex: { type: 'string', description: 'brute: a body expression that means the target locked the account, e.g. "超过.{0,8}次|too many attempts|try again later". A lockout is a stop, not a miss.' },
      baseline: {
        type: 'object',
        additionalProperties: false,
        properties: {
          url: { type: 'string' },
          method: { type: 'string' },
          headers: { type: 'string' },
          body: { type: 'string' },
          username: { type: 'string' },
          password: { type: 'string' },
        },
        description: 'brute: the request a bad credential gets, measured before the run. Needed for successLengthDelta.',
      },
      userField: { type: 'string', description: 'login: the username form field (default "username").' },
      passField: { type: 'string', description: 'login: the password form field (default "psd").' },
      username: { type: 'string', description: 'login: the username to submit.' },
      password: { type: 'string', description: 'login: the password to submit.' },
      fields: { type: 'object', additionalProperties: true, description: 'login: extra form fields, e.g. {csrf: "..."}.' },
      reveal: { type: 'boolean', description: 'brute: show every attempted password instead of masking the misses (default false).' },
      limit: { type: 'integer', description: 'brute: how many per-attempt rows to return (default 50, 0 for none).' },
      out: { type: 'string', description: 'Write the full result as JSON to this path.' },
    }),
    output: { schema: OUTPUT_SCHEMA, render: renderValue },
    async execute(args, exec) {
      return guard(async () => {
        if (service.config.dryRun === true) {
          return { action: args.action, dryRun: true, note: 'a dry run answers the plan, not the network' }
        }
        const action = String(args.action ?? '')
        if (!ACTIONS.includes(action)) fail(Code.INVALID_ARGUMENT, 'Unknown action "' + action + '". Use ' + ACTIONS.join(', ') + '.')
        const jar = resolveJar(service, args)
        try {
          if (action === 'request') {
            const response = await sendRequest(requestOptions(args, jar, exec))
            return summarize(response, args)
          }
          if (action === 'login') {
            const result = await runLogin(args, jar, exec)
            writeJar(args, jar)
            return result
          }
          const result = await runBrute({
            url: String(args.url ?? ''),
            method: String(args.method ?? 'POST'),
            headers: args.headers,
            body: args.body ?? null,
            users: expandList({ value: args.users, name: 'users' }),
            passwords: expandList({ value: args.passwords, name: 'passwords' }),
            combine: args.combine,
            encoding: args.encoding,
            concurrency: optionalInteger(args.concurrency, 1, 'concurrency', 64),
            delayMs: optionalInteger(args.delayMs, 0, 'delayMs', 600000),
            jitterMs: optionalInteger(args.jitterMs, 0, 'jitterMs', 600000),
            rate: optionalInteger(args.rate, 0, 'rate', 1000),
            timeoutMs: optionalInteger(args.timeoutMs, 10000, 'timeoutMs', 300000),
            retries: optionalInteger(args.retries, 0, 'retries', 5),
            maxAttempts: optionalInteger(args.maxAttempts, 100000, 'maxAttempts', 1000000),
            stopOnHit: optionalBoolean(args.stopOnHit, false),
            maxMisses: optionalInteger(args.maxMisses, 0, 'maxMisses', 1000000),
            redirect: args.redirect,
            insecure: optionalBoolean(args.insecure, false),
            maxBodyBytes: optionalInteger(args.maxBodyBytes, 2 * 1024 * 1024, 'maxBodyBytes', 64 * 1024 * 1024),
            // The success rules have to travel with the run: buildRules reads
            // them from its options, and passing only the failure rules made
            // every successStatus in the tool schema inert.
            successStatus: args.successStatus,
            successRegex: args.successRegex,
            successCookie: args.successCookie,
            successLocation: args.successLocation,
            successLengthDelta: optionalInteger(args.successLengthDelta, 0, 'successLengthDelta', 100000000),
            successHeader: args.successHeader,
            ignoreCase: true,
            failureStatus: args.failureStatus,
            failureRegex: args.failureRegex,
            lockoutStatus: args.lockoutStatus,
            lockoutRegex: args.lockoutRegex,
            baseline: args.baseline,
            session: optionalBoolean(args.cookie, false) ? 'shared' : 'isolated',
            reveal: optionalBoolean(args.reveal, false),
            limit: optionalInteger(args.limit, 50, 'limit', 10000),
            signal: exec.signal,
          })
          if (typeof args.out === 'string' && args.out !== '') writeJson(args.out, result)
          return result
        } finally {
          writeJar(args, jar)
        }
      })
    },
  }
}

/** The request options one `request` action maps to. */
function requestOptions(args, jar, exec) {
  const headers = normalizeHeaders(args.headers)
  if (typeof args.contentType === 'string' && args.contentType !== '' && headers['Content-Type'] === undefined && headers['content-type'] === undefined) {
    headers['Content-Type'] = args.contentType
  }
  return {
    url: String(args.url ?? ''),
    method: String(args.method ?? 'GET'),
    headers,
    body: args.body === undefined || args.body === null ? null : String(args.body),
    timeoutMs: optionalInteger(args.timeoutMs, 10000, 'timeoutMs', 300000),
    redirect: args.redirect ?? 'manual',
    maxRedirects: optionalInteger(args.maxRedirects, 5, 'maxRedirects', 20),
    insecure: optionalBoolean(args.insecure, false),
    maxBodyBytes: optionalInteger(args.maxBodyBytes, 2 * 1024 * 1024, 'maxBodyBytes', 64 * 1024 * 1024),
    cookieJar: jar,
    saveCookies: optionalBoolean(args.saveCookies, true),
    decompress: optionalBoolean(args.decompress, true),
    signal: exec.signal,
  }
}

/**
 * One form submission, with the session it earns.
 *
 * The body is built from the field names when the caller names none, because a
 * login page is a field name and a value: writing that by hand in a template is
 * how a wrong field name (`password` for LuCI's `psd`) reads as a wrong
 * password forever.
 */
async function runLogin(args, jar, exec) {
  const username = String(args.username ?? '')
  if (username === '') fail(Code.INVALID_ARGUMENT, 'login needs "username".')
  if (typeof args.password !== 'string' || args.password === '') fail(Code.INVALID_ARGUMENT, 'login needs "password".')
  const userField = String(args.userField ?? 'username')
  const passField = String(args.passField ?? 'psd')
  const fields = args.fields !== null && typeof args.fields === 'object' ? args.fields : {}
  const parts = []
  parts.push(formEncode(userField, username))
  parts.push(formEncode(passField, String(args.password)))
  for (const [name, value] of Object.entries(fields)) parts.push(formEncode(name, String(value)))
  const body = typeof args.body === 'string' && args.body !== '' ? args.body : parts.join('&')
  const headers = normalizeHeaders(args.headers)
  if (headers['Content-Type'] === undefined && headers['content-type'] === undefined) {
    headers['Content-Type'] = 'application/x-www-form-urlencoded'
  }
  const response = await sendRequest({
    url: String(args.url ?? ''),
    method: String(args.method ?? 'POST'),
    headers,
    body,
    timeoutMs: optionalInteger(args.timeoutMs, 10000, 'timeoutMs', 300000),
    redirect: args.redirect ?? 'manual',
    maxRedirects: optionalInteger(args.maxRedirects, 5, 'maxRedirects', 20),
    insecure: optionalBoolean(args.insecure, false),
    maxBodyBytes: optionalInteger(args.maxBodyBytes, 2 * 1024 * 1024, 'maxBodyBytes', 64 * 1024 * 1024),
    cookieJar: jar,
    saveCookies: true,
    decompress: optionalBoolean(args.decompress, true),
    signal: exec.signal,
  })
  const rules = buildRules(args)
  const verdict = judgeResponse(response, rules, null)
  const page = describePage(response.text)
  const cookies = jar.list()
  return {
    action: 'login',
    url: response.url,
    username,
    password: maskSecret(String(args.password)),
    status: response.status,
    statusText: response.statusText,
    bytes: response.bytes,
    digest: response.digest,
    durationMs: response.durationMs,
    // A cookie is the only proof a login page accepted: a 200 that re-renders
    // the form is not an acceptance, and the raw Set-Cookie is what says so.
    setCookies: response.setCookies,
    cookies,
    hit: verdict.hit,
    matched: verdict.matched,
    page,
    accepted: verdict.hit || cookies.length > 0,
    headers: { location: response.headers?.location ?? null },
  }
}

/** One form field, percent-encoded the way a browser encodes it. */
function formEncode(name, value) {
  return encodeURIComponent(name) + '=' + encodeURIComponent(value)
}

/** The jar an action uses: the plugin session jar, a file, or a fresh one. */
function resolveJar(service, args) {
  const path = typeof args.cookieFile === 'string' && args.cookieFile !== '' ? args.cookieFile : ''
  if (path !== '') {
    const jar = new CookieJar()
    try {
      const text = readFileSync(path, 'utf8')
      jar.load(JSON.parse(text))
    } catch (error) {
      // A missing file is a fresh jar; a present but unreadable one is a
      // refusal, because silently starting empty loses a session a caller kept.
      if (error?.code !== 'ENOENT') fail(Code.INVALID_ARGUMENT, 'The cookie file "' + path + '" is not readable JSON: ' + String(error?.message ?? error) + '.')
    }
    return jar
  }
  return optionalBoolean(args.cookie, false) ? service.httpJar : new CookieJar()
}

/** Persist the jar back to its file, when the caller named one. */
function writeJar(args, jar) {
  const path = typeof args.cookieFile === 'string' && args.cookieFile !== '' ? args.cookieFile : ''
  if (path === '' || jar === null || typeof jar.list !== 'function') return
  writeJson(path, jar.list())
}

/** Write one JSON document, creating the directory it needs. */
function writeJson(path, value) {
  const file = String(path)
  try {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify(value, null, 2) + '\n')
  } catch (error) {
    fail(Code.INVALID_ARGUMENT, 'Could not write "' + file + '": ' + String(error?.message ?? error) + '.')
  }
}

/** The response, with the body the caller asked for and nothing it did not. */
function summarize(response, args) {
  const include = optionalBoolean(args.includeBody, true)
  const chars = optionalInteger(args.bodyChars, 4000, 'bodyChars', 2000000)
  const page = describePage(response.text)
  return {
    url: response.url,
    finalUrl: response.finalUrl,
    method: response.method,
    status: response.status,
    statusText: response.statusText,
    bytes: response.bytes,
    digest: response.digest,
    durationMs: response.durationMs,
    httpVersion: response.httpVersion,
    remoteAddress: response.remoteAddress,
    headers: response.headers,
    setCookies: response.setCookies,
    redirects: response.hops,
    truncated: response.truncated,
    decoded: response.decoded,
    page,
    ...(include ? { text: response.text.slice(0, chars), textTruncated: response.text.length > chars } : {}),
  }
}
