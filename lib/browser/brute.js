/**
 * The brute-force engine: a request template, two lists, and a verdict.
 *
 * This is the part that has to be right, because a wrong verdict is worse than
 * a run that never happened: a login page that answers 200 for both a bad and a
 * good credential makes a status-only judge call every attempt a hit. So the
 * verdict is a list of rules the caller names (status, body length against a
 * baseline, a body regex, a session cookie, a location, a response header), any
 * one of which is a hit, and the baseline is measured before the run instead of
 * guessed from the first attempt — the first attempt is a credential, not a
 * reference.
 *
 * The other measured decisions:
 * - a run has a rate ceiling, because the target is a router with a lockout
 *   policy and 40 parallel requests is how an account is locked before the
 *   right password is tried;
 * - a miss streak stops the run, because the same lockout answers every later
 *   attempt;
 * - the password of a failed attempt is masked in the result, because the
 *   result is written to a session log and a dictionary is a credential; the
 *   password of a hit is shown, because that is the answer.
 * @module dsh-hyprland/browser/brute
 */
import { Code, fail } from '../core/errors.js'
import { CookieJar, sendRequest } from './http.js'
import { buildPairs, expandTemplate, pendingPlaceholders } from './wordlist.js'

/** How many attempts run at once when the caller names nothing. */
export const DEFAULT_CONCURRENCY = 1

/** How many results a run returns when the caller names nothing. */
export const DEFAULT_LIMIT = 50

/** How many misses in a row stop a run when the caller names nothing. */
export const DEFAULT_MAX_MISSES = 0

/** A status matcher: `200`, `2xx`, `200,302`, or `200-299`. */
export function parseStatusMatcher(spec) {
  if (spec === undefined || spec === null || spec === '') return null
  const values = Array.isArray(spec) ? spec.map((item) => String(item)) : [String(spec)]
  const ranges = []
  for (const raw of values) {
    for (const part of raw.split(',').map((item) => item.trim()).filter(Boolean)) {
      const code = part.toLowerCase()
      if (/^\dxx$/.test(code)) {
        const base = Number(code[0]) * 100
        ranges.push([base, base + 99])
        continue
      }
      const span = /^(\d{3})\s*-\s*(\d{3})$/.exec(code)
      if (span) {
        ranges.push([Number(span[1]), Number(span[2])])
        continue
      }
      if (/^\d{3}$/.test(code)) {
        ranges.push([Number(code), Number(code)])
        continue
      }
      fail(Code.INVALID_ARGUMENT, 'Unreadable status matcher "' + part + '". Use 200, 2xx, 200,302 or 200-299.')
    }
  }
  return ranges.length === 0 ? null : ranges
}

/** Whether a status is inside a matcher built by {@link parseStatusMatcher}. */
export function statusMatches(ranges, status) {
  if (ranges === null) return false
  const value = Number(status)
  return ranges.some(([from, to]) => value >= from && value <= to)
}

/**
 * Judge one response against the rules the caller named.
 *
 * Every rule is independent and any one is a hit, because "a 302" and "a session
 * cookie appeared" are two observations of the same acceptance and a caller who
 * names both means either. A rule that cannot be evaluated (a length delta with
 * no baseline) is skipped with its reason rather than counted as a miss.
 * @param {{ status: number, bytes: number, text: string, headers: any, setCookies?: string[], cookies?: Array<{name: string}> }} response
 * @param {{
 *   statuses?: Array<[number,number]>|null,
 *   regex?: RegExp|null,
 *   lengthDelta?: number|null,
 *   cookie?: string|null,
 *   location?: string|null,
 *   header?: {name: string, contains: string}|null,
 * }} rules
 * @param {{ status?: number, bytes?: number, digest?: string }|null} [baseline]
 * @returns {{ hit: boolean, matched: string[], skipped: string[] }}
 */
export function judgeResponse(response, rules, baseline = null) {
  const matched = []
  const skipped = []
  const refuted = []
  // A failure rule is a refutation, not a second success rule: a login page
  // that re-renders its form answers 200 for a wrong credential, so a status
  // rule alone calls every attempt a hit. A response that carries the failure
  // marker is a miss whatever else matched.
  if (rules.failureStatuses !== undefined && rules.failureStatuses !== null && statusMatches(rules.failureStatuses, response.status)) {
    refuted.push('status ' + response.status)
  }
  if (rules.failureRegex instanceof RegExp && rules.failureRegex.test(String(response.text ?? ''))) {
    refuted.push('body matches ' + rules.failureRegex.source)
  }
  // A lockout is not a miss: the target says every later attempt will be
  // refused for a while, which is the one answer a run must stop on instead of
  // grinding through the rest of the list and locking the account longer.
  const locked =
    (rules.lockoutStatuses !== undefined && rules.lockoutStatuses !== null && statusMatches(rules.lockoutStatuses, response.status)) ||
    (rules.lockoutRegex instanceof RegExp && rules.lockoutRegex.test(String(response.text ?? '')))
  if (rules.statuses !== undefined && rules.statuses !== null) {
    if (statusMatches(rules.statuses, response.status)) matched.push('status ' + response.status)
  }
  if (rules.regex instanceof RegExp) {
    if (rules.regex.test(String(response.text ?? ''))) matched.push('body matches ' + rules.regex.source)
  }
  if (typeof rules.cookie === 'string' && rules.cookie !== '') {
    const wanted = rules.cookie.toLowerCase()
    const names = new Set()
    for (const header of response.setCookies ?? []) {
      const name = String(header).split('=')[0]?.trim().toLowerCase()
      if (name) names.add(name)
    }
    for (const cookie of response.cookies ?? []) names.add(String(cookie.name ?? '').toLowerCase())
    if (names.has(wanted)) matched.push('cookie ' + rules.cookie)
  }
  if (typeof rules.location === 'string' && rules.location !== '') {
    const location = String(response.headers?.location ?? '')
    if (location !== '' && location.toLowerCase().includes(rules.location.toLowerCase())) matched.push('location contains ' + rules.location)
  }
  if (rules.header !== undefined && rules.header !== null && typeof rules.header.name === 'string') {
    const value = response.headers?.[rules.header.name.toLowerCase()] ?? response.headers?.[rules.header.name]
    const text = Array.isArray(value) ? value.join(', ') : String(value ?? '')
    if (text !== '' && (rules.header.contains === undefined || text.includes(rules.header.contains))) {
      matched.push('header ' + rules.header.name)
    }
  }
  if (typeof rules.lengthDelta === 'number' && rules.lengthDelta > 0) {
    if (baseline === null || typeof baseline.bytes !== 'number') {
      skipped.push('lengthDelta needs a baseline body length')
    } else if (Math.abs(response.bytes - baseline.bytes) >= rules.lengthDelta) {
      matched.push('body length ' + (response.bytes - baseline.bytes >= 0 ? '+' : '') + (response.bytes - baseline.bytes))
    }
  }
  const hasSuccess =
    (rules.statuses !== undefined && rules.statuses !== null) ||
    rules.regex instanceof RegExp ||
    typeof rules.lengthDelta === 'number' ||
    (typeof rules.cookie === 'string' && rules.cookie !== '') ||
    (typeof rules.location === 'string' && rules.location !== '') ||
    (rules.header !== undefined && rules.header !== null)
  const hasFailure = (rules.failureStatuses !== undefined && rules.failureStatuses !== null) || rules.failureRegex instanceof RegExp
  // With both kinds of rule the success rule has to fire and the failure rule
  // must not; with only a failure rule the verdict is inverted, which is the
  // honest reading of "a response that still shows the form is a miss".
  let hit = false
  if (hasSuccess && hasFailure) hit = matched.length > 0 && refuted.length === 0
  else if (hasSuccess) hit = matched.length > 0
  else if (hasFailure) hit = refuted.length === 0
  return { hit: locked ? false : hit, locked, matched, skipped, refuted }
}

/** Whether a set of rules can ever call an attempt a hit. */
export function hasVerdict(rules) {
  if (rules.lockoutRegex instanceof RegExp) return true
  return (
    (rules.failureStatuses !== undefined && rules.failureStatuses !== null) ||
    rules.failureRegex instanceof RegExp ||
    (rules.statuses !== undefined && rules.statuses !== null) ||
    rules.regex instanceof RegExp ||
    typeof rules.lengthDelta === 'number' ||
    (typeof rules.cookie === 'string' && rules.cookie !== '') ||
    (typeof rules.location === 'string' && rules.location !== '') ||
    (rules.header !== undefined && rules.header !== null)
  )
}

/** Build the judge rules from tool arguments. */
export function buildRules(options = {}) {
  const statuses = parseStatusMatcher(options.successStatus ?? options.statuses)
  let regex = null
  if (typeof options.successRegex === 'string' && options.successRegex !== '') {
    try {
      regex = new RegExp(options.successRegex, options.ignoreCase === true ? 'i' : '')
    } catch (error) {
      fail(Code.INVALID_ARGUMENT, 'The successRegex is not a regular expression: ' + String(error?.message ?? error) + '.')
    }
  }
  const failureStatuses = parseStatusMatcher(options.failureStatus)
  const lockoutStatuses = parseStatusMatcher(options.lockoutStatus)
  let lockoutRegex = null
  if (typeof options.lockoutRegex === 'string' && options.lockoutRegex !== '') {
    try {
      lockoutRegex = new RegExp(options.lockoutRegex, options.ignoreCase === true ? 'i' : '')
    } catch (error) {
      fail(Code.INVALID_ARGUMENT, 'The lockoutRegex is not a regular expression: ' + String(error?.message ?? error) + '.')
    }
  }
  let failureRegex = null
  if (typeof options.failureRegex === 'string' && options.failureRegex !== '') {
    try {
      failureRegex = new RegExp(options.failureRegex, options.ignoreCase === true ? 'i' : '')
    } catch (error) {
      fail(Code.INVALID_ARGUMENT, 'The failureRegex is not a regular expression: ' + String(error?.message ?? error) + '.')
    }
  }
  const lengthDelta = Number(options.successLengthDelta)
  const header = options.successHeader
  return {
    statuses,
    regex,
    failureStatuses,
    failureRegex,
    lockoutStatuses,
    lockoutRegex,
    lengthDelta: Number.isFinite(lengthDelta) && lengthDelta > 0 ? lengthDelta : null,
    cookie: typeof options.successCookie === 'string' && options.successCookie !== '' ? options.successCookie : null,
    location: typeof options.successLocation === 'string' && options.successLocation !== '' ? options.successLocation : null,
    header: header !== undefined && header !== null && typeof header === 'object' && typeof header.name === 'string' ? { name: header.name, contains: String(header.contains ?? '') } : null,
  }
}

/**
 * Mask a credential for a result line.
 *
 * A missed password is not the answer and is a secret a caller did not ask to
 * print: the result is written into a conversation log, so it is shown by
 * length only. A hit is the answer and is printed.
 */
export function maskSecret(value) {
  const text = String(value ?? '')
  if (text === '') return ''
  return '*'.repeat(Math.min(12, text.length)) + '(' + text.length + ')'
}

/** A sleep that a signal interrupts, so an aborted run stops promptly. */
function sleep(ms, signal) {
  if (!(ms > 0)) return Promise.resolve()
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms)
    function done() {
      clearTimeout(timer)
      if (signal !== undefined) signal.removeEventListener('abort', done)
      resolve()
    }
    if (signal !== undefined) signal.addEventListener('abort', done, { once: true })
  })
}

/**
 * Run the attempts, in parallel, under a rate ceiling and a verdict.
 *
 * @param {{
 *   url: string,
 *   method?: string,
 *   headers?: any,
 *   body?: string|null,
 *   users?: string[],
 *   passwords?: string[],
 *   combine?: 'cartesian'|'zip'|'spray',
 *   encoding?: 'none'|'url'|'form'|'json',
 *   concurrency?: number,
 *   delayMs?: number,
 *   jitterMs?: number,
 *   rate?: number,
 *   timeoutMs?: number,
 *   retries?: number,
 *   maxAttempts?: number,
 *   stopOnHit?: boolean,
 *   maxMisses?: number,
 *   redirect?: 'manual'|'follow'|'error',
 *   insecure?: boolean,
 *   maxBodyBytes?: number,
 *   baseline?: { url?: string, method?: string, headers?: any, body?: string|null }|null,
 *   session?: 'isolated'|'shared',
 *   reveal?: boolean,
 *   limit?: number,
 *   signal?: AbortSignal,
 * }} options
 */
export async function runBrute(options = {}) {
  const startedAt = Date.now()
  const pairs = buildPairs({
    users: options.users ?? [],
    passwords: options.passwords ?? [],
    combine: options.combine ?? 'cartesian',
    max: Math.max(1, Number(options.maxAttempts) || 100000),
  })
  const rules = buildRules(options)
  if (!hasVerdict(rules)) {
    fail(
      Code.INVALID_ARGUMENT,
      'A brute-force run needs a verdict: name successStatus, successRegex, successCookie, successLocation, successLengthDelta or successHeader. Without one every attempt is a miss.',
    )
  }
  // An omitted limit is the default: `Number(undefined) || x` is a fallback but
  // `Number(undefined) ?? x` is NaN, and a NaN limit silently dropped every
  // row because `NaN > 0` is false.
  const rawLimit = Number(options.limit)
  const limit = Number.isFinite(rawLimit) ? Math.max(0, Math.min(10000, rawLimit)) : DEFAULT_LIMIT
  // Concurrency is capped by the rate: forty workers under a 5-per-second
  // ceiling are forty sleeping workers, not a faster run.
  const rate = Number(options.rate) > 0 ? Number(options.rate) : 0
  const wantedConcurrency = Math.max(1, Math.min(64, Number(options.concurrency) || DEFAULT_CONCURRENCY))
  const concurrency = rate > 0 ? Math.min(wantedConcurrency, Math.max(1, Math.ceil(rate))) : wantedConcurrency
  const delayMs = Math.max(0, Number(options.delayMs) || 0)
  const jitterMs = Math.max(0, Number(options.jitterMs) || 0)
  const timeoutMs = Math.max(100, Math.min(300000, Number(options.timeoutMs) || 10000))
  const retries = Math.max(0, Math.min(5, Number(options.retries) || 0))
  const stopOnHit = options.stopOnHit === true
  const maxMisses = Math.max(0, Number(options.maxMisses) || DEFAULT_MAX_MISSES)
  const reveal = options.reveal === true
  const encoding = options.encoding ?? 'none'
  const sharedJar = options.session === 'shared' ? new CookieJar() : null
  // The baseline is measured before any credential is sent, because the first
  // attempt is a credential and a baseline guessed from it is a guess.
  const baseline = await measureBaseline(options, rules)
  const state = {
    next: 0,
    finished: 0,
    hits: [],
    misses: 0,
    streak: 0,
    errors: 0,
    stopped: null,
    locked: null,
    results: [],
    lastStartedAt: 0,
  }
  const shouldStop = () => state.stopped !== null || (options.signal !== undefined && options.signal.aborted === true)
  const stop = (reason) => {
    if (state.stopped === null) state.stopped = reason
  }
  /** Wait for the next slot: the delay and the rate ceiling, in that order. */
  const waitTurn = async () => {
    if (delayMs > 0 || jitterMs > 0) {
      await sleep(delayMs + (jitterMs > 0 ? Math.floor(Math.random() * jitterMs) : 0), options.signal)
    }
    if (rate > 0) {
      const gap = 1000 / rate
      const now = Date.now()
      const ready = Math.max(now, state.lastStartedAt + gap)
      state.lastStartedAt = ready
      // The start times are reserved before the sleep, so parallel workers
      // cannot all start at once and call it a rate limit.
      await sleep(ready - now, options.signal)
    } else {
      state.lastStartedAt = Date.now()
    }
  }
  const attemptOnce = async (pair) => {
    const values = { username: pair.username, password: pair.password, user: pair.username, pass: pair.password, userid: pair.username }
    const url = expandTemplate(options.url, values, encoding === 'json' ? 'none' : encoding)
    const headers = applyHeaders(options.headers, values, encoding)
    const body = options.body === undefined || options.body === null ? null : expandTemplate(String(options.body), values, encoding)
    const jar = sharedJar ?? new CookieJar()
    const response = await sendRequest({
      url,
      method: options.method ?? 'POST',
      headers,
      body,
      timeoutMs,
      redirect: options.redirect ?? 'manual',
      insecure: options.insecure === true,
      maxBodyBytes: options.maxBodyBytes,
      cookieJar: jar,
      signal: options.signal,
      // A shared session keeps the cookies a previous attempt earned, which is
      // how a multi-step login (token, then credential) is possible.
      saveCookies: sharedJar !== null,
    })
    const verdict = judgeResponse(response, rules, baseline)
    return { response, verdict, jar }
  }
  const record = (pair, response, verdict, error) => {
    state.finished += 1
    if (error !== undefined && error !== null) {
      state.errors += 1
      if (limit > 0 && state.results.length < limit) {
        state.results.push({
          index: pair.index,
          username: pair.username,
          password: reveal ? pair.password : maskSecret(pair.password),
          status: 0,
          bytes: 0,
          digest: '',
          durationMs: 0,
          hit: false,
          error: String(error?.message ?? error),
          matched: [],
        })
      }
      return
    }
    // A lockout stops the run before it is counted as a miss: the target
    // refused every later attempt for a while, so continuing only extends it.
    if (verdict.locked === true) {
      state.locked = { index: pair.index, status: response.status, bytes: response.bytes }
      if (limit > 0 && state.results.length < limit) {
        state.results.push({
          index: pair.index,
          username: pair.username,
          password: reveal ? pair.password : maskSecret(pair.password),
          status: response.status,
          bytes: response.bytes,
          digest: response.digest,
          durationMs: response.durationMs,
          hit: false,
          locked: true,
          matched: verdict.matched,
          refuted: verdict.refuted,
        })
      }
      stop('lockout')
      return
    }
    if (verdict.hit) {
      state.streak = 0
      state.hits.push({
        index: pair.index,
        username: pair.username,
        password: pair.password,
        status: response.status,
        bytes: response.bytes,
        digest: response.digest,
        durationMs: response.durationMs,
        matched: verdict.matched,
        setCookies: response.setCookies,
        headers: { location: response.headers?.location ?? null },
      })
      if (limit > 0 && state.results.length < limit) {
        state.results.push({
          index: pair.index,
          username: pair.username,
          password: pair.password,
          status: response.status,
          bytes: response.bytes,
          digest: response.digest,
          durationMs: response.durationMs,
          hit: true,
          matched: verdict.matched,
        })
      }
      if (stopOnHit) stop('hit')
      return
    }
    state.misses += 1
    state.streak += 1
    if (limit > 0 && state.results.length < limit) {
      state.results.push({
        index: pair.index,
        username: pair.username,
        password: reveal ? pair.password : maskSecret(pair.password),
        status: response.status,
        bytes: response.bytes,
        digest: response.digest,
        durationMs: response.durationMs,
        hit: false,
        matched: verdict.matched,
        // The refutation is reported beside the match, because "status 200
        // matched" and "the login form was still there" are both true and only
        // the second one explains the miss.
        refuted: verdict.refuted,
      })
    }
    if (maxMisses > 0 && state.streak >= maxMisses) stop('miss-streak')
  }
  const worker = async () => {
    for (;;) {
      if (shouldStop()) return
      const index = state.next
      if (index >= pairs.length) return
      state.next += 1
      const pair = pairs[index]
      await waitTurn()
      if (shouldStop()) return
      let lastError = null
      for (let attempt = 0; attempt <= retries; attempt += 1) {
        try {
          const { response, verdict } = await attemptOnce(pair)
          record(pair, response, verdict, null)
          lastError = null
          break
        } catch (error) {
          lastError = error
          // An aborted run stops instead of retrying: the caller asked for
          // nothing more, not for the same request again.
          if (String(error?.message ?? '') === 'aborted' || options.signal?.aborted === true) return
          if (attempt === retries) break
          await sleep(Math.min(2000, 100 * 2 ** attempt), options.signal)
        }
      }
      if (lastError !== null) record(pair, null, { hit: false, matched: [] }, lastError)
    }
  }
  const workers = []
  for (let index = 0; index < concurrency; index += 1) workers.push(worker())
  await Promise.all(workers)
  const elapsedMs = Date.now() - startedAt
  const attempted = state.finished
  if (state.stopped === null && options.signal?.aborted === true) state.stopped = 'aborted'
  return {
    attempts: pairs.length,
    attempted,
    concurrency,
    rate,
    successes: state.hits.length,
    misses: state.misses,
    errors: state.errors,
    elapsedMs,
    perSecond: elapsedMs > 0 ? Math.round((attempted / elapsedMs) * 10000) / 10 : 0,
    stopped: state.stopped,
    locked: state.locked,
    baseline,
    hits: state.hits,
    results: state.results,
    masked: !reveal,
  }
}

/** Expand the headers of a template, keeping a repeated name a list. */
function applyHeaders(headers, values, encoding) {
  if (headers === undefined || headers === null) return {}
  if (typeof headers === 'string') return expandTemplate(headers, values, encoding)
  const out = {}
  for (const [name, value] of Object.entries(headers)) {
    if (Array.isArray(value)) out[name] = value.map((item) => expandTemplate(String(item), values, encoding))
    else out[name] = expandTemplate(String(value), values, encoding)
  }
  return out
}

/** Send the baseline request, and report what could not be measured. */
async function measureBaseline(options, rules) {
  const wanted = options.baseline
  const needsBytes = typeof rules.lengthDelta === 'number'
  if (wanted === undefined || wanted === null) {
    if (needsBytes) {
      fail(
        Code.INVALID_ARGUMENT,
        'successLengthDelta compares against a baseline. Name baseline:{...} — the request a bad credential gets — or drop successLengthDelta.',
      )
    }
    return null
  }
  const values = { username: String(wanted.username ?? ''), password: String(wanted.password ?? ''), user: String(wanted.username ?? ''), pass: String(wanted.password ?? '') }
  const response = await sendRequest({
    url: expandTemplate(String(wanted.url ?? options.url), values, 'none'),
    method: String(wanted.method ?? options.method ?? 'POST'),
    headers: applyHeaders(wanted.headers ?? options.headers, values, 'none'),
    body: wanted.body === undefined || wanted.body === null ? null : expandTemplate(String(wanted.body), values, 'none'),
    timeoutMs: Math.max(100, Math.min(300000, Number(options.timeoutMs) || 10000)),
    redirect: options.redirect ?? 'manual',
    insecure: options.insecure === true,
    maxBodyBytes: options.maxBodyBytes,
  })
  // The baseline is judged with the real rules, because a rule the baseline
  // already satisfies cannot tell a good credential from a bad one — the length
  // rule is skipped here because there is no second baseline to compare to.
  const verdict = judgeResponse(response, rules, null)
  return {
    url: response.url,
    method: response.method,
    status: response.status,
    bytes: response.bytes,
    digest: response.digest,
    title: /<title[^>]*>([\s\S]*?)<\/title>/i.exec(response.text)?.[1]?.trim() ?? '',
    // A baseline that already matches a rule means the rule cannot tell a good
    // credential from a bad one, and reporting that here is the difference
    // between a run that answers and a run that calls everything a hit.
    alreadyHit: verdict.matched.length > 0,
    alreadyMatched: verdict.matched,
  }
}
