/**
 * The network requests of a page, as DevTools knows them.
 *
 * A request arrives as one `network-event` and is then updated several times
 * (status, then security, then timings, then cache), so this module merges the
 * updates by resource id instead of treating each one as another request —
 * measured on one page load: one request, four updates.
 *
 * A value that was never reported stays `null` and is listed in
 * `unavailable`, because 0 is a real content size and a caller that reads 0
 * would take a truncated body for an empty one.
 * @module dsh-hyprland/browser/rdp-network
 */
import { Code, fail } from '../core/errors.js'

/** How many requests a recording keeps when the caller gives no limit. */
export const DEFAULT_KEEP = 500

/** Which fields a dump includes when the caller names none. */
export const DEFAULT_INCLUDE = ['headers', 'body', 'cookies', 'timings', 'stack']

/** One recorded request. */
export class RequestRecorder {
  #client
  #target
  #requests = new Map()
  #order = []
  #keep
  #include
  #bodyLimit
  #decoded = true
  #unsubscribe = null
  #incomplete = 0

  constructor(options = {}) {
    this.#client = options.client
    this.#target = options.target
    this.#keep = Math.max(1, Math.min(10000, Number(options.keep) || DEFAULT_KEEP))
    this.#include = Array.isArray(options.include) && options.include.length > 0 ? options.include : DEFAULT_INCLUDE
    this.#bodyLimit = Math.max(1024, Number(options.bodyLimitBytes) || 8 * 1024 * 1024)
  }

  get count() {
    return this.#order.length
  }

  /** Whether a dump asks for this field. */
  #wants(name) {
    return this.#include.includes(name)
  }

  /** Begin following the requests of the target. */
  async start(options = {}) {
    if (this.#unsubscribe !== null) return { started: true, watching: this.#target.resources }
    const watched = await this.#target.watch(['network-event', 'network-event-stacktrace', 'network-event-decoded-body-size'], options)
    this.#unsubscribe = this.#target.onResource((event) => this.#receive(event))
    return { started: true, watching: watched.watching, skipped: watched.skipped }
  }

  /** Stop following; what is recorded stays recorded, so a har export still works. */
  stop() {
    if (this.#unsubscribe !== null) {
      this.#unsubscribe()
      this.#unsubscribe = null
    }
    return { stopped: true, count: this.#order.length }
  }

  /** Throw away everything recorded. */
  clear() {
    const cleared = this.#order.length
    this.#requests.clear()
    this.#order = []
    this.#incomplete = 0
    return { cleared }
  }

  /**
   * Hand one resource event into the record.
   *
   * An update for a request this recorder never saw is still recorded: it means
   * the recording started after the request, and dropping it made a page load
   * answer "no requests" on a recording that began mid-flight.
   */
  #receive(event) {
    const resource = event.resource
    if (resource === null || typeof resource !== 'object') return
    // A WebSocket frame and a server-sent event belong to a request by id, and
    // they are what explains a page whose request never finishes.
    if (event.name === 'websocket' || event.name === 'server-sent-event') {
      const id = Number(resource.resourceId ?? resource.channelId ?? 0)
      const known = this.#requests.get(id)
      if (known !== undefined) {
        if (event.name === 'websocket') (known.frames ??= []).push({
          type: resource.isOutgoing === true ? 'sent' : 'received',
          time: resource.timeStamp ?? null,
          opcode: resource.opcode ?? null,
          payload: resource.payload ?? resource.message ?? null,
          payloadLength: resource.payloadLength ?? null,
        })
        else (known.events ??= []).push({
          eventName: resource.eventName ?? null,
          time: resource.timeStamp ?? null,
          data: resource.data ?? null,
        })
      }
      return
    }
    if (event.name !== undefined && event.name !== 'network-event') {
      // The stacktrace and body-size resources belong to a request by id.
      const id = resource.resourceId ?? resource.resourceID
      const known = id === undefined ? null : this.#requests.get(Number(id))
      if (known && event.name === 'network-event-stacktrace' && Array.isArray(resource.stack)) known.stack = resource.stack
      else if (known && event.name === 'network-event-decoded-body-size' && resource.size !== undefined) known.decodedBodyBytes = Number(resource.size)
      return
    }
    const id = resource.resourceId ?? resource.resourceID
    if (id === undefined || id === null) return
    const key = Number(id)
    if (event.phase === 'available') {
      if (!this.#requests.has(key)) {
        this.#requests.set(key, {
          id: key,
          actor: String(resource.actor ?? ''),
          url: String(resource.url ?? ''),
          method: String(resource.method ?? ''),
          startedDateTime: String(resource.startedDateTime ?? ''),
          timeStamp: Number(resource.timeStamp ?? 0),
          cause: resource.cause ?? null,
          isXHR: resource.isXHR === true,
          isNavigationRequest: resource.isNavigationRequest === true,
          isThirdParty: resource.isThirdPartyTrackingResource === true,
          isRedirected: resource.isRedirected === true,
          referrerPolicy: resource.referrerPolicy ?? null,
          securityFlags: Number(resource.securityFlags ?? 0),
          innerWindowId: resource.innerWindowId ?? null,
          browsingContextID: resource.browsingContextID ?? null,
          updates: {},
          missing: [],
          incomplete: false,
          stack: Array.isArray(resource.stack) ? resource.stack : null,
          decodedBodyBytes: null,
          requestBody: null,
          responseBody: null,
        })
        this.#order.push(key)
        if (this.#order.length > this.#keep) {
          const dropped = this.#order.shift()
          this.#requests.delete(dropped)
        }
      }
      const known = this.#requests.get(key)
      if (known && resource.stack !== undefined) known.stack = resource.stack
      return
    }
    // An update for an unknown request creates the record from what it carries.
    if (!this.#requests.has(key)) {
      this.#requests.set(key, {
        id: key, actor: '', url: String(resource.url ?? ''), method: String(resource.method ?? ''),
        startedDateTime: '', timeStamp: 0, cause: null, isXHR: false, isNavigationRequest: false,
        isThirdParty: false, isRedirected: false, referrerPolicy: null, securityFlags: 0,
        innerWindowId: resource.innerWindowId ?? null, browsingContextID: resource.browsingContextID ?? null,
        updates: {}, missing: ['network-event'], incomplete: true, stack: null,
        decodedBodyBytes: null, requestBody: null, responseBody: null,
      })
      this.#order.push(key)
      this.#incomplete += 1
    }
    const known = this.#requests.get(key)
    const updates = resource.resourceUpdates
    if (updates !== undefined && updates !== null && typeof updates === 'object') {
      for (const [name, value] of Object.entries(updates)) known.updates[name] = value
    }
  }

  /**
   * Every recorded request, in the order the page made them.
   *
   * The full details (headers, bodies, cookies, stack) are fetched from the
   * backend here rather than during recording, because DevTools only answers
   * them on request and fetching every one on arrival costs a round trip per
   * update.
   * @param {{ filter?: Record<string, any>, limit?: number, include?: string[], timeoutMs?: number, signal?: AbortSignal }} [options]
   */
  async requests(options = {}) {
    // An empty list is a caller asking for the plain fields only, not a caller
    // saying nothing: reading [] as "not specified" fell back to every field and
    // every plain dump then waited on bodies it did not want.
    const include = Array.isArray(options.include) ? options.include : this.#include
    const previous = this.#include
    this.#include = include
    // A caller that wants the bytes as the backend sent them turns decoding
    // off; the default decodes, because a page body is text.
    const previousDecoded = this.#decoded
    this.#decoded = options.decoded !== false
    const filter = options.filter ?? {}
    const limit = Math.max(1, Math.min(this.#keep, Number(options.limit) || this.#keep))
    const matched = []
    for (const key of this.#order) {
      const request = this.#requests.get(key)
      if (request === undefined) continue
      if (!matchesFilter(request, filter)) continue
      matched.push(request)
    }
    const wanted = matched.slice(-limit)
    const rows = []
    for (const request of wanted) rows.push(await this.#detail(request, options))
    this.#include = previous
    this.#decoded = previousDecoded
    return { count: rows.length, total: this.#order.length, requests: rows }
  }

  /**
   * The full detail of one recorded request.
   * @param {string | number} id the resource id
   */
  async request(id, options = {}) {
    const key = Number(id)
    const known = this.#requests.get(key)
    if (known === undefined) {
      const knownIds = this.#order.slice(-10).join(', ')
      fail(Code.INVALID_ARGUMENT, 'No request with id ' + id + '. The recording holds ' + this.#order.length + ' request(s)' + (this.#order.length === 0 ? '; start recording with action:"network" mode:"start".' : ', the newest being ' + knownIds + '.'))
    }
    return this.#detail(known, options)
  }

  /** Build one row, fetching what the include list asks for. */
  async #detail(request, options = {}) {
    const row = {
      id: request.id,
      url: request.url,
      method: request.method,
      startedDateTime: request.startedDateTime,
      timeStamp: request.timeStamp,
      cause: request.cause,
      isXHR: request.isXHR,
      isNavigationRequest: request.isNavigationRequest,
      isThirdParty: request.isThirdParty,
      isRedirected: request.isRedirected,
      referrerPolicy: request.referrerPolicy,
      securityFlags: request.securityFlags,
      // The updates are flattened: status, mimeType, sizes and times live on the
      // request instead of in a nested "updates" object a caller has to know to
      // read.
      status: numberOr(request.updates.status),
      statusText: stringOr(request.updates.statusText),
      httpVersion: stringOr(request.updates.httpVersion),
      mimeType: stringOr(request.updates.mimeType),
      remoteAddress: stringOr(request.updates.remoteAddress),
      remotePort: numberOr(request.updates.remotePort),
      contentSize: numberOr(request.updates.contentSize),
      transferredSize: numberOr(request.updates.transferredSize),
      waitingTime: numberOr(request.updates.waitingTime),
      totalTime: numberOr(request.updates.totalTime),
      fromCache: booleanOr(request.updates.fromCache),
      fromServiceWorker: booleanOr(request.updates.fromServiceWorker),
      securityState: stringOr(request.updates.securityState),
      blockedReason: numberOr(request.updates.blockedReason),
      truncated: booleanOr(request.updates.truncated) ?? false,
      incomplete: request.incomplete === true,
      unavailable: [],
      requestHeaders: null,
      responseHeaders: null,
      requestCookies: null,
      responseCookies: null,
      requestBody: null,
      responseBody: null,
      bodyBytes: null,
      decodedBodyBytes: request.decodedBodyBytes,
      stack: request.stack,
      timings: null,
      // A WebSocket's frames and a server-sent stream's events, when the page
      // kept one open.
      frames: request.frames ?? null,
      events: request.events ?? null,
    }
    // A field the backend never reported is null and named: writing 0 would claim
    // an empty body where the body simply was not reported.
    for (const name of ['status', 'statusText', 'httpVersion', 'mimeType', 'contentSize', 'transferredSize', 'waitingTime', 'totalTime', 'securityState']) {
      if (row[name] === null) row.unavailable.push(name)
    }
    if (request.incomplete) row.unavailable.push('network-event')
    const actor = request.actor
    if (this.#wants('headers') && actor !== '') {
      row.requestHeaders = await this.#headers(actor, 'getRequestHeaders', options)
      row.responseHeaders = await this.#headers(actor, 'getResponseHeaders', options)
      if (row.requestHeaders === null) row.unavailable.push('requestHeaders')
      if (row.responseHeaders === null) row.unavailable.push('responseHeaders')
    }
    if (this.#wants('cookies') && actor !== '') {
      // The reply is {from, cookies:[...]}, so the list is taken rather than the
      // wrapper: assigning the whole reply made every cookie entry answer
      // {cookies:[...]} where a HAR wants [{name, value}].
      const requestCookies = await this.#fetch(actor, 'getRequestCookies', (packet) => packet.cookies !== undefined || packet.error !== undefined, options)
      const responseCookies = await this.#fetch(actor, 'getResponseCookies', (packet) => packet.cookies !== undefined || packet.error !== undefined, options)
      row.requestCookies = Array.isArray(requestCookies?.cookies) ? requestCookies.cookies : null
      row.responseCookies = Array.isArray(responseCookies?.cookies) ? responseCookies.cookies : null
      if (row.requestCookies === null) row.unavailable.push('requestCookies')
      if (row.responseCookies === null) row.unavailable.push('responseCookies')
    }
    if (this.#wants('timings') && actor !== '') {
      const timings = await this.#fetch(actor, 'getEventTimings', (packet) => packet.timings !== undefined || packet.error !== undefined, options)
      row.timings = timings?.timings ?? null
      if (row.timings === null) row.unavailable.push('timings')
    }
    if (this.#wants('body') && actor !== '') {
      const requestBody = await this.#body(actor, 'getRequestPostData', 'postData', options)
      const responseBody = await this.#body(actor, 'getResponseContent', 'content', options)
      row.requestBody = requestBody?.text ?? null
      row.responseBody = responseBody?.text ?? null
      row.bodyBytes = responseBody?.bytes ?? null
      if (row.requestBody === null) row.unavailable.push('requestBody')
      if (row.responseBody === null) row.unavailable.push('responseBody')
      // A body that was cut is marked as cut: a caller that caches it as the
      // whole response would store a truncated page as the page.
      if (responseBody?.truncated === true) row.truncated = true
    }
    return row
  }

  async #headers(actor, type, options) {
    const reply = await this.#fetch(actor, type, (packet) => packet.headers !== undefined || packet.error !== undefined, options)
    if (reply === null || !Array.isArray(reply.headers)) return null
    return reply.headers.map((header) => ({
      name: String(header.name ?? ''),
      value: String(header.value ?? ''),
    }))
  }

  async #fetch(actor, type, accept, options) {
    try {
      const reply = await this.#client.request({ to: actor, type }, accept, options)
      if (reply.error !== undefined) return null
      return reply
    } catch {
      return null
    }
  }

  /**
   * One body, decoded, with the exact byte count that was read.
   *
   * A body larger than the limit is cut and says so: returning it as the whole
   * body made a caller store a truncated page as the page.
   */
  async #body(actor, type, field, options) {
    const reply = await this.#fetch(actor, type, (packet) => packet[field] !== undefined || packet.content !== undefined || packet.error !== undefined, options)
    if (reply === null) return null
    let raw = reply[field] ?? reply.content ?? null
    if (raw === null) return null
    // getRequestPostData answers {size, text} while getResponseContent answers
    // {content, encoding}: reading the wrapper as the body made a POST answer
    // '{"size":34,"text":"..."}' instead of the body itself (measured), so the
    // text is taken out of the wrapper when it carries one.
    if (typeof raw === 'object' && raw !== null && typeof raw.text === 'string') {
      raw = raw.text
      if (reply.encoding === undefined && raw !== null) reply.encoding = 'text'
    }
    if (typeof raw === 'object' && raw !== null && typeof raw.content === 'string') raw = raw.content
    // A caller that asked for the bytes as sent gets the text and the encoding
    // it arrived in, instead of a decode it did not ask for.
    const { text, encoding, bytes } =
      this.#decoded === true
        ? decodeBody(raw, reply.encoding)
        : { text: String(raw), encoding: reply.encoding ?? 'raw', bytes: Buffer.byteLength(String(raw), 'utf8') }
    const limit = this.#bodyLimit
    if (bytes > limit) {
      const cut = Buffer.from(text, 'utf8').subarray(0, limit).toString('utf8')
      return { text: cut, bytes: limit, size: bytes, truncated: true, encoding }
    }
    return { text, bytes, size: bytes, truncated: reply.content?.truncated === true, encoding }
  }

  /**
   * The recording as HAR 1.2.
   *
   * DevTools' own export is this shape, so a capture taken here opens in the
   * DevTools Network panel and in any HAR reader — which is what makes the
   * recording usable as a capture rather than as a private dump.
   * @param {{ include?: string[], filter?: Record<string, any> }} [options]
   */
  async har(options = {}) {
    const exported = await this.requests({ include: options.include ?? DEFAULT_INCLUDE, filter: options.filter ?? {}, limit: this.#keep })
    const entries = []
    for (const request of exported.requests) {
      const started = Date.parse(request.startedDateTime)
      entries.push({
        startedDateTime: Number.isFinite(started) ? new Date(started).toISOString() : new Date(request.timeStamp || Date.now()).toISOString(),
        time: Number(request.totalTime ?? 0),
        request: {
          method: request.method,
          url: request.url,
          httpVersion: request.httpVersion ?? '',
          headers: request.requestHeaders ?? [],
          queryString: queryString(request.url),
          cookies: request.requestCookies ?? [],
          headersSize: -1,
          bodySize: request.requestBody === null ? -1 : Buffer.byteLength(request.requestBody, 'utf8'),
          ...(request.requestBody === null ? {} : { postData: { mimeType: request.mimeType ?? '', text: request.requestBody } }),
        },
        response: {
          status: request.status ?? 0,
          statusText: request.statusText ?? '',
          httpVersion: request.httpVersion ?? '',
          headers: request.responseHeaders ?? [],
          cookies: request.responseCookies ?? [],
          content: {
            size: request.contentSize ?? (request.responseBody === null ? 0 : Buffer.byteLength(request.responseBody, 'utf8')),
            mimeType: request.mimeType ?? '',
            ...(request.responseBody === null ? {} : { text: request.responseBody }),
          },
          redirectURL: '',
          headersSize: -1,
          bodySize: request.transferredSize ?? -1,
        },
        cache: request.fromCache === true ? { beforeRequest: null, afterRequest: null } : {},
        timings: harTimings(request),
        serverIPAddress: request.remoteAddress ?? '',
        connection: request.remotePort === null ? '' : String(request.remotePort),
        _resourceType: request.mimeType ?? '',
        _fromCache: request.fromCache ?? null,
        _fromServiceWorker: request.fromServiceWorker ?? null,
      })
    }
    return {
      log: {
        version: '1.2',
        creator: { name: 'dsh-hyprland', version: 'devtools' },
        pages: [],
        entries,
      },
    }
  }

  /** How many requests were recorded without their first event. */
  get incompleteCount() {
    return this.#incomplete
  }
}

/** One value the backend reported, or null when it did not. */
function numberOr(value) {
  if (value === undefined || value === null || value === '') return null
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

function stringOr(value) {
  if (value === undefined || value === null || value === '') return null
  return String(value)
}

function booleanOr(value) {
  if (value === undefined || value === null) return null
  return value === true
}

/**
 * Decode one body the way DevTools does.
 *
 * The protocol answers `{content, encoding}` where the content is base64 when
 * the encoding says so, so a caller that reads it as text gets binary garbage
 * for an image or a compressed body.
 */
export function decodeBody(raw, encoding) {
  if (typeof raw !== 'string') {
    const text = JSON.stringify(raw)
    return { text, encoding: 'json', bytes: Buffer.byteLength(text, 'utf8') }
  }
  if (String(encoding ?? '').toLowerCase() === 'base64') {
    try {
      const buffer = Buffer.from(raw, 'base64')
      return { text: buffer.toString('utf8'), encoding: 'base64', bytes: buffer.byteLength }
    } catch {
      return { text: raw, encoding: 'base64', bytes: Buffer.byteLength(raw, 'utf8') }
    }
  }
  return { text: raw, encoding: encoding === undefined || encoding === null ? 'text' : String(encoding), bytes: Buffer.byteLength(raw, 'utf8') }
}

/** Whether one recorded request passes a filter. */
export function matchesFilter(request, filter) {
  if (filter === undefined || filter === null) return true
  const url = String(filter.url ?? '')
  if (url !== '' && !request.url.toLowerCase().includes(url.toLowerCase())) return false
  const method = String(filter.method ?? '')
  if (method !== '' && request.method.toUpperCase() !== method.toUpperCase()) return false
  const status = filter.status === undefined || filter.status === null ? '' : String(filter.status)
  if (status !== '') {
    const actual = String(request.updates.status ?? '')
    // "2xx" and "200" are both accepted: a capture is filtered by class far
    // more often than by one exact code.
    if (/^\dxx$/i.test(status)) {
      if (!actual.startsWith(status[0])) return false
    } else if (actual !== status) return false
  }
  const mime = String(filter.mime ?? '')
  if (mime !== '' && !String(request.updates.mimeType ?? '').toLowerCase().includes(mime.toLowerCase())) return false
  if (filter.xhr === true && request.isXHR !== true) return false
  if (filter.thirdParty === true && request.isThirdParty !== true) return false
  if (filter.cached === true && request.updates.fromCache !== true) return false
  return true
}

/** The query string of one URL, as HAR wants it. */
function queryString(url) {
  const query = String(url).indexOf('?')
  if (query < 0) return []
  const pairs = []
  for (const pair of String(url).slice(query + 1).split('&')) {
    if (pair === '') continue
    const equals = pair.indexOf('=')
    const name = equals < 0 ? pair : pair.slice(0, equals)
    const value = equals < 0 ? '' : pair.slice(equals + 1)
    pairs.push({ name: safeDecode(name), value: safeDecode(value) })
  }
  return pairs
}

function safeDecode(text) {
  try {
    return decodeURIComponent(String(text).replace(/\+/g, ' '))
  } catch {
    return String(text)
  }
}

/** HAR timings: a phase that was not reported is -1, which is what HAR means. */
function harTimings(request) {
  const timings = request.timings ?? {}
  const known = {}
  for (const name of ['blocked', 'dns', 'connect', 'send', 'wait', 'receive']) {
    const value = Number(timings[name])
    known[name] = Number.isFinite(value) ? value : -1
  }
  known.ssl = Number.isFinite(Number(timings.ssl)) ? Number(timings.ssl) : -1
  return known
}
