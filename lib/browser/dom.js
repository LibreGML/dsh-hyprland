/**
 * The page as a model: what it says, what can be clicked, what a control is.
 *
 * Everything here runs *inside* the page through one injected function, so a
 * read costs one round trip instead of one per node: a DOM walk in another
 * process is exactly the cost this design avoids. The page keeps the node list
 * (`window.__dsh.nodes`), and an element index is what a later click refers to;
 * the pure helpers below turn a descriptor into a decision, which is what the
 * unit tests exercise without a browser.
 * @module dsh-hyprland/browser/dom
 */

/** Roles that are worth handing an id to. */
export const INTERACTIVE_ROLES = [
  'button',
  'link',
  'checkbox',
  'radio',
  'combobox',
  'textbox',
  'menuitem',
  'tab',
  'option',
  'spinbutton',
  'slider',
  'switch',
  'treeitem',
  'gridcell',
  'cell',
]

/**
 * One function that describes the whole page.
 *
 * It is sent as a function declaration and called with BiDi script.callFunction.
 * It returns a compact object: visible text lines in reading order, interactive
 * elements with their role, label, state and viewport rectangle, tables as
 * headers plus rows, and whether a modal dialog or a native prompt is open.
 */
export const DESCRIBE_SOURCE = `(options) => {
  const doc = document
  const stores = (window.__dsh = window.__dsh || { nodes: [], mutations: 0, observer: null })
  if (!stores.observer && typeof MutationObserver === 'function') {
    stores.observer = new MutationObserver(() => { stores.mutations += 1 })
    stores.observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true })
  }
  const bandPx = (options && options.bandPx) || 6
  const maxText = (options && options.maxText) || 400
  const maxElements = (options && options.maxElements) || 80
  const visible = (el) => {
    if (!el || el.nodeType !== 1) return false
    const style = getComputedStyle(el)
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return false
    return true
  }
  const roleOf = (el) => {
    const explicit = el.getAttribute && el.getAttribute('role')
    if (explicit) return explicit
    const tag = el.tagName.toLowerCase()
    if (tag === 'a') return el.hasAttribute('href') ? 'link' : 'generic'
    if (tag === 'button') return 'button'
    if (tag === 'select') return 'combobox'
    if (tag === 'textarea') return 'textbox'
    if (tag === 'input') {
      const type = (el.type || 'text').toLowerCase()
      if (type === 'checkbox') return 'checkbox'
      if (type === 'radio') return 'radio'
      if (type === 'range') return 'slider'
      if (type === 'submit' || type === 'button' || type === 'reset') return 'button'
      if (type === 'file') return 'file'
      return 'textbox'
    }
    if (tag === 'label') return 'label'
    if (tag === 'h1' || tag === 'h2' || tag === 'h3' || tag === 'h4' || tag === 'h5' || tag === 'h6') return 'heading'
    if (tag === 'li') return 'listitem'
    if (tag === 'tr') return 'row'
    if (tag === 'td' || tag === 'th') return 'cell'
    if (tag === 'table') return 'table'
    if (el.isContentEditable) return 'textbox'
    if (el.hasAttribute('tabindex') || el.getAttribute('contenteditable') === '') return 'generic'
    return 'generic'
  }
  const labelOf = (el) => {
    const aria = el.getAttribute('aria-label')
    if (aria) return aria.trim()
    const labelledBy = el.getAttribute('aria-labelledby')
    if (labelledBy) {
      const parts = labelledBy.split(/\\s+/).map((id) => {
        const node = doc.getElementById(id)
        return node ? (node.innerText || node.textContent || '').trim() : ''
      }).filter(Boolean)
      if (parts.length) return parts.join(' ')
    }
    const tag = el.tagName.toLowerCase()
    if (tag === 'input' && (el.type === 'submit' || el.type === 'button' || el.type === 'reset')) return (el.value || '').trim()
    if (tag === 'input' || tag === 'textarea' || tag === 'select') {
      const placeholder = el.getAttribute('placeholder')
      if (placeholder) return placeholder.trim()
    }
    if (el.value && typeof el.value === 'string' && el.value.length < 120 && (tag === 'input' || tag === 'select')) return el.value.trim()
    const text = (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim()
    if (text.length > 0 && text.length <= 200) return text
    const title = el.getAttribute('title')
    return title ? title.trim() : ''
  }
  const rectOf = (el) => {
    const rect = el.getBoundingClientRect()
    return { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.width), h: Math.round(rect.height) }
  }
  const textNodes = []
  const elements = []
  const seenRole = new Set()
  stores.nodes = []
  const walker = doc.createTreeWalker(doc.body || doc.documentElement, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (node.nodeType === 3) {
        const value = (node.nodeValue || '').trim()
        if (value === '') return NodeFilter.FILTER_REJECT
        const parent = node.parentElement
        if (!parent) return NodeFilter.FILTER_REJECT
        const tag = parent.tagName.toLowerCase()
        if (tag === 'script' || tag === 'style' || tag === 'noscript') return NodeFilter.FILTER_REJECT
        if (!visible(parent)) return NodeFilter.FILTER_REJECT
        return NodeFilter.FILTER_ACCEPT
      }
      return NodeFilter.FILTER_ACCEPT
    },
  })
  let node = walker.nextNode()
  while (node) {
    if (node.nodeType === 3) {
      const value = (node.nodeValue || '').replace(/\\s+/g, ' ').trim()
      if (value) {
        const parent = node.parentElement
        const rect = rectOf(parent)
        if (rect.w > 0 && rect.h > 0) textNodes.push({ text: value.slice(0, 500), rect, tag: parent.tagName.toLowerCase(), role: roleOf(parent) })
      }
    } else if (node.nodeType === 1) {
      const role = roleOf(node)
      const interactive = ['button', 'link', 'checkbox', 'radio', 'combobox', 'textbox', 'menuitem', 'tab', 'option', 'slider', 'switch', 'file', 'treeitem', 'spinbutton'].indexOf(role) >= 0
      if (interactive && visible(node)) {
        const rect = rectOf(node)
        if (rect.w > 0 && rect.h > 0 && elements.length < maxElements) {
          const name = labelOf(node)
          const key = role + '|' + name + '|' + rect.x + ',' + rect.y
          if (!seenRole.has(key)) {
            seenRole.add(key)
            const index = stores.nodes.length
            stores.nodes.push(node)
            const disabled = node.disabled === true || node.getAttribute('aria-disabled') === 'true' || node.classList.contains('x-item-disabled') || node.classList.contains('x-mask')
            elements.push({
              index,
              role,
              name: String(name || '').slice(0, 200),
              value: typeof node.value === 'string' ? node.value.slice(0, 200) : (node.isContentEditable ? (node.innerText || '').slice(0, 200) : ''),
              rect,
              disabled: !!disabled,
              checked: node.checked === true || node.getAttribute('aria-checked') === 'true',
              selected: node.getAttribute('aria-selected') === 'true',
              expanded: node.getAttribute('aria-expanded') === 'true',
              tag: node.tagName.toLowerCase(),
              type: (node.type || '').toLowerCase(),
              options: node.tagName === 'SELECT' ? Array.from(node.options || []).slice(0, 40).map((option) => ({ value: option.value, text: (option.text || '').trim() })) : undefined,
            })
          }
        }
      }
      if (role === 'cell' || node.tagName.toLowerCase() === 'td' || node.tagName.toLowerCase() === 'th') {
        const text = (node.innerText || '').replace(/\\s+/g, ' ').trim()
        if (text && text.length < 400) textNodes.push({ text, rect: rectOf(node), tag: node.tagName.toLowerCase(), role: 'cell' })
      }
    }
    node = walker.nextNode()
  }
  const bands = []
  textNodes.sort((left, right) => (left.rect.y - right.rect.y) || (left.rect.x - right.rect.x))
  for (const item of textNodes) {
    const centre = item.rect.y + item.rect.h / 2
    const last = bands[bands.length - 1]
    if (last && Math.abs(last.y - centre) <= bandPx) {
      last.items.push(item)
      last.y = (last.y * (last.items.length - 1) + centre) / last.items.length
    } else {
      bands.push({ y: centre, items: [item] })
    }
  }
  const lines = []
  for (const band of bands) {
    const pieces = band.items.slice().sort((left, right) => left.rect.x - right.rect.x)
    const seen = new Set()
    const kept = []
    for (const piece of pieces) {
      if (seen.has(piece.text)) continue
      seen.add(piece.text)
      kept.push(piece)
    }
    if (!kept.length) continue
    const left = Math.min.apply(null, kept.map((piece) => piece.rect.x))
    const top = Math.min.apply(null, kept.map((piece) => piece.rect.y))
    const right = Math.max.apply(null, kept.map((piece) => piece.rect.x + piece.rect.w))
    const bottom = Math.max.apply(null, kept.map((piece) => piece.rect.y + piece.rect.h))
    lines.push({
      text: kept.map((piece) => piece.text).join(' ').slice(0, 1000),
      rect: { x: left, y: top, w: right - left, h: bottom - top },
      role: kept[0].role,
      tag: kept[0].tag,
    })
    if (lines.length >= maxText) break
  }
  const tables = []
  const tableNodes = doc.querySelectorAll('table')
  for (let index = 0; index < tableNodes.length && tables.length < 8; index += 1) {
    const table = tableNodes[index]
    if (!visible(table)) continue
    const rows = []
    const headers = []
    const rowNodes = table.querySelectorAll('thead tr, tbody tr, tr')
    for (let rowIndex = 0; rowIndex < rowNodes.length && rowIndex < 200; rowIndex += 1) {
      const rowNode = rowNodes[rowIndex]
      if (!visible(rowNode)) continue
      const cells = Array.from(rowNode.querySelectorAll('th, td')).map((cell) => (cell.innerText || '').replace(/\\s+/g, ' ').trim())
      if (cells.length === 0) continue
      const isHeader = rowNode.parentElement && rowNode.parentElement.tagName.toLowerCase() === 'thead' || rowNode.querySelector('th')
      if (headers.length === 0 && isHeader) headers.push.apply(headers, cells)
      else rows.push(cells)
    }
    tables.push({ index, headers, rows, rect: rectOf(table) })
  }
  const dialog = doc.querySelector('[role="dialog"], [role="alertdialog"], [aria-modal="true"]')
  const storesInit = (store) => store
  storesInit(stores)
  return {
    url: doc.location.href,
    title: doc.title,
    readyState: doc.readyState,
    scroll: { x: Math.round(window.scrollX), y: Math.round(window.scrollY) },
    lines,
    elements,
    tables,
    modal: dialog ? { present: true, text: (dialog.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 300), rect: rectOf(dialog) } : { present: false },
    mutations: stores.mutations,
  }
}`

/** The function declaration BiDi expects (a string). */
export const DESCRIBE_DECLARATION = DESCRIBE_SOURCE

/**
 * Turn one descriptor into a stable element record.
 *
 * The viewport rectangle is what BiDi input uses; nothing here guesses a
 * coordinate, and an element that is scrolled out of view is reported as such
 * instead of being clicked at a stale position.
 * @param {{ index: number, role?: string, name?: string, value?: string, rect?: any, disabled?: boolean, checked?: boolean, selected?: boolean, expanded?: boolean, tag?: string, type?: string, options?: any[] }} descriptor
 * @param {{ viewport?: { w: number, h: number }, source?: string }} [options]
 */
export function toElement(descriptor, options = {}) {
  const rect = descriptor.rect ?? { x: 0, y: 0, w: 0, h: 0 }
  const viewport = options.viewport
  const onScreen =
    !viewport ||
    (rect.x + rect.w > 0 && rect.y + rect.h > 0 && rect.x < viewport.w && rect.y < viewport.h)
  return {
    index: descriptor.index,
    role: descriptor.role ?? 'generic',
    name: String(descriptor.name ?? ''),
    ...(descriptor.value ? { value: String(descriptor.value) } : {}),
    rect,
    center: { x: Math.round(rect.x + rect.w / 2), y: Math.round(rect.y + rect.h / 2) },
    disabled: descriptor.disabled === true,
    checked: descriptor.checked === true,
    selected: descriptor.selected === true,
    expanded: descriptor.expanded === true,
    ...(descriptor.tag ? { tag: descriptor.tag } : {}),
    ...(descriptor.type ? { type: descriptor.type } : {}),
    ...(descriptor.options ? { options: descriptor.options } : {}),
    onScreen,
    source: options.source ?? 'dom',
  }
}

/** Whether a label contains the query (case-insensitive). */
export function matchesQuery(element, query) {
  const wanted = String(query ?? '').toLowerCase().trim()
  if (wanted === '') return true
  const haystack = [element.name, element.value, element.role, element.text].filter(Boolean).join(' ').toLowerCase()
  return haystack.includes(wanted)
}

/**
 * Pick elements out of one read.
 *
 * `index` selects positionally inside the filtered list; a role, a query and
 * an on-screen requirement narrow it first, so "the third button that says 保存"
 * is expressible without a coordinate.
 * @param {any[]} elements
 * @param {{ query?: string, role?: string, index?: number, onScreen?: boolean, limit?: number }} [filter]
 */
export function pickElements(elements, filter = {}) {
  const role = String(filter.role ?? '').toLowerCase().trim()
  const wanted = filter.onScreen === false ? null : true
  const kept = []
  for (const element of elements) {
    if (role !== '' && String(element.role).toLowerCase() !== role) continue
    if (!matchesQuery(element, filter.query)) continue
    if (wanted === true && element.onScreen === false) continue
    kept.push(element)
  }
  const limit = Math.max(1, Number(filter.limit) || kept.length || 1)
  return kept.slice(0, limit)
}

/** The element a filter names, or null with the candidates left for the caller. */
export function chooseElement(elements, filter = {}) {
  const kept = pickElements(elements, filter)
  if (kept.length === 0) return { element: null, candidates: [] }
  const index = Math.max(0, Number(filter.index) || 0)
  if (kept.length === 1) return { element: kept[0], candidates: kept }
  return { element: kept[Math.min(index, kept.length - 1)], candidates: kept }
}

/**
 * A script that writes a value the way a framework expects.
 *
 * Assigning `value` directly does not fire `input`, so ExtJS, React and Vue
 * never notice it and a save submits the old value. The native setter plus the
 * events is what an actual keystroke produces.
 */
export const FILL_SOURCE = `(index, text) => {
  const store = window.__dsh
  const node = store && store.nodes ? store.nodes[index] : null
  if (!node) return { ok: false, error: 'element is gone' }
  const tag = node.tagName.toLowerCase()
  if (node.isContentEditable) {
    node.focus()
    node.innerText = text
    node.dispatchEvent(new InputEvent('input', { bubbles: true, data: text, inputType: 'insertText' }))
    node.dispatchEvent(new Event('change', { bubbles: true }))
    return { ok: true, value: node.innerText }
  }
  if (tag === 'select') {
    const option = Array.from(node.options || []).find((item) => item.value === text || (item.text || '').trim() === text)
    if (!option) return { ok: false, error: 'no option matches', options: Array.from(node.options || []).map((item) => ({ value: item.value, text: item.text })) }
    node.value = option.value
    node.dispatchEvent(new Event('input', { bubbles: true }))
    node.dispatchEvent(new Event('change', { bubbles: true }))
    return { ok: true, value: node.value }
  }
  const prototype = tag === 'textarea' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')
  node.focus()
  if (setter && setter.set) setter.set.call(node, text)
  else node.value = text
  node.dispatchEvent(new InputEvent('input', { bubbles: true, data: text, inputType: 'insertText' }))
  node.dispatchEvent(new Event('change', { bubbles: true }))
  return { ok: true, value: node.value }
}`

/** Read back one element's current value and state. */
export const READ_SOURCE = `(index) => {
  const store = window.__dsh
  const node = store && store.nodes ? store.nodes[index] : null
  if (!node) return null
  const rect = node.getBoundingClientRect()
  return {
    index,
    role: node.getAttribute('role') || node.tagName.toLowerCase(),
    name: (node.innerText || node.value || '').slice(0, 200),
    value: typeof node.value === 'string' ? node.value : (node.isContentEditable ? node.innerText : ''),
    checked: node.checked === true,
    disabled: node.disabled === true,
    rect: { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.width), h: Math.round(rect.height) },
  }
}`

/** Scroll one element into view before it is clicked. */
export const SCROLL_INTO_VIEW_SOURCE = `(index) => {
  const store = window.__dsh
  const node = store && store.nodes ? store.nodes[index] : null
  if (!node) return null
  node.scrollIntoView({ block: 'center', inline: 'center' })
  const rect = node.getBoundingClientRect()
  return { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.width), h: Math.round(rect.height) }
}`

/** Install a mutation counter so a click can be verified by change. */
export const OBSERVER_SOURCE = `() => {
  const store = (window.__dsh = window.__dsh || { nodes: [], mutations: 0, observer: null })
  if (!store.observer) {
    store.observer = new MutationObserver(() => { store.mutations += 1 })
    store.observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true })
  }
  return store.mutations
}`

/** Read the mutation counter, which is how a click proves something changed. */
export const MUTATIONS_SOURCE = `() => (window.__dsh ? window.__dsh.mutations : 0)`
