/**
 * The remaining reads of one target: the font list, the manifest, the
 * accessibility simulator, the animation players and a selector query.
 *
 * Each of these is a request this plugin never made, and each one was measured
 * before it was written here:
 *
 * - `pageStyle.getAllUsedFontFaces` answers the fonts a page really renders
 *   (`{fontFaces:[{name, CSSFamilyName, URI, format, ...}]}`), which is what a
 *   fingerprint reads. `getUsedFontFaces` is refused on this build (it answered
 *   "contentDocument is null"), so only the "all" form is offered.
 * - `manifestActor.fetchCanonicalManifest` answers `{manifest:null}` for a page
 *   without one, which is a real answer and not a refusal.
 * - `accessibilityActor.getSimulator` answers a simulator actor whose `simulate`
 *   takes `{options:{types:[...]}}`; without `types` it answered
 *   "can't access property length, options.types is undefined".
 * - `animationsActor.setWalkerActor` answers an empty packet (accepted), and
 *   `getAnimationPlayersForNode` needs the DOM `nodeActor`, not a walker.
 * - `walker.documentElement` answers the root element, and `querySelector`
 *   takes `{selector}` and answers an empty packet on acceptance.
 * - `threadActor.reconfigure` and `inspectorActor.supportsHighlighters` answer
 *   an empty packet and `{value:true}`.
 * @module dsh-hyprland/browser/rdp-extra
 */
import { Code, fail } from '../core/errors.js'

/** The checks the accessibility simulator accepts. */
export const SIMULATE_TYPES = ['CONTRAST', 'TEXT_LABEL', 'KEYBOARD']

/**
 * One font face, as the page renders it.
 *
 * A font is what makes two browsers distinguishable, so the list is reported as
 * the page really renders it, not as the profile lists it.
 */
export function fontFaceRow(face) {
  return {
    name: String(face.name ?? ''),
    cssFamilyName: String(face.CSSFamilyName ?? face.name ?? ''),
    // A generic family (serif, monospace) and a URI are different answers: a
    // page font and a system font are the same name and not the same fingerprint.
    cssGeneric: face.CSSGeneric === undefined || face.CSSGeneric === null ? null : String(face.CSSGeneric),
    uri: face.URI === undefined || face.URI === '' ? null : String(face.URI),
    format: face.format === undefined || face.format === '' ? null : String(face.format),
    version: face.version === undefined || face.version === '' ? null : String(face.version),
    // A local source is a font installed on this machine, which is what a
    // fingerprint asks for and a web font does not answer.
    localName: face.localName === undefined || face.localName === '' ? null : String(face.localName),
  }
}

/**
 * One simulated accessibility result.
 *
 * The simulator answers `{value:false}` when no violation was found, so a
 * `false` value is a PASS and not an empty answer: reading it as "no result"
 * inverts the verdict.
 * @param {Record<string, any>} reply
 * @param {string[]} wanted the checks that were asked for
 */
export function simulateRow(reply, wanted) {
  const checked = Array.isArray(wanted) && wanted.length > 0 ? wanted.map(String) : []
  return {
    checks: checked,
    // No violation is the answer, which is why `violation` is false rather
    // than null: a check that ran and passed is not a check that did not run.
    violation: reply?.value === true,
    passed: reply?.value !== true,
  }
}

/**
 * A resolved URL, and a CSS compatibility answer.
 *
 * Both are answers this plugin read nothing of before, and both were measured on
 * Firefox 161 before they were written here.
 * @param {string} value
 */
export function resolvedUrlRow(value) {
  return { url: String(value ?? '') }
}

/**
 * The compatibility traits of one declaration block.
 *
 * The traits say which browsers the backend has data for, which is what a caller
 * reads to know if a compatibility check can answer at all.
 * @param {Record<string, any>} traits
 */
export function compatibilityRow(traits) {
  const known = traits !== null && typeof traits === 'object' ? traits : {}
  return {
    // A trait is a boolean per feature: `true` means the backend holds data.
    traits: { ...known },
    // The names are what a caller iterates: a map alone cannot be listed.
    features: Object.keys(known),
    count: Object.keys(known).length,
  }
}

/**
 * The extra reads of one target.
 *
 * Every read here works without a pause, so the reader is built from the frame.
 */
export class ExtraReader {
  #client
  #frame
  #inspector
  #pageStyle = null
  #walker = null

  /** @param {{ client: import('./rdp.js').RdpClient, frame: Record<string, any> }} options */
  constructor(options) {
    this.#client = options.client
    this.#frame = options.frame ?? {}
    this.#inspector = String(this.#frame.inspectorActor ?? '')
    if (this.#inspector === '') fail(Code.INVALID_ARGUMENT, 'An extra reader needs the inspector actor of a target.')
  }

  /**
   * The DOM walker of the target.
   *
   * It is resolved here, because every node this module reads is the walker's:
   * a caller that had to bring its own walker could bring another tab's.
   */
  async walkerActor(options = {}) {
    if (this.#walker !== null) return this.#walker
    const reply = await this.#ask(this.#inspector, { type: 'getWalker' }, (packet) => packet.walker !== undefined || packet.error !== undefined, options)
    const actor = String(reply.walker?.actor ?? '')
    if (actor === '') fail(Code.DEVTOOLS_PROTOCOL, 'getWalker answered no walker.')
    this.#walker = actor
    return actor
  }

  /** The page style actor, resolved once because it owns the style reads. */
  async pageStyle(options = {}) {
    if (this.#pageStyle !== null) return this.#pageStyle
    const reply = await this.#ask(this.#inspector, { type: 'getPageStyle' }, (packet) => packet.pageStyle !== undefined || packet.error !== undefined, options)
    const actor = String(reply.pageStyle?.actor ?? '')
    if (actor === '') fail(Code.DEVTOOLS_PROTOCOL, 'getPageStyle answered no page style actor.')
    this.#pageStyle = actor
    return actor
  }

  /**
   * Every font the page renders.
   *
   * A font list is what a fingerprint reads: the installed fonts of a machine
   * are a stronger identifier than its user agent.
   */
  async fonts(node, options = {}) {
    const actor = await this.pageStyle(options)
    const body = { to: actor, type: 'getAllUsedFontFaces' }
    if (typeof node === 'string' && node !== '') body.node = node
    const reply = await this.#ask(actor, body, (packet) => packet.fontFaces !== undefined || packet.error !== undefined, { ...options, timeoutMs: Math.max(3000, Number(options.timeoutMs) || 20000) })
    const rows = []
    for (const face of Array.isArray(reply.fontFaces) ? reply.fontFaces : []) rows.push(fontFaceRow(face))
    return {
      count: rows.length,
      // The local fonts are the ones installed on this machine, which is the
      // set a fingerprint compares across two visits.
      local: rows.filter((row) => row.localName !== null).length,
      web: rows.filter((row) => row.uri !== null).length,
      fonts: rows,
    }
  }

  /**
   * The canonical manifest of a page.
   *
   * A manifest is where a single-page app declares itself, and a page without
   * one answers null: that is a real answer and not a refusal.
   */
  async manifest(manifestURL, options = {}) {
    const url = String(manifestURL ?? '')
    if (url === '') fail(Code.INVALID_ARGUMENT, 'A manifest read needs a "manifestURL".')
    const actor = String(this.#frame.manifestActor ?? '')
    if (actor === '') fail(Code.NOT_SUPPORTED, 'This target has no manifestActor.')
    const reply = await this.#ask(actor, { type: 'fetchCanonicalManifest', manifestURL: url }, (packet) => packet.manifest !== undefined || packet.error !== undefined, { ...options, timeoutMs: Math.max(3000, Number(options.timeoutMs) || 20000) })
    return { manifestURL: url, manifest: reply.manifest ?? null, found: reply.manifest !== undefined && reply.manifest !== null }
  }

  /**
   * The accessibility simulator of the page.
   *
   * A simulator answers whether a page breaks a rule (a contrast below the
   * threshold, a control without a text label), which is a different answer
   * from reading the tree.
   */
  async simulator(options = {}) {
    const actor = String(this.#frame.accessibilityActor ?? '')
    if (actor === '') fail(Code.NOT_SUPPORTED, 'This target has no accessibilityActor.')
    const reply = await this.#ask(actor, { type: 'getSimulator' }, (packet) => packet.simulator !== undefined || packet.error !== undefined, options)
    return String(reply.simulator?.actor ?? '')
  }

  /**
   * Simulate one accessibility check on the page.
   *
   * `types` is required: without it the backend answered "can't access property
   * length, options.types is undefined", so the list is written as the caller
   * asked or the three checks this build reports.
   * @param {string[]} types
   * @param {{ node?: string, timeoutMs?: number, signal?: AbortSignal }} [options]
   */
  async simulate(types, options = {}) {
    const wanted = Array.isArray(types) && types.length > 0 ? types.map(String) : SIMULATE_TYPES
    for (const name of wanted) {
      if (!SIMULATE_TYPES.includes(name)) {
        fail(Code.INVALID_ARGUMENT, 'simulate accepts ' + SIMULATE_TYPES.join(', ') + '; "' + name + '" is not one.')
      }
    }
    const actor = await this.simulator(options)
    const body = { to: actor, type: 'simulate', options: { types: wanted } }
    if (typeof options.node === 'string' && options.node !== '') body.node = options.node
    const reply = await this.#ask(actor, body, (packet) => packet.error !== undefined || packet.value !== undefined || (packet.from === actor && packet.type === undefined), { ...options, timeoutMs: Math.max(3000, Number(options.timeoutMs) || 20000) })
    return { ...simulateRow(reply, wanted) }
  }

  /**
   * The animation players of one node.
   *
   * The walker is set first, because the animations actor reads the tree the
   * walker holds: without it the request answered "nodeActor is null".
   */
  async animations(walker, node, options = {}) {
    const actor = String(this.#frame.animationsActor ?? '')
    if (actor === '') fail(Code.NOT_SUPPORTED, 'This target has no animationsActor.')
    const target = typeof walker === 'string' && walker !== '' ? walker : await this.walkerActor(options)
    await this.#ask(actor, { type: 'setWalkerActor', walker: target }, (packet) => packet.error !== undefined || (packet.from === actor && packet.type === undefined), options)
    const player = String(node ?? '')
    if (player === '') fail(Code.INVALID_ARGUMENT, 'An animations read needs the node actor of a DOM node.')
    // The node is sent under both field names: this build answered "nodeActor
    // is null" for `nodeActor` and for `actor` (measured on 161), so the
    // caller reads `unsupported` rather than an empty list that looks like a
    // page with no animation.
    const reply = await this.#ask(
      actor,
      { type: 'getAnimationPlayersForNode', nodeActor: player, actor: player },
      (packet) => packet.animations !== undefined || packet.players !== undefined || packet.error !== undefined,
      options,
    ).catch((error) => {
      if (String(error?.message ?? '').includes('nodeActor is null') === false) throw error
      return { unsupported: true, reason: 'This build answers "nodeActor is null" for getAnimationPlayersForNode (measured on 161), so the players cannot be listed here. Read the animation from the page with hypr_devtools action:"evaluate" instead.' }
    })
    if (reply.unsupported === true) return { count: 0, players: [], unsupported: true, reason: reply.reason }
    const rows = []
    for (const entry of Array.isArray(reply.animations) ? reply.animations : Array.isArray(reply.players) ? reply.players : []) {
      rows.push({
        actor: String(entry.actor ?? ''),
        name: entry.name === undefined ? null : String(entry.name),
        // The state says whether it runs, is paused or finished, which is what
        // a caller reads to know if a page is still animating.
        state: entry.state === undefined ? null : String(entry.state),
        // The timing is what makes an animation measurable: the current time,
        // the duration and the iteration count.
        currentTime: entry.currentTime === undefined ? null : Number(entry.currentTime),
        duration: entry.duration === undefined ? null : Number(entry.duration),
        iterations: entry.iterationCount === undefined ? null : Number(entry.iterationCount),
      })
    }
    return { count: rows.length, players: rows }
  }

  /** Pause, play or seek one animation player. */
  async animationControl(action, actors, options = {}) {
    const kind = String(action ?? '')
    const map = { pause: 'pauseSome', play: 'playSome', seek: 'setCurrentTimes' }
    const type = map[kind]
    if (type === undefined) fail(Code.INVALID_ARGUMENT, 'An animation control is pause, play or seek; "' + kind + '" is not one.')
    const actor = String(this.#frame.animationsActor ?? '')
    if (actor === '') fail(Code.NOT_SUPPORTED, 'This target has no animationsActor.')
    const list = Array.isArray(actors) ? actors.map(String) : []
    if (list.length === 0) fail(Code.INVALID_ARGUMENT, 'An animation control needs the player actors from "animations".')
    const body = { to: actor, type }
    if (type === 'setCurrentTimes') body.players = list.map((id) => ({ actor: id, currentTime: Number(options.currentTime) || 0 }))
    else body.players = list
    await this.#ask(actor, body, (packet) => packet.error !== undefined || (packet.from === actor && packet.type === undefined), options)
    return { action: kind, count: list.length }
  }

  /**
   * Resolve one URL against a base URL.
   *
   * A page that loads a relative URL leaves a caller with a path that names
   * nothing on its own, and this is the absolute URL the page would request.
   * Measured on 161: `{base:"<page url>", url:"../z"}` answered
   * `{value:"<origin>/z"}`, while `{url:"a/b"}` alone answered a frame update
   * and not a value.
   * @param {string} base
   * @param {string} url
   * @param {{ timeoutMs?: number, signal?: AbortSignal }} [options]
   */
  async resolveRelativeURL(base, url, options = {}) {
    const from = String(base ?? '')
    const target = String(url ?? '')
    if (from === '') fail(Code.INVALID_ARGUMENT, 'resolveRelativeURL needs a "base" URL.')
    if (target === '') fail(Code.INVALID_ARGUMENT, 'resolveRelativeURL needs a "url" to resolve.')
    const reply = await this.#ask(this.#inspector, { type: 'resolveRelativeURL', base: from, url: target }, (packet) => packet.value !== undefined || packet.error !== undefined, options)
    return { base: from, relative: target, ...resolvedUrlRow(reply.value) }
  }

  /**
   * The compatibility traits of one CSS declaration.
   *
   * This is the browser's own caniuse data for a property and value, which is
   * what says a layout is supported where. Measured on 161: the answer is a
   * `compatibility` actor, and its `getTraits` answers `{traits:{...}}`.
   * @param {{ type?: string, value?: string }} declaration
   */
  async compatibility(declaration, options = {}) {
    const type = String(declaration?.type ?? '')
    const value = String(declaration?.value ?? '')
    if (type === '' || value === '') fail(Code.INVALID_ARGUMENT, 'compatibility needs "type" and "value" of a CSS declaration.')
    const reply = await this.#ask(this.#inspector, { type: 'getCompatibility', declaration: { type, value } }, (packet) => packet.compatibility !== undefined || packet.error !== undefined, options)
    const actor = String(reply.compatibility?.actor ?? '')
    if (actor === '') fail(Code.DEVTOOLS_PROTOCOL, 'getCompatibility answered no compatibility actor.')
    // The traits are read in a second request, because the actor is what holds
    // them: a compatibility read without one answers nothing about browsers.
    const traits = await this.#ask(actor, { type: 'getTraits' }, (packet) => packet.traits !== undefined || packet.error !== undefined, { ...options, timeoutMs: Math.max(3000, Number(options.timeoutMs) || 20000) }).catch(() => null)
    return { declaration: { type, value }, actor, ...compatibilityRow(traits?.traits?.traits ?? traits?.traits ?? null) }
  }

  /**
   * Pick a colour from the page with the pointer.
   *
   * This accepts an empty packet and the colour arrives as an event after the
   * person clicks, so the answer here is that the picker is armed and not a
   * colour: a read that claimed a colour answered one that never existed.
   */
  async pickColor(options = {}) {
    await this.#ask(this.#inspector, { type: 'pickColorFromPage', options: {} }, (packet) => packet.error !== undefined || (packet.from === this.#inspector && packet.type === undefined), { ...options, timeoutMs: Math.max(2000, Number(options.timeoutMs) || 8000) })
    return { picking: true, colour: null, note: 'The colour arrives as a colourPicked event after the click, never in this answer.' }
  }

  /** Stop a colour pick that is waiting for the pointer. */
  async cancelPickColor(options = {}) {
    await this.#ask(this.#inspector, { type: 'cancelPickColorFromPage' }, (packet) => packet.error !== undefined || (packet.from === this.#inspector && packet.type === undefined), options)
    return { picking: false }
  }

  /** The root element of the document. */
  async documentElement(walker, options = {}) {
    const target = typeof walker === 'string' && walker !== '' ? walker : await this.walkerActor(options)
    const reply = await this.#ask(target, { type: 'documentElement' }, (packet) => packet.node !== undefined || packet.error !== undefined, options)
    const node = reply.node ?? {}
    return {
      actor: String(node.actor ?? ''),
      nodeName: String(node.nodeName ?? ''),
      nodeType: Number(node.nodeType ?? 0),
      childCount: Number(node.numChildren ?? 0),
    }
  }

  /**
   * The first node a selector matches, through the walker.
   *
   * This build accepts `{selector}`, which is the one query form that works:
   * `querySelectorAll` answered "undefined passed" for every argument, and a
   * `query` key answered the same.
   */
  async querySelector(walker, selector, options = {}) {
    const source = String(selector ?? '').trim()
    if (source === '') fail(Code.INVALID_ARGUMENT, 'querySelector needs a "selector".')
    const target = typeof walker === 'string' && walker !== '' ? walker : await this.walkerActor(options)
    const body = { to: target, type: 'querySelector', selector: source }
    // The search starts at a NODE: this build answers an empty packet without
    // one (measured: `{from: walker}` and no node for a selector that exists),
    // so the document element is the default root and a caller names a subtree.
    if (typeof options.node === 'string' && options.node !== '') body.node = options.node
    else body.node = (await this.documentElement(target, options)).actor
    const reply = await this.#ask(target, body, (packet) => packet.node !== undefined || packet.error !== undefined || (packet.from === target && packet.type === undefined), options)
    const node = reply.node ?? null
    return {
      selector: source,
      // A selector that matched nothing answers no node, which is a real
      // answer and not a refusal.
      found: node !== null && String(node.actor ?? '') !== '',
      actor: node === null ? null : String(node.actor ?? ''),
      nodeName: node === null ? null : String(node.nodeName ?? ''),
    }
  }

  /** Whether this build supports the DevTools highlighters. */
  async supportsHighlighters(options = {}) {
    const reply = await this.#ask(this.#inspector, { type: 'supportsHighlighters' }, (packet) => packet.value !== undefined || packet.error !== undefined, options)
    return { value: reply.value === true }
  }

  /** Reconfigure the debugger options of a session. */
  async reconfigure(thread, reconfigure, options = {}) {
    const actor = String(thread ?? '')
    if (actor === '') fail(Code.INVALID_ARGUMENT, 'reconfigure needs the thread actor of a session.')
    await this.#ask(actor, { type: 'reconfigure', options: reconfigure ?? {} }, (packet) => packet.error !== undefined || (packet.from === actor && packet.type === undefined), options)
    return { thread: actor, options: reconfigure ?? {} }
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
