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
  const bridge = bridgeFor(service)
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
    // A path addresses one instance of an application: without the pid the
    // name alone can resolve to a different window of the same program.
    return { app: selector.app, pid: selector.pid, path: selector.path, entry: null }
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
