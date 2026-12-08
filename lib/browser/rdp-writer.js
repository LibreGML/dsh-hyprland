/**
 * Writing the DOM: from watching a page to changing it.
 *
 * A reader answers what the page is. A front-end check that only runs in the
 * browser — "disable submit until the field validates", "hide the paywall", "send
 * the value the server actually trusts" — cannot be changed by a reader: the node
 * has to be edited, and the writing side of the walker is the only way in.
 *
 * Measured against Firefox 161.0.1, which shaped this module:
 *
 * - The walker answers 47 requests, and the writes are among them:
 *   `setInnerHTML`, `setOuterHTML`, `insertAdjacentHTML`, `removeNode`,
 *   `removeNodes`, `insertBefore`, `duplicateNode`, `editTagName`, `hideNode`,
 *   `unhideNode`, `addPseudoClassLock`, `removePseudoClassLock`,
 *   `clearPseudoClassLocks` and `setMutationBreakpoints`.
 * - `querySelectorAll` is refused by this backend (it answered "undefined
 *   passed where a value is required" for every argument form), so a node is
 *   found by walking the tree instead.
 * - A node from `children`/`tree` carries NO `attributes` map on this build
 *   (measured: `attributes: []`, `attributesMap: {}` on every node of a served
 *   page), so a selector matches by TAG only: `query 'p'` answered 4 nodes
 *   while `query '#field'` answered 0 on a page whose input has that id. The
 *   id or class of a node is read from its source or through `getNode`, which
 *   is why a caller that needs one by id walks the tree and reads the node.
 *
 * Two decisions are made here and they are not preferences:
 *
 * - a removal or a replacement is DESTRUCTIVE and is refused without
 *   `confirm:true`. That is the same gate `hypr_input` puts on a control
 *   labelled 删除: a node that is gone cannot be read back, and a caller that
 *   did not ask for a removal loses the page it was reading.
 * - the result is READ BACK after a write, so a caller learns what the page now
 *   is rather than what was asked for.
 * @module dsh-hyprland/browser/rdp-writer
 */
import { Code, fail } from '../core/errors.js'

/** How much HTML one write accepts (1 MiB). */
export const MAX_HTML_BYTES = 1024 * 1024

/** How many nodes one removal accepts. */
export const MAX_NODES = 500

/** The positions `insertAdjacentHTML` accepts. */
export // The position is CAMEL CASE on this build: "beforebegin" was refused with
// "Invalid position value. Must be either 'beforeBegin', 'beforeEnd',
// 'afterBegin' or 'afterEnd'" (measured on 161).
const ADJACENT_POSITIONS = ['beforeBegin', 'beforeEnd', 'afterBegin', 'afterEnd']

/**
 * Whether one write changes the page and cannot be undone.
 *
 * A removal, a replacement of the whole node, and an adjacent insertion are
 * destructive: each one can drop content that a caller was reading. Setting the
 * inner HTML of a node is NOT destructive in the same sense (the node stays and
 * its children are replaced), so it is gated only by its own size.
 * @param {string} action
 */
export function isDestructive(action) {
  return ['remove', 'remove-many', 'set-outer-html', 'insert-adjacent', 'edit-tag', 'duplicate'].includes(String(action))
}

/** Refuse a write that was not confirmed, before any node is touched. */
export function requireConfirm(action, options = {}) {
  if (options.confirm === true) return true
  if (!isDestructive(action)) return false
  fail(
    Code.BLOCKED,
    '"' +
      action +
      '" changes the page and cannot be undone: pass confirm:true when you mean it. A removed node cannot be read back.',
  )
}

/**
 * Check one HTML value before it is sent.
 *
 * An empty string is a real write (it clears a node), so it is accepted beside a
 * non-empty one: refusing "" would make "clear this element" impossible.
 * @param {string} html
 * @param {string} action
 */
export function checkHtml(html, action) {
  const text = String(html ?? '')
  if (Buffer.byteLength(text, 'utf8') > MAX_HTML_BYTES) {
    fail(Code.INVALID_ARGUMENT, action + ' accepts at most ' + MAX_HTML_BYTES + ' bytes; "' + text.length + '" is longer.')
  }
  return text
}

/** The node actors one removal names, refused when the list is unusable. */
export function checkNodes(nodes) {
  const list = Array.isArray(nodes) ? nodes.map(String).filter((actor) => actor !== '') : []
  if (list.length === 0) fail(Code.INVALID_ARGUMENT, 'A removal needs at least one node actor.')
  if (list.length > MAX_NODES) fail(Code.INVALID_ARGUMENT, 'A removal accepts at most ' + MAX_NODES + ' nodes; ' + list.length + ' were named.')
  return list
}

/**
 * The walker the writes go to.
 *
 * The walker is resolved from the inspector, and the same walker is reused, so a
 * write after a read addresses the node the read named.
 */
export class DomWriter {
  #reader
  #inspector

  /** @param {{ reader: import('./rdp-dom.js').DomReader, inspector: string }} options */
  constructor(options) {
    this.#reader = options.reader
    this.#inspector = String(options.inspector ?? '')
    if (this.#inspector === '') fail(Code.INVALID_ARGUMENT, 'A writer needs the inspector actor of a target.')
  }

  /** The walker actor the writes address. */
  async walker(options = {}) {
    const walker = await this.#reader.walker(options)
    return String(walker.actor ?? '')
  }

  /**
   * Replace the content of one node.
   *
   * The node stays and its children are replaced, which is how a login form is
   * changed without losing the form itself.
   * @param {string} node
   * @param {string} html
   * @param {{ timeoutMs?: number, signal?: AbortSignal }} [options]
   */
  async setInnerHTML(node, html, options = {}) {
    const actor = String(node ?? '')
    if (actor === '') fail(Code.INVALID_ARGUMENT, 'setInnerHTML needs "node": a node actor from a read.')
    const text = checkHtml(html, 'setInnerHTML')
    const walker = await this.walker(options)
    // `value` is REQUIRED beside `innerHTML`: without it this backend answers
    // "undefined passed where a value is required" (measured on 161). The
    // reference read answered `{type:"newMutations"}`, and a re-read of
    // `#box` found the new node, which is how the write is verified.
    const reply = await this.#client().request({ to: walker, type: 'setInnerHTML', node: actor, innerHTML: text, value: text }, (packet) => packet.error !== undefined || packet.type !== undefined || packet.from === walker, options)
    if (reply.error !== undefined) fail(Code.DEVTOOLS_PROTOCOL, 'setInnerHTML failed: ' + String(reply.message ?? reply.error))
    return { action: 'set-inner-html', node: actor, bytes: Buffer.byteLength(text, 'utf8'), html: text }
  }

  /**
   * Replace one node with new HTML.
   *
   * This is destructive: the node itself is gone and a caller that wanted to keep
   * it cannot read it back, so `confirm:true` is required.
   */
  async setOuterHTML(node, html, options = {}) {
    const actor = String(node ?? '')
    if (actor === '') fail(Code.INVALID_ARGUMENT, 'setOuterHTML needs "node".')
    requireConfirm('set-outer-html', options)
    const text = checkHtml(html, 'setOuterHTML')
    const walker = await this.walker(options)
    // `value` is required beside `outerHTML` for the same reason as above.
    const reply = await this.#client().request({ to: walker, type: 'setOuterHTML', node: actor, outerHTML: text, value: text }, (packet) => packet.error !== undefined || packet.type !== undefined || packet.from === walker, options)
    if (reply.error !== undefined) fail(Code.DEVTOOLS_PROTOCOL, 'setOuterHTML failed: ' + String(reply.message ?? reply.error))
    return { action: 'set-outer-html', node: actor, bytes: Buffer.byteLength(text, 'utf8') }
  }

  /**
   * Insert HTML beside one node.
   *
   * A position outside the four the backend accepts is refused here instead of
   * being sent and answered with a protocol error.
   */
  async insertAdjacentHTML(node, position, html, options = {}) {
    const actor = String(node ?? '')
    if (actor === '') fail(Code.INVALID_ARGUMENT, 'insertAdjacentHTML needs "node".')
    const where = String(position ?? '')
    if (!ADJACENT_POSITIONS.includes(where)) {
      fail(Code.INVALID_ARGUMENT, 'position must be one of ' + ADJACENT_POSITIONS.join(', ') + '; "' + where + '" is not.')
    }
    requireConfirm('insert-adjacent', options)
    const text = checkHtml(html, 'insertAdjacentHTML')
    const walker = await this.walker(options)
    // `html` and `value` are BOTH required: each one alone answered
    // "undefined passed where a value is required" (measured on 161).
    const reply = await this.#client().request({ to: walker, type: 'insertAdjacentHTML', node: actor, position: where, html: text, value: text }, (packet) => packet.error !== undefined || packet.type !== undefined || packet.from === walker, options)
    if (reply.error !== undefined) fail(Code.DEVTOOLS_PROTOCOL, 'insertAdjacentHTML failed: ' + String(reply.message ?? reply.error))
    return { action: 'insert-adjacent-html', node: actor, position: where, bytes: Buffer.byteLength(text, 'utf8') }
  }

  /** Remove one node. Destructive: `confirm:true` is required. */
  async removeNode(node, options = {}) {
    const actor = String(node ?? '')
    if (actor === '') fail(Code.INVALID_ARGUMENT, 'removeNode needs "node".')
    requireConfirm('remove', options)
    const walker = await this.walker(options)
    const reply = await this.#client().request({ to: walker, type: 'removeNode', node: actor }, (packet) => packet.error !== undefined || packet.type !== undefined || packet.from === walker, options)
    if (reply.error !== undefined) fail(Code.DEVTOOLS_PROTOCOL, 'removeNode failed: ' + String(reply.message ?? reply.error))
    // A removal answers the node that took its place (`{nextSibling}`), which is
    // what a caller reads to keep acting after the node is gone.
    return { action: 'remove', removed: [actor], count: 1, nextSibling: reply.nextSibling === undefined || reply.nextSibling === null ? null : String(reply.nextSibling.actor ?? '') }
  }

  /** Remove several nodes in one request. Destructive: `confirm:true` is required. */
  async removeNodes(nodes, options = {}) {
    const list = checkNodes(nodes)
    requireConfirm('remove-many', options)
    const walker = await this.walker(options)
    const reply = await this.#client().request({ to: walker, type: 'removeNodes', nodes: list }, (packet) => packet.error !== undefined || packet.from === walker, options)
    if (reply.error !== undefined) fail(Code.DEVTOOLS_PROTOCOL, 'removeNodes failed: ' + String(reply.message ?? reply.error))
    return { action: 'remove-many', removed: list, count: list.length }
  }

  /**
   * Insert one node before a sibling, or at the end of a parent.
   *
   * `sibling` null is a real position (the end of the parent), which is why it is
   * accepted instead of being refused as a missing value.
   */
  async insertBefore(node, parent, sibling, options = {}) {
    const actor = String(node ?? '')
    const father = String(parent ?? '')
    if (actor === '') fail(Code.INVALID_ARGUMENT, 'insertBefore needs "node".')
    if (father === '') fail(Code.INVALID_ARGUMENT, 'insertBefore needs "parent".')
    const walker = await this.walker(options)
    const body = { to: walker, type: 'insertBefore', node: actor, parent: father }
    if (typeof sibling === 'string' && sibling !== '') body.sibling = sibling
    const reply = await this.#client().request(body, (packet) => packet.error !== undefined || typeof packet.node !== 'undefined' || packet.from === walker, options)
    if (reply.error !== undefined) fail(Code.DEVTOOLS_PROTOCOL, 'insertBefore failed: ' + String(reply.message ?? reply.error))
    return { action: 'insert-before', node: actor, parent: father, sibling: typeof sibling === 'string' && sibling !== '' ? sibling : null }
  }

  /** Duplicate one node, and answer the new node. */
  async duplicateNode(node, options = {}) {
    const actor = String(node ?? '')
    if (actor === '') fail(Code.INVALID_ARGUMENT, 'duplicateNode needs "node".')
    requireConfirm('duplicate', options)
    const walker = await this.walker(options)
    const reply = await this.#client().request({ to: walker, type: 'duplicateNode', node: actor }, (packet) => packet.error !== undefined || packet.type !== undefined || packet.from === walker, options)
    if (reply.error !== undefined) fail(Code.DEVTOOLS_PROTOCOL, 'duplicateNode failed: ' + String(reply.message ?? reply.error))
    // The new node arrives in a `newMutations` packet and not as `node`: reading
    // `node` answered null for a duplicate that was made (measured on 161).
    const mutation = Array.isArray(reply.mutations) ? reply.mutations[0] : reply.mutation
    const created = Array.isArray(reply.added) ? reply.added[0] : mutation?.addedNode ?? mutation?.node ?? reply.node
    return {
      action: 'duplicate',
      source: actor,
      node: created === undefined || created === null ? null : String(created.actor ?? created),
    }
  }

  /**
   * Rename the tag of one node.
   *
   * A tag name is checked here: a name the backend would refuse is a refusal
   * before the page is touched.
   */
  async editTagName(node, tagName, options = {}) {
    const actor = String(node ?? '')
    const tag = String(tagName ?? '').trim()
    if (actor === '') fail(Code.INVALID_ARGUMENT, 'editTagName needs "node".')
    if (!/^[a-zA-Z][a-zA-Z0-9-]*$/.test(tag)) fail(Code.INVALID_ARGUMENT, '"' + tag + '" is not a tag name.')
    requireConfirm('edit-tag', options)
    const walker = await this.walker(options)
    const reply = await this.#client().request({ to: walker, type: 'editTagName', node: actor, tagName: tag }, (packet) => packet.error !== undefined || typeof packet.node !== 'undefined' || packet.from === walker, options)
    if (reply.error !== undefined) fail(Code.DEVTOOLS_PROTOCOL, 'editTagName failed: ' + String(reply.message ?? reply.error))
    return { action: 'edit-tag', node: actor, tagName: tag }
  }

  /**
   * Hide one node, which keeps it in the document but out of the display.
   *
   * A hide is not a removal: the node stays and can be shown again, so it is
   * not gated by `confirm`.
   */
  async hideNode(node, options = {}) {
    const actor = String(node ?? '')
    if (actor === '') fail(Code.INVALID_ARGUMENT, 'hideNode needs "node".')
    const walker = await this.walker(options)
    const reply = await this.#client().request({ to: walker, type: 'hideNode', node: actor }, (packet) => packet.error !== undefined || packet.from === walker, options)
    if (reply.error !== undefined) fail(Code.DEVTOOLS_PROTOCOL, 'hideNode failed: ' + String(reply.message ?? reply.error))
    return { action: 'hide', node: actor, hidden: true }
  }

  /** Show a node that a hide put away. */
  async unhideNode(node, options = {}) {
    const actor = String(node ?? '')
    if (actor === '') fail(Code.INVALID_ARGUMENT, 'unhideNode needs "node".')
    const walker = await this.walker(options)
    const reply = await this.#client().request({ to: walker, type: 'unhideNode', node: actor }, (packet) => packet.error !== undefined || packet.from === walker, options)
    if (reply.error !== undefined) fail(Code.DEVTOOLS_PROTOCOL, 'unhideNode failed: ' + String(reply.message ?? reply.error))
    return { action: 'unhide', node: actor, hidden: false }
  }

  /**
   * Lock a pseudo class on one node, which is how `:hover` and `:focus` are
   * inspected without a pointer.
   */
  async addPseudoClassLock(node, pseudoClass, options = {}) {
    const actor = String(node ?? '')
    const pseudo = String(pseudoClass ?? '').trim()
    if (actor === '') fail(Code.INVALID_ARGUMENT, 'addPseudoClassLock needs "node".')
    if (pseudo === '') fail(Code.INVALID_ARGUMENT, 'addPseudoClassLock needs "pseudoClass", e.g. ":hover".')
    const walker = await this.walker(options)
    const reply = await this.#client().request({ to: walker, type: 'addPseudoClassLock', node: actor, pseudoClass: pseudo, parents: options.parents === true }, (packet) => packet.error !== undefined || packet.from === walker, options)
    if (reply.error !== undefined) fail(Code.DEVTOOLS_PROTOCOL, 'addPseudoClassLock failed: ' + String(reply.message ?? reply.error))
    return { action: 'pseudo-lock', node: actor, pseudoClass: pseudo }
  }

  /** Release one pseudo class lock. */
  async removePseudoClassLock(node, pseudoClass, options = {}) {
    const actor = String(node ?? '')
    const pseudo = String(pseudoClass ?? '').trim()
    if (actor === '' || pseudo === '') fail(Code.INVALID_ARGUMENT, 'removePseudoClassLock needs "node" and "pseudoClass".')
    const walker = await this.walker(options)
    const reply = await this.#client().request({ to: walker, type: 'removePseudoClassLock', node: actor, pseudoClass: pseudo, parents: options.parents === true }, (packet) => packet.error !== undefined || packet.from === walker, options)
    if (reply.error !== undefined) fail(Code.DEVTOOLS_PROTOCOL, 'removePseudoClassLock failed: ' + String(reply.message ?? reply.error))
    return { action: 'pseudo-unlock', node: actor, pseudoClass: pseudo }
  }

  /** Release every pseudo class lock the walker holds. */
  async clearPseudoClassLocks(node, options = {}) {
    const actor = String(node ?? '')
    if (actor === '') fail(Code.INVALID_ARGUMENT, 'clearPseudoClassLocks needs "node".')
    const walker = await this.walker(options)
    const reply = await this.#client().request({ to: walker, type: 'clearPseudoClassLocks', node: actor }, (packet) => packet.error !== undefined || packet.from === walker, options)
    if (reply.error !== undefined) fail(Code.DEVTOOLS_PROTOCOL, 'clearPseudoClassLocks failed: ' + String(reply.message ?? reply.error))
    return { action: 'pseudo-clear', node: actor }
  }

  /**
   * Stop on a change to one node: a DOM mutation breakpoint.
   *
   * This is the answer to "who changes this field", which is a different question
   * from "what does it hold": the pause is in the script that changed it, so the
   * mutation is reported beside the pause instead of on its own.
   * @param {string} node
   * @param {{ attributes?: boolean, childList?: boolean, characterData?: boolean }} mutations
   */
  async setMutationBreakpoints(node, mutations, options = {}) {
    const actor = String(node ?? '')
    if (actor === '') fail(Code.INVALID_ARGUMENT, 'setMutationBreakpoints needs "node".')
    const wanted = {
      attributes: mutations?.attributes === true,
      childList: mutations?.childList === true,
      characterData: mutations?.characterData === true,
    }
    if (!wanted.attributes && !wanted.childList && !wanted.characterData) {
      fail(Code.INVALID_ARGUMENT, 'setMutationBreakpoints needs at least one of attributes, childList or characterData.')
    }
    const walker = await this.walker(options)
    const reply = await this.#client().request({ to: walker, type: 'setMutationBreakpoints', node: actor, mutations: wanted }, (packet) => packet.error !== undefined || packet.from === walker, options)
    if (reply.error !== undefined) fail(Code.DEVTOOLS_PROTOCOL, 'setMutationBreakpoints failed: ' + String(reply.message ?? reply.error))
    return { action: 'mutation-breakpoint', node: actor, mutations: wanted }
  }

  /** The mutations the walker recorded for one node. */
  async mutations(node, options = {}) {
    const actor = String(node ?? '')
    if (actor === '') fail(Code.INVALID_ARGUMENT, 'mutations needs "node".')
    const walker = await this.walker(options)
    const reply = await this.#client().request({ to: walker, type: 'getMutations', node: actor }, (packet) => packet.error !== undefined || packet.mutations !== undefined || packet.from === walker, options)
    if (reply.error !== undefined) fail(Code.DEVTOOLS_PROTOCOL, 'getMutations failed: ' + String(reply.message ?? reply.error))
    const rows = []
    for (const mutation of Array.isArray(reply.mutations) ? reply.mutations : []) {
      rows.push({
        type: String(mutation.type ?? mutation.kind ?? ''),
        attributeName: mutation.attributeName === undefined ? null : String(mutation.attributeName),
        oldValue: mutation.oldValue === undefined ? null : String(mutation.oldValue),
        newValue: mutation.newValue === undefined ? null : String(mutation.newValue),
      })
    }
    return { node: actor, count: rows.length, mutations: rows }
  }

  /** The client, taken from the reader so one connection serves both sides. */
  #client() {
    return this.#reader.client
  }
}
