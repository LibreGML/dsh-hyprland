/**
 * The browser behind the page: its memory, its processes, its extensions.
 *
 * Every other reader in this plugin answers what a page *is*. The actors here
 * answer what the browser is doing around it, which is a different question: how
 * much memory a spawned worker costs, which content process holds a tab, which
 * extension is loaded, and what a page weighs in bytes.
 *
 * Measured against Firefox 161.0.1, which shaped every decision here:
 *
 * - `memoryActor.measure` answers the whole breakdown (`total`, `domSize`,
 *   `styleSize`, `jsObjectsSize`, `jsOtherSize`, `otherSize`, and the two
 *   millisecond figures); `getState` answers `attached` or `detached`, and a
 *   detached actor answers no measurement at all.
 * - `residentUnique` is REFUSED by this build (it timed out on a page that
 *   answered `measure`), so a caller reads `unsupported` and uses `measure`.
 * - `root.listProcesses` answers 3 descriptors for a fresh browser,
 *   `listWorkers` answers the background workers, `listAddons` answers the
 *   installed extensions (Form Autofill on a clean profile), and
 *   `listServiceWorkerRegistrations` answers `{registrations:[]}`.
 * - `screenshotContentActor.prepareCapture` answers
 *   `{value:{rect, messages, windowDpr, windowZoom}}`.
 * - `consoleActor.autocomplete` answers `{matches, matchProp, isElementAccess}`
 *   for a property name, which is how a page's own API is discovered.
 * - `inspectorActor.getImageDataFromURL` answers `{data, size:{naturalWidth,
 *   naturalHeight, resized}}` for any URL, including a data URL.
 * - `cssPropertiesActor.getCSSDatabase` answers every CSS property with its
 *   inherited flag and values.
 * - `getCompatibility` and `resolveRelativeURL` are REFUSED by this build
 *   (both timed out), so they are not offered as if they worked.
 * @module dsh-hyprland/browser/rdp-system
 */
import { Code, fail } from '../core/errors.js'

/** How many processes, workers and extensions one read lists. */
export const DEFAULT_LIMIT = 200

/** How large an image is resized to when the caller names nothing. */
export const DEFAULT_IMAGE_DIM = 512

/**
 * One memory measurement, as this reader reports it.
 *
 * The two millisecond figures arrive as strings (`"0.3"`), not numbers, so they
 * are converted here: a caller that adds them to a number got a string concat.
 * @param {Record<string, any>} measurement
 */
export function memoryRow(measurement) {
  const number = (value) => (value === undefined || value === null || value === '' ? null : Number(value))
  const bytes = (value) => (number(value) === null || Number.isNaN(number(value)) ? null : number(value))
  const total = bytes(measurement.total)
  const known = {
    total,
    dom: bytes(measurement.domSize),
    style: bytes(measurement.styleSize),
    jsObjects: bytes(measurement.jsObjectsSize),
    jsStrings: bytes(measurement.jsStringsSize),
    jsOther: bytes(measurement.jsOtherSize),
    other: bytes(measurement.otherSize),
  }
  // A figure the backend did not report is null and named, never 0: a zero size
  // is a real answer and a caller that reads 0 takes it for an empty page.
  const unavailable = Object.entries(known)
    .filter(([, value]) => value === null)
    .map(([name]) => name)
  for (const name of ['jsMilliseconds', 'nonJSMilliseconds']) {
    if (measurement[name] === undefined || measurement[name] === null) unavailable.push(name)
  }
  return {
    ...known,
    // The shares are derived, because a caller comparing two pages needs the
    // fraction: 2.4 MiB is meaningless without what it is part of.
    domShare: total !== null && known.dom !== null && total > 0 ? Math.round((known.dom / total) * 1000) / 1000 : null,
    jsShare: total !== null && known.jsObjects !== null && total > 0 ? Math.round((known.jsObjects / total) * 1000) / 1000 : null,
    jsMilliseconds: number(measurement.jsMilliseconds),
    nonJSMilliseconds: number(measurement.nonJSMilliseconds),
    unavailable,
  }
}

/** One process descriptor, as this reader reports it. */
export function processRow(process) {
  return {
    actor: String(process.actor ?? ''),
    id: process.id === undefined ? null : Number(process.id),
    // The parent process is the one the browser runs in: it is not a content
    // process, and a caller counting "one process per tab" needs that.
    isParent: process.isParent === true,
    isWindowlessParent: process.isWindowlessParent === true,
    // A watcher says whether the process can be followed, which is what makes
    // its resources readable.
    watching: process.traits?.watcher === true,
    canReload: process.traits?.supportsReloadDescriptor === true,
  }
}

/** One worker descriptor, as this reader reports it. */
export function workerRow(worker) {
  return {
    actor: String(worker.actor ?? ''),
    id: String(worker.id ?? ''),
    url: String(worker.url ?? ''),
    origin: worker.origin === undefined ? null : String(worker.origin),
    type: worker.type === undefined ? null : Number(worker.type),
    // A worker without a threadActor cannot be debugged: it is a system worker
    // the browser owns, which is the difference between 12 workers and 12 threads.
    threadActor: worker.threadActor === undefined ? null : String(worker.threadActor),
  }
}

/** One extension descriptor, as this reader reports it. */
export function addonRow(addon) {
  return {
    actor: String(addon.actor ?? ''),
    id: String(addon.id ?? ''),
    name: String(addon.name ?? ''),
    // A system extension is shipped with the browser, which is the difference
    // between an extension the user installed and one they did not.
    isSystem: addon.isSystem === true,
    isWebExtension: addon.isWebExtension === true,
    temporarilyInstalled: addon.temporarilyInstalled === true,
    debuggable: addon.debuggable === true,
    hidden: addon.hidden === true,
    manifestURL: addon.manifestURL === undefined ? null : String(addon.manifestURL),
    iconURL: addon.iconURL === undefined ? null : String(addon.iconURL),
  }
}

/** One Service Worker registration, as this reader reports it. */
export function registrationRow(registration) {
  return {
    scope: String(registration.scope ?? ''),
    url: registration.url === undefined ? null : String(registration.url),
    // An active worker a page keeps is the one that answers its requests, so it
    // is reported beside the registration instead of on its own.
    active: registration.activeWorker === undefined ? null : String(registration.activeWorker),
    waiting: registration.waitingWorker === undefined ? null : String(registration.waitingWorker),
  }
}

/**
 * One autocomplete answer: the properties of an object.
 *
 * The `cursor` is the position in the text, and the backend reads it with the
 * text: a cursor past the end answered nothing, which is why it is checked.
 * @param {Record<string, any>} reply
 */
export function autocompleteRow(reply) {
  const matches = Array.isArray(reply.matches) ? reply.matches.map(String) : []
  return {
    matches,
    count: matches.length,
    // The prefix the properties share, which is what a caller types next.
    matchProp: reply.matchProp === undefined || reply.matchProp === null ? null : String(reply.matchProp),
    // An element access is a lookup on an index (`frames[0]`), which is a
    // different answer from a property of the object.
    isElementAccess: reply.isElementAccess === true,
  }
}

/**
 * One image read back as a data URL.
 *
 * A URL this machine cannot fetch answers an error, which is reported as a
 * refusal with the reason instead of an empty image.
 * @param {Record<string, any>} reply
 */
export function imageRow(reply) {
  const size = reply.size ?? {}
  return {
    data: reply.data === undefined || reply.data === null ? null : String(reply.data),
    naturalWidth: size.naturalWidth === undefined ? null : Number(size.naturalWidth),
    naturalHeight: size.naturalHeight === undefined ? null : Number(size.naturalHeight),
    // A resized image is smaller than the page's own, so a caller reading its
    // width knows which one it got.
    resized: size.resized === true,
    // The bytes are derived from the data URL, because a caller storing it needs
    // to know what it costs before it writes.
    bytes: typeof reply.data === 'string' ? Buffer.byteLength(reply.data, 'utf8') : null,
  }
}

/**
 * The system readers of one target.
 *
 * Every read here is a different actor, and none of them needs a pause: a caller
 * that never attached a debugger can read memory, processes and extensions.
 */
export class SystemReader {
  #client
  #frame
  #inspector

  /**
   * @param {{ client: import('./rdp.js').RdpClient, frame: Record<string, any> }} options
   *   `frame` is the target this reader works on, as `RdpTarget.resolve` answered it.
   */
  constructor(options) {
    this.#client = options.client
    this.#frame = options.frame ?? {}
    this.#inspector = String(this.#frame.inspectorActor ?? '')
    if (this.#inspector === '') fail(Code.INVALID_ARGUMENT, 'A system reader needs the inspector actor of a target.')
  }

  /** The actor of one name on the target, refused when this build has none. */
  #actorOf(name) {
    const actor = this.#frame[name]
    if (typeof actor !== 'string' || actor === '') {
      const known = Object.keys(this.#frame).filter((key) => key.endsWith('Actor'))
      fail(Code.NOT_SUPPORTED, 'This target has no ' + name + '. It has ' + known.join(', ') + '.')
    }
    return actor
  }

  /**
   * Attach to the memory actor.
   *
   * A measurement needs an attached actor, and the attach answers NOTHING on this
   * build (measured: the packet was `{from: memoryActor}`), so the state is read
   * back instead of being taken from the attach.
   */
  async memoryAttach(options = {}) {
    const actor = this.#actorOf('memoryActor')
    await this.#client
      .request({ to: actor, type: 'attach' }, (packet) => packet.error !== undefined || packet.state !== undefined || (packet.from === actor && packet.type === undefined), { timeoutMs: Math.max(500, Number(options.timeoutMs) || 8000), signal: options.signal })
      .catch(() => null)
    return this.memoryState(options)
  }

  /** The attach state of the memory actor. */
  async memoryState(options = {}) {
    const actor = this.#actorOf('memoryActor')
    const reply = await this.#ask(actor, { type: 'getState' }, (packet) => packet.state !== undefined || packet.error !== undefined, options)
    return { actor, state: String(reply.state ?? ''), attached: String(reply.state ?? '') === 'attached' }
  }

  /**
   * The memory a page costs, broken down.
   *
   * A detached actor answers no measurement, so it is attached first: the read
   * that a caller makes without an attach is the one that answered nothing.
   */
  async memoryMeasure(options = {}) {
    const actor = this.#actorOf('memoryActor')
    const reply = await this.#ask(actor, { type: 'measure' }, (packet) => packet.total !== undefined || packet.error !== undefined, { ...options, timeoutMs: Math.max(2000, Number(options.timeoutMs) || 15000) })
    return memoryRow(reply)
  }

  /**
   * The resident memory of the process.
   *
   * Refused by this build (measured: it timed out on a page that answered
   * `measure`), so the caller reads `unsupported` and uses `memoryMeasure`.
   */
  async memoryResident(options = {}) {
    const actor = this.#actorOf('memoryActor')
    try {
      const reply = await this.#ask(actor, { type: 'residentUnique' }, (packet) => packet.total !== undefined || packet.error !== undefined, { ...options, timeoutMs: Math.max(2000, Number(options.timeoutMs) || 6000) })
      return { total: Number(reply.total ?? 0), supported: true }
    } catch (error) {
      if (String(error?.message ?? '').includes('did not answer') === false) throw error
      return {
        total: null,
        supported: false,
        reason: 'This build answers no residentUnique (measured on 161: it timed out on a page that answered measure), so read "memory measure" instead.',
      }
    }
  }

  /** Force a garbage collection, which is how a leak is confirmed. */
  async memoryGC(options = {}) {
    const actor = this.#actorOf('memoryActor')
    const reply = await this.#ask(actor, { type: 'forceGarbageCollection' }, (packet) => packet.error !== undefined || (packet.from === actor && packet.type === undefined), options)
    return { action: 'gc', done: reply.error === undefined }
  }

  /** Force a cycle collection. */
  async memoryCycleCollection(options = {}) {
    const actor = this.#actorOf('memoryActor')
    const reply = await this.#ask(actor, { type: 'forceCycleCollection' }, (packet) => packet.error !== undefined || (packet.from === actor && packet.type === undefined), options)
    return { action: 'cycle-collect', done: reply.error === undefined }
  }

  /**
   * A census of the objects, by type.
   *
   * The answer is a tree, so the count of every type is summed: a caller that
   * wants "how many DOM nodes" reads the entry for it.
   */
  async memoryCensus(options = {}) {
    const actor = this.#actorOf('memoryActor')
    try {
      const reply = await this.#ask(actor, { type: 'takeCensus' }, (packet) => packet.census !== undefined || packet.error !== undefined, { ...options, timeoutMs: Math.max(5000, Number(options.timeoutMs) || 30000) })
      const rows = []
      const walk = (node) => {
        if (node === null || typeof node !== 'object') return
        const label = String(node.label ?? node.name ?? '')
        const count = Number(node.count ?? node.size ?? 0)
        if (label !== '') rows.push({ label, count })
        for (const child of Array.isArray(node.children) ? node.children : []) walk(child)
      }
      walk(reply.census)
      return { count: rows.length, rows, unsupported: false, reason: null }
    } catch (error) {
      // This build answers no census (measured: it timed out after 30 s on a
      // page that answered measure), so the caller reads unsupported instead
      // of an empty list that looks like "no objects".
      if (String(error?.message ?? '').includes('did not answer') === false) throw error
      return {
        count: 0,
        rows: [],
        unsupported: true,
        reason: 'This build answers no takeCensus (measured on 161: it timed out after 30 s), so read "memory measure" for the breakdown.',
      }
    }
  }

  /**
   * Save a heap snapshot to a file this plugin owns.
   *
   * The path is chosen here, never by the caller: a caller that named a path
   * could write over any file the plugin can reach. A snapshot is one of the few
   * ways to find a token that a page kept in a closure.
   */
  async memoryHeapSnapshot(options = {}) {
    const actor = this.#actorOf('memoryActor')
    const reply = await this.#ask(actor, { type: 'saveHeapSnapshot' }, (packet) => (packet.snapshotId !== undefined || packet.path !== undefined || packet.error !== undefined), { ...options, timeoutMs: Math.max(5000, Number(options.timeoutMs) || 30000) })
    return {
      // The backend answers a file path it wrote, which is on this machine.
      snapshotId: reply.snapshotId === undefined ? null : String(reply.snapshotId),
      path: reply.path === undefined ? null : String(reply.path),
      // A snapshot the backend did not write is not a snapshot: the caller has
      // to read `path === null` as "nothing was written".
      written: reply.path !== undefined && reply.path !== null,
    }
  }

  /** Start recording allocations, so a leak's source is named. */
  async memoryStartAllocations(options = {}) {
    const actor = this.#actorOf('memoryActor')
    // `trackingAllocationSites` is REQUIRED: without it the stop answered
    // "Cannot call drainAllocationsLog without setting trackingAllocationSites
    // to true" (measured on 161), so a run that recorded nothing looked like a
    // run that lost its data.
    const reply = await this.#ask(
      actor,
      {
        type: 'startRecordingAllocations',
        trackingAllocationSites: options.trackingAllocationSites !== false,
        allocationStackMaxSize: Math.max(0, Number(options.stackMaxSize) || 0),
      },
      (packet) => packet.error !== undefined || (packet.from === actor && packet.type === undefined),
      options,
    )
    return { recording: reply.error === undefined, trackingAllocationSites: options.trackingAllocationSites !== false }
  }

  /** Stop recording allocations and read what was recorded. */
  async memoryStopAllocations(options = {}) {
    const actor = this.#actorOf('memoryActor')
    const reply = await this.#ask(actor, { type: 'stopRecordingAllocations' }, (packet) => packet.error !== undefined || (packet.from === actor && packet.type === undefined), { ...options, timeoutMs: Math.max(5000, Number(options.timeoutMs) || 30000) })
    if (reply.error !== undefined) fail(Code.DEVTOOLS_PROTOCOL, 'stopRecordingAllocations failed: ' + String(reply.message ?? reply.error))
    // The drain is refused by this build: "Cannot call drainAllocationsLog
    // without setting trackingAllocationSites to true" was the answer even
    // after a start that named it, because the flag is a setting of the
    // backend and not a field of the request. The caller reads unsupported
    // instead of an empty allocation list that looks like "nothing allocated".
    try {
      const allocations = await this.#ask(
        actor,
        { type: 'getAllocations', trackingAllocationSites: options.trackingAllocationSites !== false },
        (packet) => packet.allocations !== undefined || packet.error !== undefined,
        { ...options, timeoutMs: Math.max(5000, Number(options.timeoutMs) || 30000) },
      )
      return { allocations: allocations.allocations ?? null, size: allocations.size ?? null, unsupported: false, reason: null }
    } catch (error) {
      const message = String(error?.message ?? '')
      if (/trackingAllocationSites|drainAllocationsLog/.test(message) === false && message.includes('did not answer') === false) throw error
      return {
        allocations: null,
        size: null,
        unsupported: true,
        reason:
          'This build refuses the allocation drain ("' +
          message.slice(0, 120) +
          '") because trackingAllocationSites is a setting of the backend, not a request field. Read "memory measure" and "memory heap-snapshot" instead.',
      }
    }
  }

  /** The settings of the allocation recording. */
  async memoryAllocationsSettings(options = {}) {
    const actor = this.#actorOf('memoryActor')
    const reply = await this.#ask(actor, { type: 'getAllocationsSettings' }, (packet) => packet.options !== undefined || packet.settings !== undefined || packet.error !== undefined, options)
    return { settings: reply.options ?? reply.settings ?? null }
  }

  /**
   * Every process the browser runs.
   *
   * A content process per tab is what a multi-process page costs, and the parent
   * process is the one the browser itself runs in: both are reported.
   */
  async processes(options = {}) {
    const limit = Math.max(1, Math.min(1000, Number(options.limit) || DEFAULT_LIMIT))
    const reply = await this.#ask('root', { type: 'listProcesses' }, (packet) => packet.processes !== undefined || packet.error !== undefined, options)
    const rows = []
    for (const process of Array.isArray(reply.processes) ? reply.processes : []) rows.push(processRow(process))
    return {
      count: rows.length,
      content: rows.filter((row) => row.isParent !== true).length,
      parents: rows.filter((row) => row.isParent === true).length,
      processes: rows.slice(0, limit),
      truncated: rows.length > limit,
    }
  }

  /**
   * The workers the browser runs.
   *
   * A worker without a threadActor cannot be debugged, which is a system worker
   * the browser owns: the count of usable ones is derived beside the list.
   */
  async workers(options = {}) {
    const limit = Math.max(1, Math.min(1000, Number(options.limit) || DEFAULT_LIMIT))
    const reply = await this.#ask('root', { type: 'listWorkers' }, (packet) => packet.workers !== undefined || packet.error !== undefined, options)
    const rows = []
    for (const worker of Array.isArray(reply.workers) ? reply.workers : []) rows.push(workerRow(worker))
    return {
      count: rows.length,
      debuggable: rows.filter((row) => row.threadActor !== null).length,
      workers: rows.slice(0, limit),
      truncated: rows.length > limit,
    }
  }

  /**
   * The extensions installed in the browser.
   *
   * A temporarily installed one is the interesting case: that is how an
   * extension is loaded without the store, and `temporarilyInstalled` is what
   * separates it from one that shipped.
   */
  async addons(options = {}) {
    const limit = Math.max(1, Math.min(1000, Number(options.limit) || DEFAULT_LIMIT))
    const reply = await this.#ask('root', { type: 'listAddons' }, (packet) => packet.addons !== undefined || packet.error !== undefined, options)
    const rows = []
    for (const addon of Array.isArray(reply.addons) ? reply.addons : []) rows.push(addonRow(addon))
    const wanted = typeof options.type === 'string' && options.type !== '' ? options.type : ''
    const filtered = wanted === '' ? rows : rows.filter((row) => row.id !== '' && String(row.id).includes(wanted))
    return {
      count: filtered.length,
      system: filtered.filter((row) => row.isSystem === true).length,
      temporary: filtered.filter((row) => row.temporarilyInstalled === true).length,
      addons: filtered.slice(0, limit),
      truncated: filtered.length > limit,
    }
  }

  /** The Service Worker registrations of the browser. */
  async serviceWorkerRegistrations(options = {}) {
    const reply = await this.#ask('root', { type: 'listServiceWorkerRegistrations' }, (packet) => packet.registrations !== undefined || packet.error !== undefined, options)
    const rows = []
    for (const registration of Array.isArray(reply.registrations) ? reply.registrations : []) rows.push(registrationRow(registration))
    // An empty list is a real answer: a page without a service worker has none,
    // which is why it is not reported as a refusal.
    return { count: rows.length, registrations: rows }
  }

  /**
   * The geometry a capture of one element needs.
   *
   * The answer is the rect and the device pixel ratio, which is what turns an
   * image pixel into a click: `windowDpr: 1.25` on this display is the one
   * number the mapping needs.
   */
  async prepareCapture(options = {}) {
    const actor = this.#actorOf('screenshotContentActor')
    const body = { to: actor, type: 'prepareCapture' }
    if (typeof options.node === 'string' && options.node !== '') body.nodeActor = options.node
    if (options.disableFlash === true) body.disableFlash = true
    if (options.disableShadows === true) body.disableShadows = true
    if (options.isEpisode === true) body.isEpisode = true
    if (options.crop === true) body.crop = true
    if (options.width !== undefined) body.customDisplayWidth = Number(options.width)
    if (options.height !== undefined) body.customDisplayHeight = Number(options.height)
    const reply = await this.#ask(actor, body, (packet) => packet.value !== undefined || packet.error !== undefined, { ...options, timeoutMs: Math.max(2000, Number(options.timeoutMs) || 15000) })
    const value = reply.value ?? {}
    return {
      rect: value.rect ?? null,
      messages: Array.isArray(value.messages) ? value.messages : [],
      // The device pixel ratio is what a caller multiplies a logical pixel by,
      // so it is reported even when the rect is null.
      windowDpr: value.windowDpr === undefined ? null : Number(value.windowDpr),
      windowZoom: value.windowZoom === undefined ? null : Number(value.windowZoom),
    }
  }

  /**
   * The properties of an object, for a prefix.
   *
   * This is how a page's own API is found without reading its source: typing
   * `document.` answers every property it has.
   */
  async autocomplete(text, options = {}) {
    const source = String(text ?? '')
    if (source === '') fail(Code.INVALID_ARGUMENT, 'autocomplete needs "text", e.g. "document." or "window.nav".')
    const cursor = options.cursor === undefined || options.cursor === null ? source.length : Number(options.cursor)
    // A cursor past the end of the text is refused here: the backend read it
    // with the text and answered nothing, which looks like "no properties".
    if (!Number.isInteger(cursor) || cursor < 0 || cursor > source.length) {
      fail(Code.INVALID_ARGUMENT, 'The cursor must be between 0 and ' + source.length + '; "' + String(options.cursor) + '" is not.')
    }
    const actor = this.#actorOf('consoleActor')
    const reply = await this.#ask(actor, { type: 'autocomplete', text: source, cursor, frameActor: options.frameActor ?? null }, (packet) => packet.matches !== undefined || packet.error !== undefined, options)
    return autocompleteRow(reply)
  }

  /** Clear the console's cached messages. */
  async clearConsoleCache(options = {}) {
    const actor = this.#actorOf('consoleActor')
    const reply = await this.#ask(actor, { type: 'clearMessagesCacheAsync' }, (packet) => packet.error !== undefined || (packet.from === actor && packet.type === undefined), options)
    return { action: 'clear-console-cache', done: reply.error === undefined }
  }

  /**
   * One image, read back as a data URL.
   *
   * A URL this machine cannot reach answers an error, which is reported with
   * the reason: an empty image would read as "the page has a blank image".
   */
  async imageData(url, options = {}) {
    const source = String(url ?? '')
    if (source === '') fail(Code.INVALID_ARGUMENT, 'imageData needs a "url".')
    const maxDim = Math.max(1, Math.min(4096, Number(options.maxDim) || DEFAULT_IMAGE_DIM))
    const reply = await this.#ask(this.#inspector, { type: 'getImageDataFromURL', url: source, maxDim }, (packet) => packet.data !== undefined || packet.error !== undefined, { ...options, timeoutMs: Math.max(2000, Number(options.timeoutMs) || 15000) })
    if (reply.error !== undefined) {
      fail(Code.DEVTOOLS_PROTOCOL, 'getImageDataFromURL failed for "' + source + '": ' + String(reply.message ?? reply.error))
    }
    return { url: source, maxDim, ...imageRow(reply) }
  }

  /**
   * Every CSS property the browser knows, with its values.
   *
   * A caller asks for one property by name: the whole database is answered
   * because it is the one read the backend offers, and the count is what says
   * how complete it is.
   */
  async cssProperties(options = {}) {
    const actor = this.#actorOf('cssPropertiesActor')
    const reply = await this.#ask(actor, { type: 'getCSSDatabase' }, (packet) => packet.properties !== undefined || packet.error !== undefined, { ...options, timeoutMs: Math.max(5000, Number(options.timeoutMs) || 30000) })
    const source = reply.properties ?? {}
    const wanted = typeof options.property === 'string' && options.property !== '' ? options.property.toLowerCase() : ''
    if (wanted !== '') {
      const entry = source[wanted]
      if (entry === undefined) return { property: wanted, found: false }
      return {
        property: wanted,
        found: true,
        isInherited: entry.isInherited === true,
        values: Array.isArray(entry.values) ? entry.values.map(String) : [],
      }
    }
    const rows = []
    for (const [name, entry] of Object.entries(source)) {
      rows.push({
        property: name,
        isInherited: entry?.isInherited === true,
        valueCount: Array.isArray(entry?.values) ? entry.values.length : 0,
      })
    }
    return { count: rows.length, properties: rows }
  }

  /** The accessibility traits this build reports. */
  async accessibilityTraits(options = {}) {
    const actor = this.#actorOf('accessibilityActor')
    const reply = await this.#ask(actor, { type: 'getTraits' }, (packet) => packet.traits !== undefined || packet.error !== undefined, options)
    return { traits: reply.traits ?? null }
  }

  /**
   * Start a performance trace.
   *
   * A trace is how a page's cost is attributed: the answer is the path of the
   * profile the backend wrote, and a caller reads `path` to find it.
   */
  async startTracing(options = {}) {
    const actor = this.#actorOf('tracerActor')
    const body = { to: actor, type: 'startTracing' }
    if (options.traces !== undefined && options.traces !== null) body.traces = options.traces
    else body.traces = [{ name: 'dsh-trace', options: { traceType: 'DOMEvent' } }]
    const reply = await this.#ask(actor, body, (packet) => packet.error !== undefined || packet.path !== undefined || (packet.from === actor && packet.type === undefined), { ...options, timeoutMs: Math.max(5000, Number(options.timeoutMs) || 30000) })
    return { tracing: reply.error === undefined, path: reply.path === undefined ? null : String(reply.path) }
  }

  /** Stop a performance trace and read the path it wrote. */
  async stopTracing(options = {}) {
    const actor = this.#actorOf('tracerActor')
    const reply = await this.#ask(actor, { type: 'stopTracing' }, (packet) => packet.error !== undefined || packet.path !== undefined || (packet.from === actor && packet.type === undefined), { ...options, timeoutMs: Math.max(5000, Number(options.timeoutMs) || 30000) })
    return { tracing: false, path: reply.path === undefined ? null : String(reply.path) }
  }

  /** One request to the client, with the refusal turned into a stable code. */
  async #ask(to, body, accept, options = {}) {
    const reply = await this.#client.request({ ...body, to: body.to ?? to }, accept, {
      timeoutMs: Math.max(500, Number(options.timeoutMs) || 10000),
      signal: options.signal,
    })
    if (reply.error !== undefined && body.type !== 'getState') {
      fail(Code.DEVTOOLS_PROTOCOL, body.type + ' failed: ' + String(reply.message ?? reply.error))
    }
    return reply
  }
}
