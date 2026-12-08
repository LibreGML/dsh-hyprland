/**
 * Turning one tab into the actors DevTools works with, and following its resources.
 *
 * The backend answers a tab as a descriptor and the interesting actors only
 * appear on the target it yields, so every read walks descriptor -> target first.
 * Resources arrive as arrays (`resources-available-array`) rather than as one
 * packet per resource, which is why the subscription is stateful here: dropping
 * the wrapper made every network read answer "no requests" on a page that had
 * loaded twelve of them.
 * @module dsh-hyprland/browser/rdp-target
 */
import { Code, fail } from '../core/errors.js'

/** Resources a subscription asks for by default: everything a page produces. */
export const DEFAULT_RESOURCES = [
  'network-event',
  'network-event-stacktrace',
  'network-event-decoded-body-size',
  'document-event',
  'stylesheet',
  'console-message',
  'error-message',
  'cookies',
  // A frame of a WebSocket and an event of a server-sent stream are what a
  // capture needs to explain a page that never finishes its request: the
  // watcher reports both (measured: websocket and server-sent-event are true
  // in its traits), so they are watched by default.
  'websocket',
  'server-sent-event',
]

/** One tab together with the actors its target exposes. */
export class RdpTarget {
  #client
  #descriptor
  #watcher = null
  #target = null
  #resources = new Set()
  #listeners = new Set()
  #unsubscribe = null

  /**
   * @param {import('./rdp.js').RdpClient} client
   * @param {Record<string, any>} descriptor the tab descriptor from listTabs
   */
  constructor(client, descriptor) {
    this.#client = client
    this.#descriptor = descriptor
  }

  get descriptor() {
    return this.#descriptor
  }

  get title() {
    return String(this.#descriptor.title ?? '')
  }

  get url() {
    return String(this.#descriptor.url ?? '')
  }

  /** The actors of the target: consoleActor, inspectorActor, styleSheetsActor, ... */
  get actors() {
    return this.#target ?? {}
  }

  get watching() {
    return this.#watcher !== null
  }

  /** Which resources this target is subscribed to. */
  get resources() {
    return [...this.#resources]
  }

  /** What the watcher says this build can report, or null before a subscribe. */
  get supported() {
    return this.#watcher?.traits?.resources ?? null
  }

  /** The actor with this name, or a refusal naming the ones that exist. */
  actor(name) {
    const actor = this.#target?.[name]
    if (typeof actor !== 'string' || actor === '') {
      const known = Object.keys(this.#target ?? {}).filter((key) => key.endsWith('Actor'))
      fail(Code.DEVTOOLS_NOT_ATTACHED, 'This target has no ' + name + '. It has ' + (known.length === 0 ? 'none yet; call getTarget first' : known.join(', ')) + '.')
    }
    return actor
  }

  /**
   * Resolve the target and its actors.
   *
   * Firefox 128+ removed `attach` on a descriptor: this revision answers
   * `getTarget` and the old packet type answers "does not recognize the
   * packet type 'attach'" — measured on 161.0.1.
   */
  async resolve(options = {}) {
    if (this.#target !== null) return this.#target
    const reply = await this.#client.request(
      { to: this.#descriptor.actor, type: 'getTarget' },
      (packet) => packet.frame !== undefined || (packet.from === this.#descriptor.actor && packet.error !== undefined),
      options,
    )
    if (reply.error !== undefined) fail(Code.DEVTOOLS_PROTOCOL, 'getTarget failed: ' + String(reply.message ?? reply.error))
    const frame = reply.frame
    if (frame === null || typeof frame !== 'object') fail(Code.DEVTOOLS_PROTOCOL, 'getTarget answered no target.')
    this.#target = frame
    return frame
  }

  /**
   * Subscribe to the resources of this target.
   *
   * The watcher is asked from the descriptor and the targets are watched before
   * the resources, because a resource subscription to an unwatched target type
   * reports nothing on this revision.
   * @param {string[]} [resourceTypes]
   * @param {{ timeoutMs?: number, signal?: AbortSignal }} [options]
   */
  async watch(resourceTypes = DEFAULT_RESOURCES, options = {}) {
    await this.resolve(options)
    if (this.#watcher === null) {
      const reply = await this.#client.request(
        { to: this.#descriptor.actor, type: 'getWatcher' },
        (packet) => packet.actor !== undefined || (packet.from === this.#descriptor.actor && packet.error !== undefined),
        options,
      )
      if (reply.error !== undefined) fail(Code.DEVTOOLS_PROTOCOL, 'getWatcher failed: ' + String(reply.message ?? reply.error))
      this.#watcher = reply
      this.#client.onPacket((packet) => this.#dispatch(packet))
    }
    const watcher = this.#watcher.actor
    const targetTypes = ['frame']
    for (const targetType of targetTypes) {
      await this.#client
        .request({ to: watcher, type: 'watchTargets', targetType }, (packet) => packet.from === watcher && packet.resourceType === undefined, options)
        .catch(() => null)
    }
    const wanted = resourceTypes.filter((name) => this.#supports(name))
    const skipped = resourceTypes.filter((name) => !this.#supports(name))
    if (wanted.length > 0) {
      await this.#client.request(
        { to: watcher, type: 'watchResources', resourceTypes: wanted },
        (packet) => packet.from === watcher && packet.resourceType === undefined,
        options,
      )
      for (const name of wanted) this.#resources.add(name)
    }
    return { watcher, watching: [...this.#resources], skipped }
  }

  /** Whether this build reports this resource type. */
  #supports(name) {
    const resources = this.#watcher?.traits?.resources
    return resources === undefined || resources === null ? true : resources[name] === true
  }

  /** Follow one resource. Returns an unsubscribe. */
  onResource(listener) {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  /**
   * Hand one packet to the resource listeners.
   *
   * The two shapes this revision sends are
   * `{type:"resources-available-array", array:[[name,[resource]]]}` and
   * `{type:"resources-updated-array", array:[[name,[{resourceId,resourceUpdates}]]]}`,
   * both of which unwrap to one event per resource.
   */
  #dispatch(packet) {
    const type = String(packet.type ?? '')
    const available = type === 'resources-available-array'
    const updated = type === 'resources-updated-array'
    if (!available && !updated) {
      if (type === 'target-destroyed-form' || type === 'target-destroyed') {
        this.#emit({ phase: 'destroyed', target: packet })
      }
      return
    }
    for (const group of Array.isArray(packet.array) ? packet.array : []) {
      if (!Array.isArray(group) || group.length < 2) continue
      const [name, resources] = group
      for (const resource of Array.isArray(resources) ? resources : []) {
        this.#emit({ phase: available ? 'available' : 'updated', name, resource })
      }
    }
  }

  #emit(event) {
    for (const listener of [...this.#listeners]) {
      try {
        listener(event)
      } catch {
        /* a listener that throws must not stop the others */
      }
    }
  }

  /** Stop following resources; the client itself stays connected. */
  async unwatch(options = {}) {
    if (this.#watcher === null) return { watching: [] }
    const watcher = this.#watcher.actor
    const types = [...this.#resources]
    this.#resources.clear()
    if (types.length > 0) {
      await this.#client
        .request({ to: watcher, type: 'unwatchResources', resourceTypes: types }, (packet) => packet.from === watcher && packet.resourceType === undefined, options)
        .catch(() => null)
    }
    return { watching: [] }
  }
}

/**
 * Every tab the backend knows, with the actors each target exposes.
 * @param {import('./rdp.js').RdpClient} client
 */
export async function listTabs(client, options = {}) {
  const reply = await client.request({ to: 'root', type: 'listTabs' }, (packet) => packet.tabs !== undefined || packet.error !== undefined, options)
  if (reply.error !== undefined) fail(Code.DEVTOOLS_PROTOCOL, 'listTabs failed: ' + String(reply.message ?? reply.error))
  const tabs = []
  for (const descriptor of Array.isArray(reply.tabs) ? reply.tabs : []) {
    tabs.push({ descriptor, target: new RdpTarget(client, descriptor) })
  }
  return tabs
}

/**
 * The target for a tab selector: an index, a title substring or a URL substring.
 * @param {Array<{ descriptor: Record<string, any>, target: RdpTarget }>} tabs
 * @param {string | number | undefined} [selector]
 */
export function pickTarget(tabs, selector) {
  if (tabs.length === 0) fail(Code.DEVTOOLS_NOT_ATTACHED, 'The backend reports no open tab.')
  if (selector === undefined || selector === null || selector === '') return tabs[0]
  if (typeof selector === 'number') {
    const tab = tabs[selector]
    if (!tab) fail(Code.INVALID_ARGUMENT, 'There is no tab at index ' + selector + '; the backend reports ' + tabs.length + ' tab(s).')
    return tab
  }
  const wanted = String(selector).toLowerCase()
  const tab = tabs.find((candidate) => candidate.target.title.toLowerCase().includes(wanted) || candidate.target.url.toLowerCase().includes(wanted))
  if (!tab) {
    const known = tabs.map((candidate, index) => index + ': ' + candidate.target.title + ' <' + candidate.target.url + '>').join('; ')
    fail(Code.INVALID_ARGUMENT, 'No tab matches "' + selector + '". The backend reports ' + known + '.')
  }
  return tab
}
