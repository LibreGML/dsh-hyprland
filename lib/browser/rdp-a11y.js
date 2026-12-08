/**
 * The accessibility tree of the page itself, not of the desktop.
 *
 * `hypr_a11y` reads AT-SPI, which is the desktop's own tree: Firefox publishes
 * a page to it, but a WebKitGTK or a canvas surface is invisible there. This
 * module reads the tree Firefox builds for the page itself, which is the one the
 * browser's own accessibility inspector shows: every role, every name, every
 * state, every action.
 *
 * Measured against Firefox 161.0.1, which shaped this module:
 *
 * - `accessibilityActor` answers `bootstrap` (`{state:{enabled:true}}`), `getTraits`,
 *   `getWalker` and `getSimulator`. `getWalker` REQUIRES `parentAccessible`
 *   ("root" for the page).
 * - The walker answers `children` `getAccessibleFor` `getAncestry` `startAudit`
 *   `highlightAccessible` `unhighlight` `pick` `pickAndFocus` `cancelPick`
 *   `showTabbingOrder` `hideTabbingOrder`.
 * - An accessible node answers `audit` `children` `getRelations` `hydrate`
 *   `snapshot`. `children` must be sent to the NODE, not to the walker: sent to
 *   the walker with a node's actor it answered the document itself (measured:
 *   the same document at every depth), which is why the node is the target here.
 * - `snapshot` answers the whole subtree in one packet, which is why a whole
 *   tree read is one request instead of one per node.
 * - A name is UTF-8 and reads correctly: `提交订单` measured as
 *   `63d0 4ea4 8ba2 5355`. A name that arrived as mojibake was the frame
 *   decoder splitting a three-byte character, which is fixed in `rdp.js`.
 * @module dsh-hyprland/browser/rdp-a11y
 */
import { Code, fail } from '../core/errors.js'

/** How many nodes one walk returns when the caller names nothing. */
export const DEFAULT_MAX_NODES = 2000

/** How deep a walk goes when the caller names nothing. */
export const DEFAULT_DEPTH = 32

/** The accessibility checks `audit` reports. */
export const AUDIT_CHECKS = ['CONTRAST', 'KEYBOARD', 'TEXT_LABEL']

/**
 * One accessible node, as this reader reports it.
 *
 * A name is the readable label, which is what a caller matches a control by: a
 * role alone cannot tell 确定 from 取消.
 */
export function accessibleRow(node) {
  return {
    actor: String(node.actor ?? ''),
    role: String(node.role ?? ''),
    name: node.name === undefined || node.name === null ? '' : String(node.name),
    // The description is the long text a control carries, which is what
    // explains a control whose name is a symbol.
    description: node.description === undefined ? null : String(node.description),
    // A widget's value is what it holds: a text field's text, a slider's
    // position, and an empty value is a real answer for a plain button.
    value: node.value === undefined ? null : String(node.value),
    childCount: Number(node.childCount ?? 0),
    // The states are what a control can do: "enabled", "focused", "checked".
    states: Array.isArray(node.states) ? node.states.map(String) : [],
    actions: Array.isArray(node.actions) ? node.actions.map(String) : [],
    // A node the backend expands through a child target is named, because that
    // is why `children` answers nothing for it.
    useChildTargetToFetchChildren: node.useChildTargetToFetchChildren === true,
    // The selector is what a front end asks for an element by, which is the
    // one field that makes an accessible node clickable in a report.
    cssSelector: node.nodeCssSelector === undefined || node.nodeCssSelector === '' ? null : String(node.nodeCssSelector),
    indexInParent: node.indexInParent === undefined ? null : Number(node.indexInParent),
  }
}

/**
 * One node with its full detail, as `hydrate` and `snapshot` report it.
 *
 * `hydrate` answers the properties, the states, the actions and the attributes
 * of one node; `snapshot` answers a node with its children. Both are merged
 * here, so a caller reads one shape for either.
 * @param {Record<string, any>} node
 */
export function accessibleDetail(node) {
  const row = accessibleRow(node)
  const properties = node.properties ?? {}
  const attributes = node.attributes ?? {}
  return {
    ...row,
    // The keyboard shortcut is what a caller presses, which is a different
    // answer from the name.
    keyboardShortcut: properties.keyboardShortcut === undefined ? null : String(properties.keyboardShortcut),
    // The attributes are the DOM-level facts the accessible node was built
    // from (a tag, a margin, an explicit name), which is where a control's
    // real identity lives.
    attributes: attributes !== null && typeof attributes === 'object' ? { ...attributes } : {},
    domNodeType: properties.domNodeType === undefined ? null : Number(properties.domNodeType),
    children: Array.isArray(node.children) ? node.children.map((child) => accessibleRow(child)) : null,
  }
}

/**
 * One audit answer, as this reader reports it.
 *
 * A check that was not run is `null` and NOT a pass: a contrast of 0 would
 * read as a failing control while the check simply did not run.
 * @param {Record<string, any>} audit
 */
export function auditRow(audit) {
  const checks = {}
  const unavailable = []
  for (const name of AUDIT_CHECKS) {
    const entry = audit?.[name]
    if (entry === undefined || entry === null) {
      checks[name] = null
      unavailable.push(name)
      continue
    }
    checks[name] = {
      // The value is the measurement (a contrast ratio), and the score is what
      // the browser graded it as: AAA is a real verdict, not a number.
      // `Number(null)` is 0, not null: a check whose value the backend did not
      // report read as a measurement of 0, which is a real contrast ratio.
      value: entry.value === undefined || entry.value === null ? null : Number(entry.value),
      score: entry.score === undefined ? null : String(entry.score),
      color: Array.isArray(entry.color) ? entry.color.map(Number) : null,
      backgroundColor: Array.isArray(entry.backgroundColor) ? entry.backgroundColor.map(Number) : null,
      isLargeText: entry.isLargeText === true,
    }
  }
  return { audit: checks, unavailable }
}

/** One relation of a node: what it points at, and what points at it. */
export function relationRows(relations) {
  const rows = []
  for (const relation of Array.isArray(relations) ? relations : []) {
    rows.push({
      type: String(relation.type ?? ''),
      // A related node is reported as its role and name, because an actor
      // alone says nothing about what the relation means.
      targets: (Array.isArray(relation.targets) ? relation.targets : []).map((target) => ({
        actor: String(target.actor ?? ''),
        role: String(target.role ?? ''),
        name: target.name === undefined ? '' : String(target.name),
      })),
    })
  }
  return rows
}

/**
 * The accessibility tree of one target.
 *
 * The tree is read through the walker and its nodes, and `hydrate` is what
 * expands a node's children: without it `children` answered the document
 * itself at every depth (measured), which is a tree that looks like one node.
 */
export class A11yReader {
  #client
  #frame
  #walker = null

  /** @param {{ client: import('./rdp.js').RdpClient, frame: Record<string, any> }} options */
  constructor(options) {
    this.#client = options.client
    this.#frame = options.frame ?? {}
    if (typeof this.#frame.accessibilityActor !== 'string' || this.#frame.accessibilityActor === '') {
      const known = Object.keys(this.#frame).filter((key) => key.endsWith('Actor'))
      fail(Code.NOT_SUPPORTED, 'This target has no accessibilityActor. It has ' + known.join(', ') + '.')
    }
  }

  /** Turn the tree on, which is what makes it build. */
  async bootstrap(options = {}) {
    const reply = await this.#ask(this.#frame.accessibilityActor, { type: 'bootstrap' }, (packet) => packet.state !== undefined || packet.error !== undefined, options)
    return { state: reply.state ?? null, enabled: reply.state?.enabled === true }
  }

  /** The traits this build reports for the accessibility actor. */
  async traits(options = {}) {
    const actor = String(this.#frame.accessibilityActor)
    const reply = await this.#ask(actor, { type: 'getTraits' }, (packet) => packet.traits !== undefined || packet.error !== undefined, options)
    return { traits: reply.traits ?? null }
  }

  /**
   * The walker of the page's accessibility tree.
   *
   * `getWalker` needs `parentAccessible`, and "root" is the page's document:
   * an empty one answers the state instead of a walker.
   */
  async walker(options = {}) {
    if (this.#walker !== null) return this.#walker
    const actor = String(this.#frame.accessibilityActor)
    const reply = await this.#ask(actor, { type: 'getWalker', parentAccessible: options.parentAccessible ?? 'root' }, (packet) => packet.walker !== undefined || packet.error !== undefined, options)
    const walker = String(reply.walker?.actor ?? '')
    if (walker === '') fail(Code.DEVTOOLS_PROTOCOL, 'getWalker answered no walker for "' + String(options.parentAccessible ?? 'root') + '".')
    this.#walker = walker
    return walker
  }

  /**
   * The children of one node.
   *
   * `parent` is "root" for the page's document, or an accessible actor. The
   * request goes to the NODE when one is named: sent to the walker with a
   * node's actor it answered the document itself at every depth.
   */
  async children(parent, options = {}) {
    const wanted = String(parent ?? 'root')
    const walker = await this.walker(options)
    const to = wanted === 'root' ? walker : wanted
    const reply = await this.#ask(to, { type: 'children', parent: wanted }, (packet) => packet.children !== undefined || packet.error !== undefined, options)
    const rows = []
    for (const node of Array.isArray(reply.children) ? reply.children : []) rows.push(accessibleRow(node))
    return { parent: wanted, count: rows.length, children: rows }
  }

  /**
   * One node with its properties, states, actions and attributes.
   *
   * `hydrate` is one request; without it `children` on the node answered the
   * document itself.
   */
  async hydrate(actor, options = {}) {
    const node = String(actor ?? '')
    if (node === '') fail(Code.INVALID_ARGUMENT, 'hydrate needs a node actor from "children".')
    const reply = await this.#ask(node, { type: 'hydrate' }, (packet) => packet.properties !== undefined || packet.error !== undefined, options)
    // The reply carries the PROPERTIES and no role or name (measured: role "",
    // name "" for a button), so the row a caller already read is kept beside
    // them: a hydrate that dropped the name made the node anonymous.
    const known = options.known !== undefined && options.known !== null && typeof options.known === 'object' ? options.known : {}
    return accessibleDetail({ ...known, actor: node, ...reply })
  }

  /**
   * One node with its whole subtree, in one request.
   *
   * This is how a whole tree is read in one round trip: a walk of 40 nodes is
   * 40 requests, and this is one.
   */
  async snapshot(actor, options = {}) {
    const node = String(actor ?? '')
    if (node === '') fail(Code.INVALID_ARGUMENT, 'snapshot needs a node actor from "children".')
    const reply = await this.#ask(node, { type: 'snapshot' }, (packet) => packet.snapshot !== undefined || packet.error !== undefined, options)
    return accessibleDetail(reply.snapshot ?? {})
  }

  /**
   * The accessibility audit of one node.
   *
   * The checks are the browser's own (contrast, keyboard reachability, text
   * label), which is what says a control is unusable by a keyboard.
   */
  async audit(actor, options = {}) {
    const node = String(actor ?? '')
    if (node === '') fail(Code.INVALID_ARGUMENT, 'audit needs a node actor from "children".')
    const reply = await this.#ask(node, { type: 'audit' }, (packet) => packet.audit !== undefined || packet.error !== undefined, { ...options, timeoutMs: Math.max(3000, Number(options.timeoutMs) || 20000) })
    return { actor: node, ...auditRow(reply.audit) }
  }

  /** What one node points at, and what points at it. */
  async relations(actor, options = {}) {
    const node = String(actor ?? '')
    if (node === '') fail(Code.INVALID_ARGUMENT, 'relations needs a node actor from "children".')
    const reply = await this.#ask(node, { type: 'getRelations' }, (packet) => packet.relations !== undefined || packet.error !== undefined, options)
    const rows = relationRows(reply.relations)
    return { actor: node, count: rows.length, relations: rows }
  }

  /** The ancestry of one node, from its parent to the document. */
  async ancestry(actor, options = {}) {
    const node = String(actor ?? '')
    if (node === '') fail(Code.INVALID_ARGUMENT, 'ancestry needs a node actor from "children".')
    const walker = await this.walker(options)
    const reply = await this.#ask(walker, { type: 'getAncestry', id: node }, (packet) => packet.ancestry !== undefined || packet.error !== undefined, options)
    const rows = []
    for (const entry of Array.isArray(reply.ancestry) ? reply.ancestry : []) rows.push(accessibleRow(entry))
    return { actor: node, count: rows.length, ancestry: rows }
  }

  /**
   * Walk the whole tree, breadth first.
   *
   * A walk is bounded by `maxNodes` and `depth`: an expanded tree of a large
   * page is thousands of nodes, and an unbounded walk never finishes. The walk
   * hydrates each expanded node, because a node that is not hydrated answers
   * its children as itself on this build.
   */
  async tree(options = {}) {
    const maxNodes = Math.max(1, Math.min(20000, Number(options.maxNodes) || DEFAULT_MAX_NODES))
    const maxDepth = Math.max(1, Math.min(64, Number(options.depth) || DEFAULT_DEPTH))
    const rows = []
    let truncated = false
    const visit = async (parent, depth) => {
      if (depth > maxDepth) return
      const children = await this.children(parent, options)
      for (const child of children.children) {
        if (rows.length >= maxNodes) {
          truncated = true
          return
        }
        rows.push({ ...child, depth })
        if (child.childCount > 0 && child.useChildTargetToFetchChildren === false && child.actor !== '') {
          // The node is hydrated before it is expanded: a node that was not
          // hydrated answered its children as the document itself.
          await this.hydrate(child.actor, { ...options, known: child }).catch(() => null)
          await visit(child.actor, depth + 1)
        }
      }
    }
    await visit('root', 0)
    return {
      count: rows.length,
      truncated,
      maxNodes,
      depth: maxDepth,
      nodes: rows,
      // The roles are tallied, because "how many buttons" is the question a
      // caller asks of a tree, not a list it walks again.
      roles: rows.reduce((tally, row) => {
        tally[row.role] = (tally[row.role] ?? 0) + 1
        return tally
      }, {}),
    }
  }

  /**
   * The controls a caller can act on: the ones that carry a name and a role
   * that takes an action, which is what a "click 确定" step needs.
   */
  async controls(options = {}) {
    const tree = await this.tree(options)
    const wanted = ['button', 'link', 'checkbox', 'radio', 'menuitem', 'tab', 'combobox', 'textbox', 'switch']
    const controls = tree.nodes.filter((node) => wanted.includes(node.role) && node.name !== '')
    return { count: controls.length, total: tree.count, truncated: tree.truncated, controls }
  }

  /** One request to an actor, for a reader that builds on this one. */
  async askActor(to, body, accept, options = {}) {
    return this.#ask(to, body, accept, options)
  }

  /** One request to an actor, with the refusal turned into a stable code. */
  async #ask(to, body, accept, options = {}) {
    const reply = await this.#client.request({ ...body, to: body.to ?? to }, accept, {
      timeoutMs: Math.max(500, Number(options.timeoutMs) || 15000),
      signal: options.signal,
    })
    if (reply.error !== undefined) fail(Code.DEVTOOLS_PROTOCOL, body.type + ' failed: ' + String(reply.message ?? reply.error))
    return reply
  }
}

/**
 * The interactive side of the accessibility walker: pick a node with the
 * pointer, highlight it, and show the tabbing order.
 *
 * These are the reads that answer "which control is this" on a page whose text
 * tree does not identify it: a pick returns the geometry of what is under the
 * pointer, and a highlight draws it for a person to see.
 *
 * Measured against Firefox 161.0.1: every one of them answered.
 */
export class A11yPicker {
  #reader

  /** @param {{ reader: A11yReader }} options */
  constructor(options) {
    this.#reader = options.reader
    if (this.#reader === null || this.#reader === undefined) fail(Code.INVALID_ARGUMENT, 'A picker needs an accessibility reader.')
  }

  /** Start the accessibility audit of the page, which fills the audit cache. */
  async startAudit(options = {}) {
    const walker = await this.#reader.walker(options)
    await this.#ask(walker, { type: 'startAudit' }, (packet) => packet.error !== undefined || (packet.from === walker && packet.type === undefined), options)
    return { started: true }
  }

  /**
   * The accessible node for one node.
   *
   * The reply is the audit of that node, which is what says whether it is
   * usable by a keyboard: a control without a name and without a role is a
   * control a screen reader cannot announce.
   */
  async accessibleFor(node, options = {}) {
    const walker = await this.#reader.walker(options)
    const wanted = String(node ?? '')
    if (wanted === '') fail(Code.INVALID_ARGUMENT, 'accessibleFor needs a node actor.')
    const reply = await this.#ask(walker, { type: 'getAccessibleFor', node: wanted }, (packet) => packet.audit !== undefined || packet.error !== undefined, { ...options, timeoutMs: Math.max(3000, Number(options.timeoutMs) || 20000) })
    return { node: wanted, ...auditRow(reply.audit) }
  }

  /** Highlight one accessible node, which draws its box on the page. */
  async highlight(accessible, options = {}) {
    const walker = await this.#reader.walker(options)
    const wanted = String(accessible ?? '')
    if (wanted === '') fail(Code.INVALID_ARGUMENT, 'highlight needs an accessible actor from "children".')
    const reply = await this.#ask(walker, { type: 'highlightAccessible', accessible: wanted }, (packet) => packet.error !== undefined || (packet.from === walker && packet.type === undefined), options)
    return { accessible: wanted, highlighted: reply.error === undefined, progress: reply.progress ?? null }
  }

  /** Remove the highlight a highlight drew. */
  async unhighlight(options = {}) {
    const walker = await this.#reader.walker(options)
    await this.#ask(walker, { type: 'unhighlight' }, (packet) => packet.error !== undefined || (packet.from === walker && packet.type === undefined), options)
    return { highlighted: false }
  }

  /**
   * Pick the node under the pointer.
   *
   * The answer is the geometry and the role of what is under the pointer,
   * which is what a caller reads to identify a control it cannot name.
   */
  async pick(options = {}) {
    const walker = await this.#reader.walker(options)
    const reply = await this.#ask(walker, { type: 'pick' }, (packet) => packet.error !== undefined || packet.data !== undefined || packet.type === undefined, { ...options, timeoutMs: Math.max(5000, Number(options.timeoutMs) || 60000) })
    if (reply.error !== undefined) {
      if (String(reply.message ?? '').includes('No node') || String(reply.message ?? '').includes('picker')) {
        return { picked: false, reason: String(reply.message ?? '').slice(0, 200) }
      }
      fail(Code.DEVTOOLS_PROTOCOL, 'pick failed: ' + String(reply.message ?? reply.error))
    }
    const data = reply.data?.options ?? reply.data ?? null
    return {
      picked: data !== null,
      x: data?.x === undefined ? null : Number(data.x),
      y: data?.y === undefined ? null : Number(data.y),
      width: data?.w === undefined ? null : Number(data.w),
      height: data?.h === undefined ? null : Number(data.h),
      name: data?.name === undefined ? null : String(data.name),
      role: data?.role === undefined ? null : String(data.role),
      // The audit of the picked node is carried with it, which is the same
      // answer a caller would get from a second read.
      audit: data?.audit === undefined ? null : auditRow(data.audit),
    }
  }

  /** Cancel a pick that is waiting for the pointer. */
  async cancelPick(options = {}) {
    const walker = await this.#reader.walker(options)
    const reply = await this.#ask(walker, { type: 'cancelPick' }, (packet) => packet.error !== undefined || packet.value !== undefined || (packet.from === walker && packet.type === undefined), options)
    return { cancelled: reply.value !== false }
  }

  /**
   * Show or hide the tabbing order of the page.
   *
   * The order is the answer to "where does the keyboard go next", which is
   * what a keyboard-only walk of a page needs.
   */
  async tabbingOrder(shown, options = {}) {
    const walker = await this.#reader.walker(options)
    // `hideTabbingOrder` takes no argument and answers an empty packet, while
    // `showTabbingOrder` answered "undefined passed where a value is required"
    // for an empty packet and for `{options:{visible:true}}` (measured on 161),
    // so showing the order is reported as unsupported instead of as a hide.
    const type = shown === false ? 'hideTabbingOrder' : 'showTabbingOrder'
    const body = { to: walker, type }
    if (shown !== false) {
      try {
        await this.#ask(walker, body, (packet) => packet.error !== undefined || (packet.from === walker && packet.type === undefined), options)
        return { tabbingOrder: true }
      } catch (error) {
        if (String(error?.message ?? '').includes('undefined passed') === false) throw error
        return {
          tabbingOrder: false,
          unsupported: true,
          reason: 'This build answers "undefined passed where a value is required" for showTabbingOrder (measured on 161); hideTabbingOrder works.',
        }
      }
    }
    await this.#ask(walker, body, (packet) => packet.error !== undefined || (packet.from === walker && packet.type === undefined), options)
    return { tabbingOrder: false }
  }

  async #ask(to, body, accept, options = {}) {
    return this.#reader.askActor(to, body, accept, options)
  }
}

/**
 * The listener control of the console.
 *
 * `startListeners` is how a caller subscribes to the console explicitly: the
 * same messages the resource subscription delivers, chosen by type.
 * Measured on 161: `NetworkActivity` was removed from it ("use the Watcher
 * actor's watchResources"), and the two remaining types answer an empty packet.
 */
export class ConsoleListener {
  #client
  #consoleActor

  constructor(options) {
    this.#client = options.client
    this.#consoleActor = String(options.consoleActor ?? '')
    if (this.#consoleActor === '') fail(Code.INVALID_ARGUMENT, 'A console listener needs the consoleActor of a target.')
  }

  /** Start listening to the named types. */
  async start(listeners, options = {}) {
    const types = Array.isArray(listeners) && listeners.length > 0 ? listeners.map(String) : ['PageError', 'ConsoleAPI']
    for (const name of types) {
      // `NetworkActivity` is refused by this build, and saying so is better
      // than a listener that silently receives nothing.
      if (name === 'NetworkActivity') {
        fail(Code.INVALID_ARGUMENT, 'NetworkActivity is no longer a console listener on this build: read the network through "network" instead.')
      }
      if (!['PageError', 'ConsoleAPI'].includes(name)) {
        fail(Code.INVALID_ARGUMENT, 'A console listener is PageError or ConsoleAPI; "' + name + '" is not one.')
      }
    }
    const reply = await this.#client.request({ to: this.#consoleActor, type: 'startListeners', listeners: types }, (packet) => packet.error !== undefined || (packet.from === this.#consoleActor && packet.type === undefined), { timeoutMs: 10000, signal: options.signal })
    if (reply.error !== undefined) fail(Code.DEVTOOLS_PROTOCOL, 'startListeners failed: ' + String(reply.message ?? reply.error))
    return { listening: types, count: types.length }
  }

  /** Stop listening to the named types. */
  async stop(listeners, options = {}) {
    const types = Array.isArray(listeners) && listeners.length > 0 ? listeners.map(String) : ['PageError', 'ConsoleAPI']
    const reply = await this.#client.request({ to: this.#consoleActor, type: 'stopListeners', listeners: types }, (packet) => packet.error !== undefined || (packet.from === this.#consoleActor && packet.type === undefined), { timeoutMs: 10000, signal: options.signal })
    if (reply.error !== undefined) fail(Code.DEVTOOLS_PROTOCOL, 'stopListeners failed: ' + String(reply.message ?? reply.error))
    return { listening: [], stopped: types }
  }
}
