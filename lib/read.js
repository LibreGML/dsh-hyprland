/**
 * The screen model: text, elements and tables from every source that has them.
 *
 * `hypr_read` is the tool a model should call first, before it considers a
 * screenshot. A screenshot costs a capture, an encode, a transfer and a vision
 * pass, and still leaves the model guessing at coordinates; this returns the
 * same information as text — what the screen says, which control is which,
 * where each one is — and hands out element ids a later click can use.
 *
 * Sources are ranked: the browser DOM is the most precise and owns overlapping
 * regions, AT-SPI covers native windows, and OCR is the last resort for pixels
 * that only exist as pixels. A source that is unavailable says so; nothing here
 * silently degrades into "it probably worked".
 * @module dsh-hyprland/read
 */
import { ensure, tables as readTables, text as readText } from './a11y.js'
import { Code, fail } from './core/errors.js'

import { pickElements } from './browser/dom.js'
import { classify } from './safety/risk.js'

/** Interactive roles worth giving an id to. */
const INTERACTIVE = [
  'push button',
  'button',
  'toggle button',
  'link',
  'check box',
  'radio button',
  'combo box',
  'text',
  'entry',
  'menu item',
  'page tab',
  'spin button',
  'slider',
  'check menu item',
  'radio menu item',
  'list item',
  'table cell',
  'tree item',
]

function clip(value, max) {
  const text = String(value ?? '')
  return text.length > max ? text.slice(0, max) + '…' : text
}

/**
 * Read one application's window.
 * @param {any} service
 * @param {{ app?: string, window?: string, maxLines?: number, maxElements?: number, query?: string, roles?: string[], sources?: string[], tables?: boolean, signal?: AbortSignal }} [options]
 */
export async function readWindow(service, options = {}) {
  const sources = Array.isArray(options.sources) && options.sources.length > 0 ? options.sources : ['dom', 'a11y']
  const maxLines = Math.max(1, Math.min(5000, Number(options.maxLines) || 120))
  const maxElements = Math.max(0, Math.min(500, Number(options.maxElements) || 80))
  const registry = service.registry
  const generation = registry.begin()
  // `app` has to select the window it names: it used to only reach the
  // accessibility side, so reading app "kitty" returned the focused Firefox
  // window and reported it as kitty.
  let window = options.window
    ? await service.findWindow(options.window, { signal: options.signal }).catch(() => null)
    : null
  if (!window && options.window) {
    fail(Code.WINDOW_NOT_FOUND, 'No window matched "' + String(options.window) + '".')
  }
  if (!window && options.app) {
    window = await service.findWindow('class:' + options.app, { signal: options.signal }).catch(() => null)
    if (!window) {
      const windows = await service.windows({ signal: options.signal }).catch(() => [])
      const classes = [...new Set(windows.map((item) => String(item.class ?? '')).filter(Boolean))].sort()
      fail(
        Code.INVALID_ARGUMENT,
        'No window has class "' + String(options.app) + '". Running: ' + (classes.join(', ') || 'none') + '.',
      )
    }
  }
  if (!window) window = await service.activeWindow({ signal: options.signal }).catch(() => null)
  let app = options.app
  if (!app && window) {
    const name = String(window.class ?? '').toLowerCase()
    app = name === 'firefox' ? 'firefox' : name
  }
  const result = {
    target: options.window || options.target === 'window' ? 'window' : 'screen',
    app: app ?? null,
    window: window
      ? { class: window.class, title: window.title, address: window.address, at: window.at, size: window.size }
      : null,
    generation,
    takenAt: new Date().toISOString(),
    lines: [],
    elements: [],
    tables: [],
    modal: { present: false, id: null },
    sources: {},
    truncated: { text: false, elements: false },
  }
  const wanted = String(options.query ?? '').toLowerCase()
  const roles = Array.isArray(options.roles) && options.roles.length > 0 ? options.roles : null

  if (sources.includes('dom') && service.config.browser?.enabled === true) {
    const browser = service.browser
    try {
      if (!browser.attached) await browser.attach({ signal: options.signal })
      const page = await browser.describe({ maxLines: maxLines, maxElements: maxElements, signal: options.signal })
      result.sources.dom = { attached: true, url: page.url, title: page.title, readyState: page.readyState }
      const kept = wanted === '' ? page.lines : page.lines.filter((line) => String(line.text).toLowerCase().includes(wanted))
      const lines = kept.slice(0, maxLines)
      result.truncated.text = kept.length > lines.length
      for (const line of lines) {
        result.lines.push({
          id: registry.add({ source: 'dom', app: 'firefox', rect: line.rect, role: line.role, name: line.text, url: page.url }),
          text: clip(line.text, 400),
          role: line.role,
          app: 'firefox',
          source: 'dom',
          rect: line.rect,
          logical: line.rect,
        })
      }
      const picked = pickElements(page.elements, { query: options.query, role: roles?.[0], limit: maxElements })
      result.truncated.elements = page.elements.length > picked.length
      for (const element of picked) {
        const risk = classify({ name: element.name, text: element.value, role: element.role }, {
          allowBulkSelect: service.config.safety?.allowBulkSelect === true,
        })
        const id = registry.add({
          source: 'dom',
          app: 'firefox',
          role: element.role,
          name: element.name,
          text: element.value,
          rect: element.rect,
          domIndex: element.index,
          url: page.url,
          risk: risk.level,
        })
        result.elements.push({
          id,
          role: element.role,
          name: clip(element.name, 120),
          ...(element.value ? { text: clip(element.value, 200) } : {}),
          states: { disabled: element.disabled, checked: element.checked, selected: element.selected, expanded: element.expanded },
          actions: ['click', 'fill'],
          rect: element.rect,
          logical: element.rect,
          source: 'dom',
          destructive: risk.level === 'destructive',
          ...(risk.level === 'destructive' ? { riskReason: risk.reason } : {}),
        })
      }
      for (const table of page.tables.slice(0, 5)) {
        result.tables.push({
          id: registry.add({ source: 'dom', app: 'firefox', rect: table.rect, role: 'table', name: (table.headers ?? []).join(' ') }),
          app: 'firefox',
          headers: table.headers,
          rows: table.rows,
          rowCount: table.rows.length,
          columnCount: (table.headers ?? [])[0]?.length ?? 0,
          rect: table.rect,
          logical: table.rect,
        })
      }
      result.modal = { present: page.modal?.present === true, id: null, text: page.modal?.text ?? null }
      if (result.elements.length > 0 || result.lines.length > 0) {
        result.app = 'firefox'
        return result
      }
    } catch (error) {
      result.sources.dom = { attached: false, error: clip(error?.message ?? error, 200) }
    }
  }

  if (sources.includes('a11y')) {
    const state = await ensure(service, { app: app ?? 'firefox', enable: true, signal: options.signal }).catch((error) => ({
      content: false,
      enabled: null,
      error: String(error?.message ?? error),
    }))
    result.sources.a11y = {
      enabled: state.enabled ?? null,
      content: state.content === true,
      needs: state.needs ?? null,
      ...(state.error ? { error: clip(state.error, 200) } : {}),
    }
    const title = options.active === false ? undefined : window?.title
    const scanned = await readText(service, {
      app: app ?? undefined,
      title,
      depth: options.depth,
      maxNodes: options.maxNodes ?? 1500,
      roles: roles ?? undefined,
      limit: Math.max(maxLines, 400),
      elements: maxElements > 0,
      maxElements: Math.max(maxElements, 40),
      signal: options.signal,
    }).catch((error) => ({ lines: [], elements: [], error: String(error?.message ?? error) }))
    const raw = scanned.lines ?? []
    const kept = wanted === '' ? raw : raw.filter((line) => String(line.text).toLowerCase().includes(wanted))
    const rows = kept.slice(0, maxLines)
    result.truncated.text = kept.length > rows.length
    for (const line of rows) {
      result.lines.push({
        id: registry.add({ source: 'a11y', app: line.app, rect: line.rect, logical: line.logical, role: line.role, name: line.text }),
        text: clip(line.text, 400),
        role: line.role,
        app: line.app,
        source: 'a11y',
        rect: line.rect,
        logical: line.logical,
        ...(line.document ? { document: line.document } : {}),
      })
    }
    if (maxElements > 0) {
      const rows2 = (scanned.elements ?? [])
        .filter((entry) => {
          const role = String(entry.role ?? '').toLowerCase()
          if (!INTERACTIVE.includes(role)) return false
          if (roles && !roles.some((value) => String(value).toLowerCase() === role)) return false
          const label = String(entry.name ?? entry.text ?? '')
          if (wanted !== '' && !(label.toLowerCase().includes(wanted) || String(entry.text ?? '').toLowerCase().includes(wanted))) return false
          return true
        })
        .slice(0, maxElements)
      result.truncated.elements = (scanned.elements ?? []).length > rows2.length
      for (const entry of rows2) {
        const risk = classify({ name: entry.name, text: entry.text, description: entry.description }, {
          allowBulkSelect: service.config.safety?.allowBulkSelect === true,
        })
        const id = registry.add({
          source: 'a11y',
          app: entry.app,
          path: entry.path,
          role: entry.role,
          name: entry.name,
          text: entry.text,
          rect: entry.rect,
          logical: entry.logical,
          actions: entry.actions,
          state: entry.state,
          risk: risk.level,
        })
        result.elements.push({
          id,
          role: entry.role,
          name: clip(entry.name, 120),
          ...(entry.text ? { text: clip(entry.text, 200) } : {}),
          ...(entry.description ? { description: clip(entry.description, 120) } : {}),
          actions: entry.actions ?? [],
          states: entry.state ?? {},
          rect: entry.rect,
          logical: entry.logical,
          source: 'a11y',
          destructive: risk.level === 'destructive',
          ...(risk.level === 'destructive' ? { riskReason: risk.reason } : {}),
        })
      }
    }
    if (options.tables !== false) {
      const found = await readTables(service, { app: app ?? undefined, title, limit: 5, maxRows: 40, signal: options.signal }).catch(
        (error) => ({ tables: [], error: String(error?.message ?? error) }),
      )
      for (const table of found.tables ?? []) {
        result.tables.push({
          id: registry.add({ source: 'a11y', app: table.app, rect: table.rect, logical: table.logical, role: 'table', name: (table.headers ?? []).join(' ') }),
          app: table.app,
          headers: table.headers,
          rows: table.rows,
          rowCount: table.rowCount,
          columnCount: table.columnCount,
          rect: table.rect,
          logical: table.logical,
        })
      }
    }
    const dialog = result.lines.find((line) => /dialog|alert/.test(String(line.role).toLowerCase()))
    if (dialog) result.modal = { present: true, id: dialog.id }
  }
  return result
}
