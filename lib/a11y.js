/**
 * Accessibility: the AT-SPI tree as text plus exact geometry.
 *
 * A resident python bridge (a11y/bridge.py) owns the AT-SPI connection, so the
 * tree is walked once per call and the object cache is reused. Wayland exposes no
 * global surface coordinates, so every frame is joined with its Hyprland window
 * (or layer surface) origin and reported as an absolute logical rectangle.
 * @module dsh-hyprland/a11y
 */
import { Code, fail } from './core/errors.js'
import { bridgeFor } from './a11y/client.js'
import { applications, isEnabled, setEnabled } from './a11y/session.js'

export function matchLayer(name, layers) {
  const wanted = String(name ?? '').toLowerCase()
  if (wanted === '') return null
  for (const [monitor, info] of Object.entries(layers ?? {})) {
    for (const [level, items] of Object.entries(info?.levels ?? {})) {
      for (const item of items ?? []) {
        const namespace = String(item.namespace ?? '').toLowerCase()
        if (namespace === wanted) return { ...item, monitor, level }
      }
    }
  }
  return null
}

/** Match one AT-SPI application to a Hyprland window. */
/** Whether a window intersects at least one enabled monitor. */
export function isOnScreen(window, monitors) {
  if (!Array.isArray(monitors) || monitors.length === 0) return true
  const at = window.at ?? {}
  const size = window.size ?? {}
  const x = Number(at.x ?? 0)
  const y = Number(at.y ?? 0)
  const w = Number(size.w ?? size.x ?? 0)
  const h = Number(size.h ?? size.y ?? 0)
  if (w <= 0 || h <= 0) return false
  return monitors.some((monitor) => {
    const box = monitor.box ?? {}
    return x < box.x + box.w && y < box.y + box.h && x + w > box.x && y + h > box.y
  })
}

export function matchWindow(app, windows) {
  if (Array.isArray(windows) && windows.length > 0) {
    if (typeof app.pid === 'number' && app.pid > 0) {
      const byPid = windows.find((window) => window.pid === app.pid)
      if (byPid) return byPid
    }
    const name = String(app.name ?? '').toLowerCase()
    if (name !== '') {
      const byClass = windows.find(
        (window) => String(window.class ?? '').toLowerCase() === name || String(window.initialClass ?? '').toLowerCase() === name,
      )
      if (byClass) return byClass
      const byTitle = windows.find((window) => String(window.title ?? '').toLowerCase().includes(name))
      if (byTitle) return byTitle
    }
  }
  return null
}

/** Attach absolute logical rectangles to a frame and its elements. */
export function absolutize(app, frame, window) {
  const origin = window ? { x: Number(window.at?.x ?? 0), y: Number(window.at?.y ?? 0) } : { x: 0, y: 0 }
  const frameRect = frame.rect ?? { x: 0, y: 0, w: 0, h: 0 }
  const baseX = origin.x + (Number.isFinite(frameRect.x) && frameRect.x > -1000 ? frameRect.x : 0)
  const baseY = origin.y + (Number.isFinite(frameRect.y) && frameRect.y > -1000 ? frameRect.y : 0)
  const elements = []
  for (const element of frame.elements ?? []) {
    const rect = element.rect
    if (!rect || rect.offscreen === true) continue
    const local = { x: Number(rect.x) || 0, y: Number(rect.y) || 0, w: Number(rect.w) || 0, h: Number(rect.h) || 0 }
    elements.push({
      role: element.role,
      name: element.name,
      local,
      logical: { x: baseX + local.x, y: baseY + local.y, w: local.w, h: local.h },
      center: { x: Math.round(baseX + local.x + local.w / 2), y: Math.round(baseY + local.y + local.h / 2) },
      actions: element.actions ?? [],
      state: element.state ?? {},
      ...(element.description === undefined ? {} : { description: element.description }),
      ...(element.text === undefined ? {} : { text: element.text }),
      depth: element.depth,
    })
  }
  return {
    app: app.name,
    pid: app.pid,
    frame: frame.title,
    window: window
      ? { class: window.class, title: window.title, address: window.address, at: window.at, size: window.size, monitor: window.monitor }
      : null,
    logicalOrigin: { x: baseX, y: baseY },
    elements,
  }
}

/**
 * Read the accessibility tree, joined with Hyprland window geometry.
 * @param {any} service
 * @param {{ action?: string, app?: string, query?: string, role?: string, depth?: number, maxNodes?: number, signal?: AbortSignal }} options
 */
/**
 * Every link with the URL printed beside it.
 *
 * AT-SPI exposes no URI per link, but a search result prints the target
 * under the title, so each link is paired with the nearest URL-like text
 * node above it in the same document. That is how the official site is told
 * apart from a result that merely shares its name.
 */
export async function linkTargets(service, selector = {}, options = {}) {
  const bridge = bridgeFor(service)
  const timeoutMs = service.config.a11y.timeoutMs
  const request = { app: selector.app ?? "firefox" }
  const links = await bridge.request('find', { ...request, role: "link", depth: options.depth ?? 12, maxNodes: options.maxNodes ?? 600 }, { timeoutMs, signal: options.signal })
  const texts = await bridge.request('find', { ...request, query: "/^[a-z][a-z0-9+.-]*:\\/\\//i", depth: options.depth ?? 12, maxNodes: options.maxNodes ?? 600 }, { timeoutMs, signal: options.signal })
  const urls = (texts.entries ?? []).filter((entry) => /^[a-z][a-z0-9+.-]*:\/\//i.test(String(entry.name ?? "")))
  const paired = (links.entries ?? []).map((link) => {
    const centre = link.rect ? link.rect.y + link.rect.h / 2 : null
    let best = null
    let bestGap = Infinity
    for (const url of urls) {
      if (url.document !== link.document) continue
      const gap = Math.abs((url.rect?.y ?? 0) - (centre ?? 0))
      if (gap < bestGap) {
        bestGap = gap
        best = url
      }
    }
    const url = best && bestGap <= 120 && (best.rect?.y ?? 0) <= (centre ?? 0) ? String(best.name) : null
    return {
      name: link.name,
      role: link.role,
      path: link.path,
      document: link.document,
      rect: link.rect,
      url,
      urlNode: best && url ? { name: best.name, rect: best.rect } : null,
    }
  })
  const wanted = String(selector.query ?? "").toLowerCase()
  const kept = wanted === "" ? paired : paired.filter((link) => (String(link.name) + " " + String(link.url ?? "")).toLowerCase().includes(wanted))
  return { count: kept.length, links: kept }
}

/**
 * Visible text in reading order, joined with the window origin.
 *
 * This is the answer to "what does the screen say": one call, text lines with
 * rectangles, no screenshot and no OCR. It is what makes a toast or a calendar
 * header readable instead of guessed from pixel differences.
 * @param {any} service
 * @param {{ app?: string, active?: boolean, title?: string, roles?: string[], depth?: number, maxNodes?: number, bandPx?: number, limit?: number, signal?: AbortSignal }} [options]
 */
export async function text(service, options = {}) {
  if (service.config.a11y.enabled !== true) {
    fail(Code.A11Y_UNAVAILABLE, 'The accessibility bridge is disabled by the "a11y.enabled" option.')
  }
  const bridge = bridgeFor(service)
  const windows = await service.windows({ signal: options.signal }).catch(() => [])
  const layers = await service.layers({ signal: options.signal }).catch(() => ({}))
  const title = options.active === false ? undefined : options.title
  const reply = await bridge.request(
    'text',
    {
      app: options.app,
      roles: options.roles,
      depth: options.depth,
      maxNodes: options.maxNodes,
      bandPx: options.bandPx,
      limit: options.limit,
      title,
      active: title !== undefined,
      elements: options.elements === true,
      maxElements: options.maxElements,
    },
    { timeoutMs: service.config.a11y.timeoutMs, signal: options.signal },
  )
  const lines = []
  for (const line of reply.lines ?? []) {
    const window = matchWindow({ name: line.app, pid: line.pid }, windows)
    const layer = window ? null : matchLayer(line.app, layers)
    const origin = window
      ? { x: Number(window.at?.x ?? 0), y: Number(window.at?.y ?? 0) }
      : layer
        ? { x: layer.x, y: layer.y }
        : { x: 0, y: 0 }
    const rect = line.rect ?? { x: 0, y: 0, w: 0, h: 0 }
    lines.push({
      text: line.text,
      role: line.role,
      app: line.app,
      pid: line.pid,
      document: line.document ?? null,
      source: 'a11y',
      rect,
      logical: { x: origin.x + rect.x, y: origin.y + rect.y, w: rect.w, h: rect.h },
      pieces: line.pieces,
    })
  }
  const elements = []
  for (const entry of reply.elements ?? []) {
    const window = matchWindow({ name: entry.app, pid: entry.pid }, windows)
    const layer = window ? null : matchLayer(entry.app, layers)
    const origin = window
      ? { x: Number(window.at?.x ?? 0), y: Number(window.at?.y ?? 0) }
      : layer
        ? { x: layer.x, y: layer.y }
        : { x: 0, y: 0 }
    const rect = entry.rect ?? { x: 0, y: 0, w: 0, h: 0 }
    elements.push({
      ...entry,
      source: 'a11y',
      rect,
      local: rect,
      logical: { x: origin.x + rect.x, y: origin.y + rect.y, w: rect.w, h: rect.h },
      center: { x: Math.round(origin.x + rect.x + rect.w / 2), y: Math.round(origin.y + rect.y + rect.h / 2) },
    })
  }
  return { lines, count: lines.length, elements, elementCount: elements.length, inspected: reply.nodes ?? null, sources: { a11y: true } }
}

/** Every table with headers and rows (AT-SPI Table interface). */
export async function tables(service, options = {}) {
  if (service.config.a11y.enabled !== true) {
    fail(Code.A11Y_UNAVAILABLE, 'The accessibility bridge is disabled by the "a11y.enabled" option.')
  }
  const bridge = bridgeFor(service)
  const windows = await service.windows({ signal: options.signal }).catch(() => [])
  const reply = await bridge.request(
    'tables',
    {
      app: options.app,
      depth: options.depth,
      maxNodes: options.maxNodes,
      maxRows: options.maxRows,
      limit: options.limit,
      title: options.title,
      active: options.title !== undefined,
    },
    { timeoutMs: service.config.a11y.timeoutMs, signal: options.signal },
  )
  const result = []
  for (const table of reply.tables ?? []) {
    const window = matchWindow({ name: table.app, pid: null }, windows)
    const origin = window ? { x: Number(window.at?.x ?? 0), y: Number(window.at?.y ?? 0) } : { x: 0, y: 0 }
    const rect = table.rect ?? { x: 0, y: 0, w: 0, h: 0 }
    result.push({
      app: table.app,
      path: table.path,
      rect,
      logical: { x: origin.x + rect.x, y: origin.y + rect.y, w: rect.w, h: rect.h },
      headers: table.headers ?? [],
      rows: (table.rows ?? []).map((row) => row.map((cell) => cell.text ?? '')),
      rowCount: table.rowCount,
      columnCount: table.columnCount,
    })
  }
  return { tables: result, count: result.length }
}

/**
 * Make accessibility usable and report whether the page content is readable.
 * @param {any} service
 * @param {{ app?: string, enable?: boolean, signal?: AbortSignal }} [options]
 */
export async function ensure(service, options = {}) {
  if (service.config.a11y.enabled !== true) {
    fail(Code.A11Y_UNAVAILABLE, 'The accessibility bridge is disabled by the "a11y.enabled" option.')
  }
  const bridge = bridgeFor(service)
  const reply = await bridge.request(
    'ensure',
    { app: options.app ?? 'firefox', enable: options.enable !== false },
    { timeoutMs: service.config.a11y.timeoutMs, signal: options.signal },
  )
  return {
    enabled: reply.enabled,
    app: reply.app,
    apps: reply.apps ?? [],
    documents: reply.documents ?? [],
    content: reply.content === true,
    needs: reply.needs ?? null,
  }
}

// A tree walk is a few hundred D-Bus round trips, and an agent that reads the
// same application twice in a row pays for both: a short cache keeps the second
// read free without hiding a change the compositor already reported (the cache is
// bounded by a generation and a sub-second TTL).
const TREE_CACHE = new Map()
// A tree walk of a full application costs seconds (measured: OBS reads in
// about 8 s), while 200 ms is less than the plugin's own service.init():
// the cache never answered, so look -> act walked the whole tree again.
// A couple of seconds is what a caller's own round trip actually takes.
const TREE_TTL_MS = 3000

export async function a11y(service, options = {}) {
  if (service.config.a11y.enabled !== true) {
    fail(Code.A11Y_UNAVAILABLE, 'The accessibility bridge is disabled by the "a11y.enabled" option.')
  }
  // A cached tree answers before any probe: the check below starts the
  // Python bridge and reads windows, monitors and layers over IPC, which
  // measured 293-393 ms even when the walk itself was cached, so a caller
  // repeating a read paid the whole setup again.
  const action = options.action ?? 'tree'
  if (action === 'tree' && options.active !== true) {
    const earlyKey = JSON.stringify([options.app ?? null, false, options.depth ?? null, options.maxNodes ?? null, options.withRect !== false])
    const early = TREE_CACHE.get(earlyKey)
    if (early && Date.now() - early.at <= TREE_TTL_MS) return { ...early.value, cached: true }
  }
  // The bridge is injectable so the whole read decision is tested against a
  // scripted worker: a test that spawns python is a test that fails on a
  // machine without a session bus.
  const bridge = options.bridge ?? bridgeFor(service)
  let state = await isEnabled(service.env, bridge)
  if (state.available && state.enabled !== true && service.config.a11y.autoEnable === true) {
    await setEnabled(service, true, bridge)
    state = await isEnabled(service.env, bridge)
  }
  if (state.available && state.enabled !== true) {
    fail(
      Code.A11Y_UNAVAILABLE,
      'Accessibility is off (org.a11y.Status IsEnabled=false). Turn it on with hypr_app action:"enable", or set a11y.autoEnable.',
    )
  }
  const windows = await service.windows({ signal: options.signal }).catch(() => [])
  const monitors = (await service.monitors({ signal: options.signal }).catch(() => ({ monitors: [] }))).monitors ?? []
  const layers = await service.layers({ signal: options.signal }).catch(() => ({}))
  const timeoutMs = service.config.a11y.timeoutMs
  // Firefox puts every tab into one accessibility tree, and the window title
  // names the active one: scope the walk to that tab's document so a huge
  // inactive tab cannot consume the node budget before the visible page.
  const firefox = (windows ?? []).find((window) => String(window.class).toLowerCase() === 'firefox')
  const activeTitle = options.active === true ? String(firefox?.title ?? '') : ''
  const scope = activeTitle === '' ? {} : { active: true, title: activeTitle }
  const request = { app: options.app, role: options.role, query: options.query, state: options.state, interface: options.interface, ...scope }
  if (action === 'apps') {
    const apps = await applications(service, { autoEnable: false })
    return { action, ...apps }
  }
  if (action === 'tree') {
    // The same application is walked again right after a read (look, then act on
    // an id): a short cache answers the second read without paying for the walk,
    // and a sub-second TTL keeps a window that opened meanwhile visible.
    // withRect is part of the key: a cheap walk that hit the cached geometry
    // answered every element with a rectangle it had not read, which is exactly
    // what "withRect:false" exists to avoid (a caller that only needs roles
    // and names paid for the extents it asked not to read).
    const key = JSON.stringify([options.app ?? null, options.active === true, options.depth ?? null, options.maxNodes ?? null, options.withRect !== false])
    const hit = TREE_CACHE.get(key)
    if (hit && Date.now() - hit.at <= TREE_TTL_MS) return { ...hit.value, cached: true }
    const reply = await bridge.request('tree', { ...request, depth: options.depth, maxNodes: options.maxNodes, withRect: options.withRect !== false }, { timeoutMs, signal: options.signal })
    const value = finishTree(reply, options, windows, layers)
    TREE_CACHE.set(key, { value, at: Date.now() })
    if (TREE_CACHE.size > 32) TREE_CACHE.delete(TREE_CACHE.keys().next().value)
    return value
  }
  if (action === 'find') {
    const reply = await bridge.request('find', { ...request, depth: options.depth, maxNodes: options.maxNodes }, { timeoutMs, signal: options.signal })
    const results = []
    for (const entry of onlyActive(reply.entries ?? [], windows)) {
      const window = matchWindow({ name: entry.app, pid: entry.pid }, windows)
      const layer = window ? null : matchLayer(entry.app, layers)
      const frame = { title: entry.app, rect: null, elements: [entry] }
      const absolute = absolutize({ name: entry.app, pid: entry.pid }, frame, window ?? (layer ? { at: { x: layer.x, y: layer.y } } : null))
      const element = absolute.elements[0]
      results.push({
        app: entry.app,
        pid: entry.pid,
        onScreen: window ? isOnScreen(window, monitors) : true,
        frame: absolute.frame,
        window: absolute.window,
        layer: absolute.layer,
        logicalOrigin: absolute.logicalOrigin,
        element,
        ...element,
        ...(entry.document ? { document: entry.document } : {}),
        path: entry.path,
      })
    }
    // A leftover window from a crashed run sits off every monitor, so it must
    // not be the first answer to "where is the check box": on-screen results
    // come first. Nothing is dropped, so a caller still sees every match.
    const kept = results.slice()
    kept.sort((left, right) => {
      const screenDelta = Number(left.onScreen === false) - Number(right.onScreen === false)
      if (screenDelta !== 0) return screenDelta
      const ly = Number(left.logical?.y ?? 0) - Number(right.logical?.y ?? 0)
      if (ly !== 0) return ly
      return Number(left.logical?.x ?? 0) - Number(right.logical?.x ?? 0)
    })
    return { action, count: kept.length, matches: reply.matches ?? results.length, results: kept }
  }
  return { action, unsupported: true }
}

/**
 * Drop every cached tree.
 *
 * The cache is module-level, so a caller that changed an application (a test
 * that walks the same application twice with different options) has to be able
 * to start from a known state instead of inheriting what another read cached.
 */
export function clearTreeCache() {
  TREE_CACHE.clear()
}

/** Walk the accessibility tree, joined with the Hyprland window geometry. */
/**
 * Keep the focused document only.
 *
 * Firefox keeps every tab in one accessibility tree; the window title names
 * the active tab, so its document is the active one.
 */
export function onlyActive(entries, windows) {
  const title = String((windows ?? []).find((window) => String(window.class).toLowerCase() === 'firefox')?.title ?? '')
  const name = title.replace(/\s+[—–-]\s+Mozilla Firefox\s*$/, '').trim()
  if (name === '') return entries
  const kept = entries.filter((entry) => entry.document === undefined || entry.document === name)
  return kept.length > 0 ? kept : entries
}

function finishTree(reply, options, windows, layers) {
  const grouped = new Map()
  for (const entry of reply.entries ?? []) {
    const key = entry.path[0]
    if (!grouped.has(key)) grouped.set(key, [])
    grouped.get(key).push(entry)
  }
  const apps = []
  for (const [index, entries] of grouped) {
    const head = entries[0]
    const window = matchWindow({ name: head.app, pid: head.pid }, windows)
    const layer = window ? null : matchLayer(head.app, layers)
    const origin = window ? window.at : layer ? { x: layer.x, y: layer.y } : null
    const elements = []
    for (const entry of entries) {
      // A cheap walk carries no rect: dropping those entries answered an empty
      // element list for every application, so the role and name stay and only
      // the geometry is absent.
      if (!entry.rect) {
        elements.push({
          path: entry.path.slice(1),
          role: entry.role,
          name: entry.name,
          ...(entry.description ? { description: entry.description } : {}),
          ...(entry.text === undefined ? {} : { text: entry.text }),
          ...(entry.document ? { document: entry.document } : {}),
          children: entry.children,
          local: null,
          logical: null,
          center: null,
        })
        continue
      }
      const local = { x: entry.rect.x, y: entry.rect.y, w: entry.rect.w, h: entry.rect.h }
      const logical = origin ? { x: origin.x + local.x, y: origin.y + local.y, w: local.w, h: local.h } : local
      elements.push({
        path: entry.path.slice(1),
        role: entry.role,
        name: entry.name,
        ...(entry.description ? { description: entry.description } : {}),
        ...(entry.text === undefined ? {} : { text: entry.text }),
        ...(entry.interfaces ? { interfaces: entry.interfaces } : {}),
        ...(entry.document ? { document: entry.document } : {}),
        children: entry.children,
        state: entry.state,
        local,
        logical,
        center: { x: Math.round(logical.x + logical.w / 2), y: Math.round(logical.y + logical.h / 2) },
        ...(entry.rect.offscreen ? { offscreen: true } : {}),
      })
    }
    const frames = [{ title: head.app, rect: null, elements }]
    apps.push({
      app: head.app,
      pid: head.pid,
      window: window ? { class: window.class, title: window.title, address: window.address, at: window.at, size: window.size } : null,
      layer: layer
        ? { namespace: layer.namespace, monitor: layer.monitor, at: { x: layer.x, y: layer.y }, size: { w: layer.w, h: layer.h } }
        : null,
      logicalOrigin: origin,
      frames,
      elements,
    })
  }
  const query = String(options.query ?? '').toLowerCase()
  const filtered = query === '' ? apps : apps.filter((app) => app.frames.some((frame) => frame.elements.some((element) =>
    (String(element.role) + ' ' + String(element.name) + ' ' + String(element.text ?? '')).toLowerCase().includes(query),
  )))
  return { action: 'tree', count: filtered.length, apps: filtered }
}
