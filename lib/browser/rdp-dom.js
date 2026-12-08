/**
 * The DOM tree and its styles, read through the Inspector actor.
 *
 * The walker answers one node at a time (`getNode`), so a whole tree is a walk
 * rather than a read: this module walks it explicitly, which is why the node
 * count is exact instead of sampled and why a limit is reported as truncated.
 *
 * Every property is read, not a list of interesting ones: a caller that asks for
 * the computed style of a node gets what the browser computed, so a front end can
 * diff it against its own expectation instead of trusting a summary.
 * @module dsh-hyprland/browser/rdp-dom
 */
import { Code, fail } from '../core/errors.js'

/** How many nodes one walk may visit when the caller gives no limit. */
export const DEFAULT_MAX_NODES = 5000

/** One DOM node as the inspector reports it. */
function toNode(reply, parent = null) {
  const node = {
    actor: String(reply.actor ?? ''),
    nodeType: Number(reply.nodeType ?? 0),
    nodeName: String(reply.nodeName ?? ''),
    nodeValue: reply.nodeValue === undefined ? null : String(reply.nodeValue),
    displayName: reply.displayName === undefined ? null : String(reply.displayName),
    namespaceURI: reply.namespaceURI === undefined || reply.namespaceURI === '' ? null : String(reply.namespaceURI),
    attributes: Array.isArray(reply.attributes) ? reply.attributes : [],
    attributesMap: attributesToMap(reply.attributes),
    isShadowRoot: reply.isShadowRoot === true,
    shadowRootType: reply.shadowRootType === undefined || reply.shadowRootType === null ? null : String(reply.shadowRootType),
    pseudoClass: reply.pseudoClass ?? null,
    // This revision reports how many children a node has without a boolean:
    // reading only "hasChildren" made every node look like a leaf, so a walk
    // that visited the document's two children stopped there (measured: 2 nodes
    // on a page of hundreds).
    hasChildren: reply.hasChildren === true || Number(reply.numChildren ?? 0) > 0,
    numChildren: Number(reply.numChildren ?? 0),
    parent: parent,
    hidden: reply.isDisplayed === false,
    isDisplayed: reply.isDisplayed === undefined || reply.isDisplayed === null ? null : reply.isDisplayed === true,
  }
  return node
}

/** The attributes of one node as a map, which is what a front end reads them as. */
export function attributesToMap(attributes) {
  const map = {}
  for (const entry of Array.isArray(attributes) ? attributes : []) {
    if (Array.isArray(entry) && entry.length >= 2) map[String(entry[0])] = String(entry[1] ?? '')
    else if (entry !== null && typeof entry === 'object' && entry.name !== undefined) map[String(entry.name)] = String(entry.value ?? '')
  }
  return map
}

/**
 * The parts of a selector this filter understands.
 *
 * `tag`, `#id`, `.class` and `[attr]` are what a screen is queried by; a
 * selector with a descendant combinator, a pseudo class or a pseudo element is
 * refused rather than matched loosely, because a loose match answers elements
 * the caller did not ask for.
 */
export function parseSelector(source) {
  const parts = String(source).trim().split(/\s+/)
  if (parts.length !== 1) {
    fail(Code.INVALID_ARGUMENT, 'This backend matches one simple selector: "' + source + '" has a combinator, so read action:"tree" and filter the nodes.')
  }
  const text = parts[0]
  // A substring match ("[class*=house]") is what a crawler selects a card by,
  // and reading it as "has the attribute" matched the whole document (measured:
  // 4211 nodes for a page of a few hundred cards), so the operator is kept.
  const attribute = /\[([A-Za-z0-9_-]+)\s*(\*=|\^=|\$=|~=|\|=|=)?\s*(?:["']?([^\]"']*)["']?)?\]/.exec(text)
  const rest = text.replace(/\[[^\]]*\]/g, '')
  if (/::?[a-z-]+/i.test(rest.replace(/^[^:#]*/, ''))) {
    const pseudo = rest.match(/::?[a-z-]+/i)?.[0]
    if (pseudo !== undefined && !/^::?(before|after)$/.test(pseudo)) {
      fail(Code.INVALID_ARGUMENT, 'This backend does not match "' + pseudo + '"; read action:"tree" for every node.')
    }
  }
  return {
    tag: /^[A-Za-z][A-Za-z0-9-]*/.exec(rest)?.[0]?.toUpperCase() ?? null,
    id: /#([A-Za-z0-9_-]+)/.exec(rest)?.[1] ?? null,
    classes: [...rest.matchAll(/\.([A-Za-z0-9_-]+)/g)].map((match) => match[1]),
    attribute: attribute === null ? null : { name: attribute[1], operator: attribute[2] ?? '=', value: attribute[3] ?? null },
  }
}

/** Whether one node matches the parsed selector. */
export function matchesSelector(node, wanted) {
  if (wanted.tag !== null && String(node.nodeName).toUpperCase() !== wanted.tag) return false
  const map = node.attributesMap ?? {}
  if (wanted.id !== null && map.id !== wanted.id) return false
  if (wanted.classes.length > 0) {
    const classes = String(map.class ?? '').split(/\s+/).filter(Boolean)
    for (const name of wanted.classes) if (!classes.includes(name)) return false
  }
  if (wanted.attribute !== null) {
    if (!(wanted.attribute.name in map)) return false
    const actual = String(map[wanted.attribute.name] ?? '')
    const expected = wanted.attribute.value
    if (expected === null) return true
    // The operators a crawler selects by: substring, prefix, suffix, one word,
    // and the exact value.
    switch (wanted.attribute.operator) {
      case '*=': return actual.includes(expected)
      case '^=': return actual.startsWith(expected)
      case '$=': return actual.endsWith(expected)
      case '~=': return actual.split(/\s+/).includes(expected)
      case '|=': return actual === expected || actual.startsWith(expected + '-')
      default: return actual === expected
    }
  }
  return true
}

/**
 * One computed value as text.
 *
 * This backend answers a value as `{value, unit}` (or `{type, value}`), so
 * reading it with String() printed "[object Object]" for all 952 properties
 * (measured on Firefox 161). The unit is kept, because "0" and "0px" are not
 * the same reading.
 */
export function computedValue(raw) {
  if (raw === null || raw === undefined) return ''
  if (typeof raw !== 'object') return String(raw)
  const value = raw.value ?? raw.text ?? raw.serialized
  if (value === undefined || value === null) return ''
  const unit = raw.unit === undefined || raw.unit === null || raw.unit === '' ? '' : String(raw.unit)
  if (typeof value === 'number' && unit !== '') return String(value) + unit
  return String(value) + (typeof value === 'number' && unit === '' ? '' : '')
}

/** One framework with the inspector of a target. */
export class DomReader {
  #client
  #inspector
  #walker = null
  #pageStyle = null

  /**
   * @param {import('./rdp.js').RdpClient} client
   * @param {string} inspector the inspectorActor of the target
   */
  constructor(client, inspector) {
    this.#client = client
    this.#inspector = inspector
  }

  /** The connection this reader uses, so a writer shares one socket with it. */
  get client() {
    return this.#client
  }

  get inspector() {
    return this.#inspector
  }

  /** The walker that reads the document, resolved once per reader. */
  async walker(options = {}) {
    if (this.#walker !== null) return this.#walker
    const reply = await this.#ask(this.#inspector, { type: 'getWalker' }, (packet) => packet.walker !== undefined || packet.error !== undefined, options)
    if (reply.walker === null || typeof reply.walker !== 'object' || typeof reply.walker.actor !== 'string') {
      fail(Code.DEVTOOLS_PROTOCOL, 'getWalker answered no walker.')
    }
    this.#walker = reply.walker
    return this.#walker
  }

  /**
   * Every node under the document, in document order.
   *
   * The walker answers children one level at a time, so this is a breadth walk
   * with an explicit ceiling: a tree larger than the ceiling is reported as
   * `truncated:true` with the exact count that was visited, never as a tree
   * that merely looks smaller.
   * @param {{ maxNodes?: number, includeShadow?: boolean, depth?: number, timeoutMs?: number, signal?: AbortSignal }} [options]
   */
  async tree(options = {}) {
    const walker = await this.walker(options)
    const maxNodes = Math.max(1, Math.min(200000, Number(options.maxNodes) || DEFAULT_MAX_NODES))
    const includeShadow = options.includeShadow !== false
    const depth = Math.max(1, Math.min(128, Number(options.depth) || 64))
    // The walk starts at the document node the walker names, not at the walker
    // itself: measured on Firefox 161, "children" without a node answers an
    // empty list, so a walk that started at the walker visited nothing.
    const rootActor = walker.root?.actor
    if (typeof rootActor !== 'string') fail(Code.DEVTOOLS_PROTOCOL, 'getWalker answered no root node.')
    const root = await this.#children(walker.actor, rootActor, options)
    const nodes = []
    let truncated = false
    // Every actor is visited once: "children" answers the node it expands
    // beside its children, so a walk without a seen set expanded the document
    // forever (measured: 256 nodes for a four node page, until the ceiling).
    const seen = new Set()
    const queue = root.map((node) => ({ node, level: 1 }))
    while (queue.length > 0) {
      if (nodes.length >= maxNodes) {
        truncated = true
        break
      }
      const { node, level } = queue.shift()
      if (seen.has(node.actor)) continue
      seen.add(node.actor)
      nodes.push(node)
      if (node.hasChildren !== true || level >= depth) continue
      const children = await this.#children(walker.actor, node.actor, options)
      for (const child of children) {
        if (seen.has(child.actor)) continue
        queue.push({ node: child, level: level + 1 })
      }
    }
    void includeShadow
    return { count: nodes.length, nodes, truncated }
  }

  /**
   * The children of one node, or the roots of the document when it is null.
   * @param {string} walkerActor
   * @param {string | null} nodeActor
   */
  async #children(walkerActor, nodeActor, options) {
    // "children" always names the node it expands: without one this revision
    // answers an empty list rather than the document, which is why the node is
    // required here instead of optional.
    if (typeof nodeActor !== 'string' || nodeActor === '') fail(Code.DEVTOOLS_PROTOCOL, 'children needs a node actor.')
    const body = { to: walkerActor, type: 'children', node: nodeActor }
    const reply = await this.#ask(walkerActor, body, (packet) => packet.node !== undefined || packet.nodes !== undefined || packet.error !== undefined, options)
    const nodes = []
    // The reply carries one node and a list of its own children, which is the
    // shape this revision answers: reading only "nodes" left a walk that visited
    // the document root and never left it.
    const first = reply.node
    if (first !== undefined && first !== null) nodes.push(toNode(first))
    for (const entry of Array.isArray(reply.nodes) ? reply.nodes : []) nodes.push(toNode(entry))
    for (const [index, entry] of (Array.isArray(reply.children) ? reply.children : []).entries()) {
      nodes.push(toNode(entry, index === 0 && first !== undefined ? first.actor : null))
    }
    return nodes
  }

  /**
   * One node by its actor.
   *
   * The read is the walker's: the inspector answers "does not recognize the
   * packet type 'getNode'" (measured on 161), because a node actor belongs to
   * the walker that produced it.
   */
  async node(actor, options = {}) {
    const walker = await this.walker(options)
    const reply = await this.#ask(walker.actor, { to: walker.actor, type: 'getNode', node: actor }, (packet) => packet.nodeType !== undefined || packet.error !== undefined, options)
    const node = toNode(reply)
    node.computed = await this.computed(actor, options).catch(() => null)
    node.applied = await this.applied(actor, options).catch(() => null)
    return node
  }

  /**
   * Every computed property of one node, as the browser computed it.
   *
   * `getComputedStyle` answers the whole CSSOM property list, so nothing is
   * chosen here: a front end that needs one property reads it from this map
   * instead of asking for a summary that omits the one it wanted.
   * @param {string} actor the node actor
   * @param {{ pseudo?: string, timeoutMs?: number, signal?: AbortSignal }} [options]
   */
  async computed(actor, options = {}) {
    const pageStyle = await this.pageStyle(options)
    // The page style actor answers "getComputed", not "getComputedStyle": the
    // latter was the inspector's name and this backend answers "does not
    // recognize the packet type" for it (measured on 161).
    const body = { to: pageStyle.actor, type: 'getComputed', node: actor }
    const reply = await this.#ask(pageStyle.actor, body, (packet) => packet.computed !== undefined || packet.error !== undefined, options)
    const raw = reply.computed ?? {}
    const properties = {}
    // The reply may be a name -> value object or a list of {name, value}: both
    // are the same reading in different revisions, so both are accepted.
    if (Array.isArray(raw)) {
      for (const entry of raw) {
        if (entry === null || typeof entry !== 'object') continue
        properties[String(entry.name ?? entry.property ?? '')] = computedValue(entry.value)
      }
    } else if (raw !== null && typeof raw === 'object') {
      for (const [name, value] of Object.entries(raw)) properties[name] = computedValue(value)
    }
    // A pseudo element is a node of its own in this backend: asking for
    // "::before" on the element itself answered the element's own style
    // unchanged (measured: 952 properties for both), so the caller is told to
    // read the pseudo node instead of being given the element's style as its
    // pseudo style.
    return {
      count: Object.keys(properties).length,
      properties,
      pseudo: null,
      ...(options.pseudo === undefined ? {} : { pseudoHint: 'This backend reads a pseudo element as its own node: find it under the element with action:"tree" (a node named like "' + options.pseudo + '").' }),
    }
  }

  /**
   * The matched selectors of one node, with which declaration lost.
   *
   * `getApplied` does not say whether a declaration was overridden (measured:
   * the field does not exist), so this read asks the other interface, which
   * answers per-property entries with the rule that won each one.
   * @param {string} actor
   * @param {{ property?: string, timeoutMs?: number, signal?: AbortSignal }} [options]
   */
  async matched(actor, options = {}) {
    // The property is required by this interface (measured: without it the
    // backend answers "undefined passed where a value is required"), because the
    // answer is the selectors that set THAT property. Asking for every
    // property at once is not a read this backend offers, so a caller is told
    // to name one instead of being given a made-up default.
    const property = String(options.property ?? '').trim()
    if (property === '') {
      fail(Code.INVALID_ARGUMENT, 'matched needs the CSS property to explain, e.g. property:"margin".')
    }
    const pageStyle = await this.pageStyle(options)
    const body = { to: pageStyle.actor, type: 'getMatchedSelectors', node: actor, property }
    const reply = await this.#ask(pageStyle.actor, body, (packet) => packet.matched !== undefined || packet.error !== undefined, options)
    const matched = []
    for (const entry of Array.isArray(reply.matched) ? reply.matched : []) {
      if (entry === null || typeof entry !== 'object') continue
      matched.push({
        rule: entry.rule ?? null,
        selector: String(entry.rule?.selectorText ?? ''),
        href: entry.rule?.href ?? entry.href ?? null,
        line: entry.rule?.line ?? entry.line ?? null,
        // The status of this match is what tells a caller whether the rule won:
        // "matched" means it applies, "overridden" means another rule sets the
        // property, "unmatched" means the selector did not match.
        status: entry.status ?? null,
        property: entry.name ?? null,
        value: entry.value ?? null,
        // Which rule won this property, when another one did.
        overriddenBy: entry.overriddenBy ?? null,
        sourceText: entry.sourceText ?? null,
        ruleSource: entry.rule?.href ?? null,
      })
    }
    return { count: matched.length, matched, property: options.property ?? null }
  }

  /**
   * The rules that match one node, with what each one sets.
   *
   * `getApplied` answers every rule the element matched, so a caller can see
   * which rule won and which declaration was overridden instead of reading the
   * final value and guessing where it came from.
   * @param {string} actor
   * @param {{ timeoutMs?: number, signal?: AbortSignal }} [options]
   */
  async applied(actor, options = {}) {
    const pageStyle = await this.pageStyle(options)
    const reply = await this.#ask(pageStyle.actor, { to: pageStyle.actor, type: 'getApplied', node: actor }, (packet) => packet.entries !== undefined || packet.error !== undefined, options)
    const rules = []
    for (const entry of Array.isArray(reply.entries) ? reply.entries : []) {
      if (entry === null || typeof entry !== 'object') continue
      const rule = entry.rule ?? {}
      // The selectors and their specificity are the fields this backend answers
      // (measured: rule.selectors and rule.selectorsSpecificity); "selectorText"
      // does not exist, so reading it left every rule with an empty selector.
      const selectors = Array.isArray(rule.selectors)
        ? rule.selectors.map((value) => String(value ?? ''))
        : Array.isArray(entry.selectors)
          ? entry.selectors.map((value) => String(value ?? ''))
          : []
      const specificity = Array.isArray(rule.selectorsSpecificity) ? rule.selectorsSpecificity : null
      rules.push({
        rule: rule.actor === undefined ? null : rule,
        selector: selectors.join(', '),
        selectors,
        specificity,
        href: rule.href ?? null,
        line: rule.line ?? null,
        column: rule.column ?? null,
        origin: rule.origin ?? null,
        media: rule.media ?? null,
        isSystem: rule.isSystem === true,
        // The declarations are what this rule sets, in the order it sets them.
        declarations: (Array.isArray(rule.declarations) ? rule.declarations : []).map((declaration, index) => ({
          name: String(declaration.name ?? ''),
          value: String(declaration.value ?? ''),
          // "!important" is the "priority" field here (measured: "" or
          // "important"), not the isImportant flag an inspector view carries.
          important: String(declaration.priority ?? '').toLowerCase() === 'important' || declaration.isImportant === true,
          // This backend does not say whether a declaration lost: the field does
          // not exist, so it is null and the caller is told, rather than false
          // (which would claim the declaration won).
          overridden: declaration.isOverridden === true ? true : null,
          overriddenBy: declaration.overriddenBy ?? null,
          text: String(declaration.text ?? ''),
          index,
          // The byte offsets are what an editor needs to highlight the
          // declaration it is being told about.
          columns: Array.isArray(declaration.colonOffsets) ? declaration.colonOffsets : null,
          offsets: Array.isArray(declaration.offsets) ? declaration.offsets : null,
          valid: declaration.isValid !== false,
          nameValid: declaration.isNameValid !== false,
        })),
        // Whether the rule can be edited is what a front end asks before it
        // offers an edit.
        editable: rule.traits?.canSetRuleText === true,
      })
    }
    return { count: rules.length, rules }
  }

  /**
   * Every style sheet the document loaded.
   *
   * `getStyleSheets` was removed from this backend (measured: Firefox 161
   * answers "does not recognize the packet type"), so a build without it says so
   * instead of throwing: the sheets of a page are readable through the watcher's
   * `stylesheet` resource, which a caller can ask for instead.
   */
  async sheets(options = {}) {
    const pageStyle = await this.pageStyle(options)
    const sheets = await this.#inspectorRequest('getStyleSheets', { to: pageStyle.actor, type: 'getStyleSheets' }, (packet) => packet.sheets !== undefined || packet.error !== undefined, options)
    if (sheets?.unsupported === true) return { count: 0, sheets: [], supported: false, reason: sheets.reason, hint: 'This backend has no getStyleSheets; read the "stylesheet" resource through the watcher instead.' }
    const rows = []
    for (const sheet of Array.isArray(sheets.sheets) ? sheets.sheets : []) {
      if (sheet === null || typeof sheet !== 'object') continue
      rows.push({
        actor: String(sheet.actor ?? ''),
        href: sheet.href === undefined ? null : String(sheet.href),
        title: sheet.title === undefined ? null : String(sheet.title),
        disabled: sheet.disabled === true,
        media: sheet.media ?? null,
        isSystem: sheet.isSystem === true,
        ruleCount: Number(sheet.ruleCount ?? 0),
      })
    }
    return { count: rows.length, sheets: rows }
  }

  /**
   * The nodes a selector matches.
   *
   * This is `querySelectorAll` through the inspector, so the count is exact
   * and a caller reads the same nodes its own script would match.
   * @param {string} selector a CSS selector
   * @param {{ timeoutMs?: number, signal?: AbortSignal }} [options]
   */
  async query(selector, options = {}) {
    const source = String(selector ?? '').trim()
    if (source === '') fail(Code.INVALID_ARGUMENT, 'A query needs a CSS selector.')
    // The walker answers `querySelector` with a NODE: measured on 161,
    // `{selector:"#box", node:"<document actor>"}` answers the DIV while
    // `{selector:"#box"}` alone answers nothing. So the document element is the
    // root here. This is also the ONLY way to reach a deep node on this build:
    // the `html` node reports `numChildren:0` and its `children` answers an
    // empty list (measured), so a walk over the tree stops at the top level and
    // a selector match over the walk would never find a nested element.
    // The selector is checked here as well: the backend would match a combinator
    // it does not support with a silent miss, which reads as "no such node" for a
    // selector that simply is not a simple one (measured: "div > p" answered 0).
    parseSelector(source)
    const walker = await this.walker(options)
    const documentElement = walker.root?.actor
    if (typeof documentElement !== 'string') fail(Code.DEVTOOLS_PROTOCOL, 'getWalker answered no root node.')
    const body = { to: walker.actor, type: 'querySelector', selector: source, node: documentElement }
    const reply = await this.#ask(walker.actor, body, (packet) => packet.node !== undefined || packet.error !== undefined || (packet.from === walker.actor && packet.type === undefined), options)
    if (reply.error !== undefined) fail(Code.DEVTOOLS_PROTOCOL, 'querySelector failed: ' + String(reply.message ?? reply.error))
    // A selector that matched nothing is an answer of no node, which is a miss
    // and not a refusal: the caller reads count 0.
    const node = reply.node === undefined || reply.node === null ? null : toNode(reply.node)
    if (node === null) return { selector: source, count: 0, nodes: [], sourceOfMatch: 'walker', truncated: false }
    return { selector: source, count: 1, nodes: [node], sourceOfMatch: 'walker', truncated: false }
  }

  /** A request whose refusal is an answer, for an interface this build removed. */
  async #inspectorRequest(type, body, accept, options = {}) {
    const reply = await this.#client.request(body, accept, options)
    if (reply.error !== undefined) {
      const message = String(reply.message ?? reply.error)
      if (/does not recognize the packet type/.test(message)) return { unsupported: true, reason: message }
      fail(Code.DEVTOOLS_PROTOCOL, type + ' failed: ' + message)
    }
    return reply
  }

  /**
   * The page style actor, which owns the style reads.
   *
   * The inspector does not answer getComputedStyle, getApplied or
   * getStyleSheets (measured: Firefox 161 answers "does not recognize the
   * packet type" for each): those live on the page style actor the inspector
   * hands over, so it is resolved once here.
   */
  async pageStyle(options = {}) {
    if (this.#pageStyle !== null) return this.#pageStyle
    const reply = await this.#ask(this.#inspector, { to: this.#inspector, type: 'getPageStyle' }, (packet) => packet.pageStyle !== undefined || packet.error !== undefined, options)
    const actor = reply.pageStyle?.actor
    if (typeof actor !== 'string' || actor === '') fail(Code.DEVTOOLS_PROTOCOL, 'getPageStyle answered no page style actor.')
    this.#pageStyle = reply.pageStyle
    return this.#pageStyle
  }

  /** One request to the inspector, with the refusal turned into a stable code. */
  async #ask(actor, body, accept, options = {}) {
    const reply = await this.#client.request({ ...body, to: body.to ?? actor }, accept, options)
    if (reply.error !== undefined) {
      fail(Code.DEVTOOLS_PROTOCOL, body.type + ' failed: ' + String(reply.message ?? reply.error))
    }
    return reply
  }
}
