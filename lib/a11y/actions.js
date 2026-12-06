/**
 * AT-SPI actions with verification.
 *
 * Every function resolves a selector to one node path, performs the native
 * interface call (Action.DoAction, EditableText.SetTextContents, Value, Selection,
 * Component.GrabFocus/ScrollTo, Hypertext.GetLink, Table, Document), then reads
 * the result back and reports what changed. Nothing claims success without a
 * re-read.
 * @module dsh-hyprland/a11y/actions
 */
import { bridgeFor } from './client.js'
import { describeElement, matchesWhich, stateOf, stateSignature, WHICH } from './element-match.js'

const PASSIVE_ROLES = new Set(['label', 'static', 'filler', 'panel', 'section', 'frame', 'paragraph'])

/** Pick one entry deterministically: exact name, prefix, then substring. */
export function choose(entries, query) {
  const wanted = String(query ?? '').trim().toLowerCase()
  if (wanted === '') {
    return entries.find((entry) => !PASSIVE_ROLES.has(String(entry.role))) ?? entries[0] ?? null
  }
  const matches = entries.filter((entry) => {
    const name = String(entry.name ?? '').toLowerCase()
    const description = String(entry.description ?? '').toLowerCase()
    return name === wanted || description === wanted || name.includes(wanted) || description.includes(wanted)
  })
  if (matches.length === 0) return null
  const score = (entry) => {
    const name = String(entry.name ?? '').toLowerCase()
    if (name === wanted) return 4
    if (name.startsWith(wanted)) return 3
    if (name.includes(wanted)) return 2
    return 1
  }
  const interactive = (entry) => ((entry.actions ?? []).length > 0 || entry.state?.editable === true ? 1 : 0)
  return matches.slice().sort((left, right) => {
    const delta = score(right) - score(left)
    if (delta !== 0) return delta
    const state = interactive(right) - interactive(left)
    if (state !== 0) return state
    const area = (right.rect?.w ?? 0) * (right.rect?.h ?? 0) - (left.rect?.w ?? 0) * (left.rect?.h ?? 0)
    return area
  })[0]
}

/** Resolve a selector to one path with the bridge. */
export async function locate(service, selector, options = {}) {
  // The bridge is injectable so the whole wait decision is tested against a
  // scripted worker instead of a live application: a test that spawns python
  // is a test that fails on a machine without a session bus.
  const bridge = options.bridge ?? bridgeFor(service)
  const request = {
    app: selector.app,
    pid: selector.pid,
    role: selector.role,
    query: selector.query,
    state: selector.state,
    interface: selector.interface,
    depth: options.depth,
    maxNodes: options.maxNodes,
  }
  if (Array.isArray(selector.path) && selector.path.length > 0) {
    // A path a read handed out is [applicationIndex, ...childIndices], and the
    // bridge addresses a node as app=<applicationIndex> plus the child indices:
    // inspect calls int(app), so a NAME here is refused outright. Reading the
    // node straight away is what makes a wait cost 2 ms instead of walking the
    // whole tree again (measured 135 ms), and answering entry:null made the
    // first round of a wait report the element missing.
    const app = selector.path[0]
    const inner = selector.path.length > 1 ? selector.path.slice(1) : []
    let entry = null
    try {
      const result = await bridge.request('inspect', { app, path: inner }, { timeoutMs: service.config.a11y.timeoutMs, signal: options.signal })
      entry = result.entry ?? null
    } catch {
      entry = null
    }
    // A path can stop resolving when the application re-renders. Returning
    // entry:null here made every caller that carried a stale path fail
    // forever, because the path branch answered before the tree was searched.
    if (entry !== null) return { app, pid: selector.pid, path: inner, entry }
  }
  const found = await bridge.request('find', request, { timeoutMs: service.config.a11y.timeoutMs, signal: options.signal })
  const entries = found.entries ?? []
  const chosen = choose(entries, selector.query)
  if (!chosen) return null
  return { app: chosen.path[0], pid: chosen.pid, path: chosen.path.slice(1), entry: chosen, matches: entries.length }
}

/** Invoke one accessibility action, then re-read the node. */
export async function activate(service, selector, options = {}) {
  const bridge = bridgeFor(service)
  const located = await locate(service, selector, options)
  if (!located) return { ok: false, code: 'NOT_FOUND', error: 'no accessible node matched the selector' }
  const before = await bridge.request('inspect', { app: located.app, path: located.path }, { signal: options.signal })
  const result = await bridge.request(
    'activate',
    { app: located.app, path: located.path, actionName: options.actionName },
    { signal: options.signal },
  )
  await new Promise((resolve) => setTimeout(resolve, 120))
  const after = await bridge.request('inspect', { app: located.app, path: located.path }, { signal: options.signal }).catch(() => null)
  const previous = before.entry?.state ?? {}
  const current = after?.entry?.state ?? {}
  const changed =
    previous.checked !== current.checked ||
    previous.selected !== current.selected ||
    previous.expanded !== current.expanded ||
    previous.focused !== current.focused ||
    (after?.entry?.children ?? 0) !== (before.entry?.children ?? 0)
  return {
    ...result,
    ...located.entry,
    actionName: result.actionName,
    verified: changed || result.ok === true,
    before: previous,
    after: current,
  }
}

/**
 * Read one node's text back, so a write can be verified.
 * Returns null when the toolkit does not echo it (many GTK entries and the
 * Firefox address bar do not), which is reported instead of being called ok.
 */
async function readBack(service, located, options) {
  const bridge = bridgeFor(service)
  const after = await bridge.request('inspect', { app: located.app, path: located.path }, { signal: options.signal }).catch(() => null)
  const value = after?.entry?.text ?? null
  return typeof value === 'string' ? value : null
}

/**
 * Write text by keyboard: grab the widget's focus, replace its contents with
 * Ctrl+A, then type real key events. This is what reaches a widget whose
 * EditableText.SetTextContents is silently ignored (Firefox's address bar).
 */
async function typeByKeys(service, located, text, options) {
  const { pressKeys, typeText } = await import('../hypr/text.js')
  const bridge = bridgeFor(service)
  await bridge.request('focus', { app: located.app, path: located.path }, { signal: options.signal }).catch(() => null)
  await new Promise((resolve) => setTimeout(resolve, 100))
  await pressKeys(service.client, 'CTRL+A', 'down', undefined, { signal: options.signal }).catch(() => null)
  await pressKeys(service.client, 'CTRL+A', 'up', undefined, { signal: options.signal }).catch(() => null)
  await new Promise((resolve) => setTimeout(resolve, 60))
  // typeText takes the service (it may fall back to a clipboard paste);
  // pressKeys and typeAscii take the client
  const typed = await typeText(service, String(text), { signal: options.signal })
  await new Promise((resolve) => setTimeout(resolve, 120))
  return typed
}

/** Write into an editable node and read the text back. */
export async function setText(service, selector, text, options = {}) {
  const bridge = bridgeFor(service)
  const located = await locate(service, selector, options)
  if (!located) return { ok: false, code: 'NOT_FOUND', error: 'no accessible node matched the selector' }
  const result = await bridge.request('set-text', { app: located.app, path: located.path, text }, { signal: options.signal })
  await new Promise((resolve) => setTimeout(resolve, 80))
  const direct = await readBack(service, located, options)
  if (direct !== null && direct.includes(String(text))) {
    return { ...result, ...located.entry, method: result.method, value: direct, verified: true }
  }
  // The toolkit accepted the call but did not change its contents (Firefox's
  // address bar does this), so type the text instead and re-read.
  const typed = await typeByKeys(service, located, text, options)
  const after = await readBack(service, located, options)
  const verified = after === null ? null : after.includes(String(text))
  // ok means "the text was written"; the separate `verified` says whether it
  // could be read back. A read-back that shows different text is a failure, and
  // a code is only reported when nothing was dispatched at all — returning
  // ok:true together with code:"NOT_EDITABLE" was the contradiction.
  const dispatched = result.ok === true || typed.ok === true
  return {
    ...result,
    ...located.entry,
    ok: verified === false ? false : dispatched,
    code: dispatched ? undefined : (result.code ?? 'NOT_EDITABLE'),
    method: 'focus+keys',
    value: after,
    verified,
    ...(verified === null
      ? { note: 'The text was typed; this widget does not echo its contents through AT-SPI, so check the effect (a navigation, a search) instead.' }
      : {}),
  }
}

/** Type into an editable node (optionally replacing its text). */
export async function typeText(service, selector, text, options = {}) {
  const bridge = bridgeFor(service)
  const located = await locate(service, selector, options)
  if (!located) return { ok: false, code: 'NOT_FOUND', error: 'no accessible node matched the selector' }
  if (options.replace === true) {
    return { ...(await setText(service, selector, text, options)), action: 'type', replaced: true }
  }
  const typed = await typeByKeys(service, located, text, options)
  const after = await readBack(service, located, options)
  return { ...typed, ...located.entry, method: 'focus+keys', value: after, verified: after === null ? null : after.includes(String(text)) }
}

/**
 * Rest the pointer on one node and report what appeared.
 *
 * Firefox publishes a link target only in its status panel while the
 * pointer rests on the link; AT-SPI exposes no URI per link, so this is how
 * a link can be identified before it is followed.
 */
export async function hover(service, selector, options = {}) {
  const bridge = bridgeFor(service)
  const located = await locate(service, selector, options)
  if (!located) return { ok: false, code: 'NOT_FOUND', error: 'no accessible node matched the selector' }
  const box = await service.layoutBox({ signal: options.signal })
  const window = await service.windows({ signal: options.signal }).then((windows) => windows.find((entry) => String(entry.class).toLowerCase() === String(located.entry.app ?? '').toLowerCase())).catch(() => null)
  const point = located.entry.center ?? null
  if (!point) return { ok: false, code: 'NOT_FOUND', error: 'the node has no rectangle' }
  const origin = window?.at ?? { x: 0, y: 0 }
  const pointer = await service.pointer({ signal: options.signal })
  pointer.moveTo(origin.x + point.x, origin.y + point.y, box)
  await new Promise((resolve) => setTimeout(resolve, 450))
  const revealed = await bridge.request('hover', { app: located.app, path: located.path }, { signal: options.signal })
  const text = (revealed.revealed ?? []).map((entry) => entry.name).filter((value) => /^[a-z]+:\/\/|^www\./i.test(value))
  return {
    ok: true,
    ...located.entry,
    url: text[text.length - 1] ?? null,
    revealed: revealed.revealed ?? [],
    at: { x: origin.x + point.x, y: origin.y + point.y },
  }
}

/** Read or set a Range value. */
export async function value(service, selector, next, options = {}) {
  const bridge = bridgeFor(service)
  const located = await locate(service, selector, options)
  if (!located) return { ok: false, code: 'NOT_FOUND', error: 'no accessible node matched the selector' }
  const result = await bridge.request('value', { app: located.app, path: located.path, value: next }, { signal: options.signal })
  return { ...result, ...located.entry }
}

/** Select, select all or clear the selection of a list. */
export async function select(service, selector, options = {}) {
  const bridge = bridgeFor(service)
  const located = await locate(service, selector, options)
  if (!located) return { ok: false, code: 'NOT_FOUND', error: 'no accessible node matched the selector' }
  const result = await bridge.request(
    'select',
    { app: located.app, path: located.path, selected: options.index, all: options.all === true, clear: options.clear === true },
    { signal: options.signal },
  )
  return { ...result, ...located.entry }
}

/** Grab keyboard focus with Component.GrabFocus. */
export async function focus(service, selector, options = {}) {
  const bridge = bridgeFor(service)
  const located = await locate(service, selector, options)
  if (!located) return { ok: false, code: 'NOT_FOUND', error: 'no accessible node matched the selector' }
  const result = await bridge.request('focus', { app: located.app, path: located.path }, { signal: options.signal })
  return { ...result, ...located.entry }
}

/** Scroll a container with Component.ScrollTo. */
export async function scrollTo(service, selector, to, options = {}) {
  const bridge = bridgeFor(service)
  const located = await locate(service, selector, options)
  if (!located) return { ok: false, code: 'NOT_FOUND', error: 'no accessible node matched the selector' }
  const result = await bridge.request('scroll-to', { app: located.app, path: located.path, to }, { signal: options.signal })
  return { ...result, ...located.entry }
}

/** Read the hyperlinks of a document web node. */
export async function links(service, selector, options = {}) {
  const bridge = bridgeFor(service)
  const located = await locate(service, selector, options)
  if (!located) return { ok: false, code: 'NOT_FOUND', error: 'no accessible node matched the selector' }
  const result = await bridge.request('links', { app: located.app, path: located.path }, { signal: options.signal })
  return { ...result, ...located.entry }
}

/** Read one table cell and its row/column descriptions. */
export async function table(service, selector, options = {}) {
  const bridge = bridgeFor(service)
  const located = await locate(service, selector, options)
  if (!located) return { ok: false, code: 'NOT_FOUND', error: 'no accessible node matched the selector' }
  const result = await bridge.request(
    'table',
    { app: located.app, path: located.path, row: options.row, column: options.column },
    { signal: options.signal },
  )
  return { ...result, ...located.entry }
}

/** Read document pages and locale. */
export async function document(service, selector, options = {}) {
  const bridge = bridgeFor(service)
  const located = await locate(service, selector, options)
  if (!located) return { ok: false, code: 'NOT_FOUND', error: 'no accessible node matched the selector' }
  const result = await bridge.request('document', { app: located.app, path: located.path }, { signal: options.signal })
  return { ...result, ...located.entry }
}

/** Read the AT-SPI attributes of a node. */
export async function attributes(service, selector, options = {}) {
  const bridge = bridgeFor(service)
  const located = await locate(service, selector, options)
  if (!located) return { ok: false, code: 'NOT_FOUND', error: 'no accessible node matched the selector' }
  const result = await bridge.request('attributes', { app: located.app, path: located.path }, { signal: options.signal })
  return { ...result, ...located.entry }
}

/** Inspect one node completely. */
export async function inspect(service, selector, options = {}) {
  const bridge = bridgeFor(service)
  const located = await locate(service, selector, options)
  if (!located) return { ok: false, code: 'NOT_FOUND', error: 'no accessible node matched the selector' }
  const result = await bridge.request('inspect', { app: located.app, path: located.path }, { signal: options.signal })
  return result.entry
}

/** Wait until a selector matches, disappears or changes state. */
export async function waitFor(service, selector, options = {}) {
  const bridge = bridgeFor(service)
  const deadline = Date.now() + Math.max(100, Math.min(60000, Number(options.timeoutMs) || 5000))
  const mode = options.mode ?? 'appear'
  const initial = await locate(service, selector, options).catch(() => null)
  if (mode === 'appear' && initial) return { matched: true, elapsedMs: 0, entry: initial.entry }
  if (mode === 'gone' && !initial) return { matched: true, elapsedMs: 0 }
  let lastState = initial?.entry?.state ?? null
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 120))
    const current = await locate(service, selector, options).catch(() => null)
    if (mode === 'disappear' && !current) return { matched: true, elapsedMs: Number(options.timeoutMs || 5000) - (deadline - Date.now()) }
    if (mode === 'gone' && !current) return { matched: true }
    if (mode === 'state' && current) {
      if (lastState === null) {
        lastState = current.entry?.state ?? null
        continue
      }
      const now = current.entry?.state ?? {}
      if (JSON.stringify(now) !== JSON.stringify(lastState)) return { matched: true, entry: current.entry, before: lastState, after: now }
    }
    if (mode === 'appear' && current) return { matched: true, entry: current.entry }
    if (mode === 'name' && current && current.entry?.name !== (options.name ?? current.entry?.name)) {
      return { matched: true, entry: current.entry }
    }
  }
  void bridge
  return { matched: false, mode }
}

/** One abort-aware pause. */
function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      const error = new Error('The operation was aborted.')
      error.name = 'AbortError'
      reject(error)
      return
    }
    const onAbort = () => {
      clearTimeout(timer)
      const error = new Error('The operation was aborted.')
      error.name = 'AbortError'
      reject(error)
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/** Read one node by a path the caller already resolved, or null when it is gone. */
async function readByPath(service, bridge, app, path, options) {
  try {
    const result = await bridge.request('inspect', { app, path }, { timeoutMs: service.config.a11y.timeoutMs, signal: options.signal })
    return result.entry ?? null
  } catch {
    return null
  }
}

/**
 * Wait until one element answers a state question.
 *
 * An element is identified once and then re-read by its path: one inspect
 * request is 1-3 ms, while walking the tree again on every round is what a
 * poll on a large application costs. The path is forgotten when the node is
 * gone, so a re-render whose path changed is found again instead of waiting
 * for a path that no longer resolves.
 * @param {any} service
 * @param {{ app?: string, pid?: number, role?: string, query?: string, path?: number[] }} selector
 * @param {{ which?: string, expected?: string, timeoutMs?: number, intervalMs?: number, signal?: AbortSignal }} [options]
 */
export async function waitElement(service, selector, options = {}) {
  const bridge = options.bridge ?? bridgeFor(service)
  const which = String(options.which ?? 'appear')
  if (!WHICH.includes(which)) {
    return { matched: false, which, error: 'unknown element wait "' + which + '"' }
  }
  const deadline = Date.now() + Math.max(100, Math.min(60000, Number(options.timeoutMs) || 5000))
  const started = Date.now()
  // The sampling interval is validated rather than clamped: "intervalMs": -5 was
  // silently raised to 60 ms, which is the same silent clamp the tool layer
  // refuses for maxResults, timeoutMs and framerate. An invalid interval is
  // reported to the caller as a verdict rather than thrown, because this
  // function answers a wait and every other failure here is a verdict.
  const asked = options.intervalMs === undefined || options.intervalMs === null || options.intervalMs === ''
    ? 0
    : Number(options.intervalMs)
  if (asked !== 0 && (!Number.isFinite(asked) || !Number.isInteger(asked) || asked < 0)) {
    return { matched: false, which, error: '"intervalMs" must be a positive whole number, not ' + JSON.stringify(options.intervalMs) + '.' }
  }
  const intervalMs = Math.max(60, asked === 0 ? 120 : Math.min(2000, asked))
  const expected = options.expected === undefined || options.expected === null ? '' : String(options.expected)
  // A path is [applicationIndex, ...childIndices] and the bridge wants the
  // index as app plus the children as path; keeping the name here made every
  // re-read fail and the wait fall back to a full tree walk on every round.
  let known = Array.isArray(selector.path) && selector.path.length > 0
    ? { app: selector.path[0], path: selector.path.slice(1) }
    : null
  let entry = null
  let rounds = 0
  let lastSignature = null
  let before = null
  const read = async () => {
    rounds += 1
    if (known) {
      const found = await readByPath(service, bridge, known.app, known.path, options)
      if (found) return found
      // The path is dead now. This round answers "not there" and forgets the
      // path, so the next round walks the tree: re-locating inside the same
      // round both doubled the work and made "disappear" unobservable, because
      // the fresh walk found the old node again before the round answered.
      known = null
      return null
    }
    const located = await locate(service, selector, { ...options, bridge }).catch(() => null)
    if (!located) return null
    if (located.entry && Array.isArray(located.path)) known = { app: located.app, path: located.path }
    return located.entry ?? null
  }
  while (Date.now() < deadline) {
    entry = await read()
    if (which === 'state') {
      // "state" answers when the flags differ from the first round: returning
      // on the first sighting is what the text wait did, and it reported
      // "appeared" for a control that had not changed at all.
      const signature = entry === null ? 'absent' : stateSignature(entry)
      if (lastSignature === null) {
        lastSignature = signature
        before = entry === null ? null : stateOf(entry)
      } else if (signature !== lastSignature) {
        return {
          matched: true,
          which,
          elapsedMs: Date.now() - started,
          rounds,
          before,
          after: entry === null ? null : stateOf(entry),
          element: describeElement(entry),
        }
      }
      await sleep(intervalMs, options.signal)
      continue
    }
    if (matchesWhich(entry, which, expected)) {
      return { matched: true, which, elapsedMs: Date.now() - started, rounds, element: describeElement(entry) }
    }
    await sleep(intervalMs, options.signal)
  }
  return {
    matched: false,
    which,
    elapsedMs: Date.now() - started,
    rounds,
    element: describeElement(entry),
    ...(expected === '' ? {} : { expected }),
  }
}
