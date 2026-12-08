/**
 * Hyprland service: one object that owns discovery, transport, input and capture.
 *
 * Tools never talk to sockets directly; they call this service so instance
 * rediscovery, cancellation and the dry-run flag are enforced in one place.
 * @module dsh-hyprland/service
 */
import { capture, pruneCaptures, saveCapture } from './desktop/capture.js'
import { closeRecording } from './desktop/record.js'
import { captureDir } from './core/config.js'
import { Code, HyprlandError, fail } from './core/errors.js'
import { HyprClient } from './hypr/client.js'
import { HyprEvents } from './hypr/events.js'
import { discoverInstance, listInstances, resolveWaylandSocket } from './hypr/instance.js'
import { luaDispatch, luaValue, runLua } from './hypr/lua.js'
import {
  filterWindows,
  layoutBox,
  readActiveWindow,
  readActiveWorkspace,
  readBinds,
  readConfigErrors,
  readCursorPos,
  readDescriptions,
  readDevices,
  readLayers,
  readMonitors,
  readOption,
  readPlugins,
  readStatus,
  readSubmap,
  readVersion,
  readWindows,
  readWorkspaces,
  readWorkspaceRules,
  readAnimations,
  readDecorations,
  readGlobalShortcuts,
} from './hypr/state.js'
import { ActionLog } from './core/action-log.js'
import { BrowserSession } from './browser/session.js'
import { RdpClient } from './browser/rdp.js'
import { listTabs, pickTarget } from './browser/rdp-target.js'
import { DomReader } from './browser/rdp-dom.js'
import { RequestRecorder } from './browser/rdp-network.js'
import { CookieJar } from './browser/http.js'
import { DebuggerSession } from './browser/rdp-debugger.js'
import { DomWriter } from './browser/rdp-writer.js'
import { SystemReader } from './browser/rdp-system.js'
import { StorageReader } from './browser/rdp-storage.js'
import { A11yReader, A11yPicker, ConsoleListener } from './browser/rdp-a11y.js'
import { ExtraReader } from './browser/rdp-extra.js'
import { evaluateInPage } from './tools/devtools.js'
import { ElementRegistry } from './core/registry.js'
import { StateCache } from './core/state-cache.js'
import { VirtualPointer } from './wayland/virtual-pointer.js'

/** One long-lived service per plugin instance. */
export class HyprlandService {
  #config
  #env
  #log
  #client = null
  #events = null
  #recovered = false
  #pointer = null
  #instance = null
  #disposed = false
  #attachments
  #disposedFlag = false
  #cache = null
  #cacheOff = null
  #registry = new ElementRegistry()
  #browser = null
  #devtools = null
  #recorder = null
  #target = null
  #httpJar = null
  #debugger = null
  #writer = null
  #system = null
  #storage = null
  #webA11y = null
  #extra = null
  #picker = null
  #consoleListener = null
  #actionLog = new ActionLog()

  /**
   * @param {{ config: any, env?: Record<string,string>, log?: (message: string) => void, attachments?: () => any }} options
   */
  constructor(options) {
    this.#config = options.config
    this.#env = options.env ?? process.env
    this.#log = options.log ?? (() => {})
    this.#attachments = options.attachments
  }

  get config() {
    return this.#config
  }

  get env() {
    return this.#env
  }

  get client() {
    return this.#client
  }

  get instance() {
    return this.#instance
  }

  /**
   * The read cache, wired to the event stream.
   *
   * A Hyprland event that can change the shape of the desktop bumps the cache
   * generation, so the next read is fresh without paying for a timer.
   * @returns {StateCache}
   */
  get cache() {
    if (this.#cache) return this.#cache
    const ttlMs = this.#config.perf?.stateCacheMs ?? 150
    this.#cache = new StateCache({ ttlMs })
    const events = this.#events
    if (events) {
      this.#cacheOff = events.onEvent((event) => {
        if (StateCache.changesShape(event?.name)) this.#cache?.invalidate()
      })
    }
    return this.#cache
  }

  /**
   * The Firefox page session, shared by hypr_browser and hypr_read.
   *
   * One session per plugin instance, so a tab selected by one tool is the tab
   * the other reads; it is created lazily and never attaches on its own.
   */
  get browser() {
    if (!this.#browser) this.#browser = new BrowserSession({ config: this.#config })
    return this.#browser
  }

  /** The semantic record of what this plugin did, and what can be put back. */
  get actionLog() {
    return this.#actionLog
  }

  /**
   * The DevTools backend, connected lazily, and the tab this plugin is reading.
   *
   * The connection is created on first use and never on start-up: a plugin that
   * connected at load would fail on every machine without a debuggable Firefox,
   * which is every machine until the caller starts one.
   * @param {{ timeoutMs?: number }} [options]
   */
  async devtools(options = {}) {
    if (!this.#devtools) {
      this.#devtools = new RdpClient({ port: this.#config.devtools?.port ?? 6000, timeoutMs: this.#config.devtools?.requestTimeoutMs ?? 10000 })
    }
    if (!this.#devtools.connected) await this.#devtools.connect(options)
    return this.#devtools
  }

  /**
   * The target this plugin reads, resolved from a tab selector.
   *
   * One target per plugin instance, so the tab a capture selected is the tab the
   * next read reports; a selector re-resolves it instead of silently reading
   * the previous tab.
   * @param {string | number} [selector]
   * @param {{ timeoutMs?: number }} [options]
   */
  async devtoolsTarget(selector, options = {}) {
    const client = await this.devtools(options)
    if (this.#target !== null && (selector === undefined || selector === null || selector === '')) return this.#target
    const tabs = await listTabs(client, options)
    const picked = pickTarget(tabs, selector)
    await picked.target.resolve(options)
    this.#target = picked.target
    return this.#target
  }

  /** The DOM reader for the current target. */
  async devtoolsDom(options = {}) {
    const target = await this.devtoolsTarget(undefined, options)
    return { target, reader: new DomReader(await this.devtools(options), target.actor('inspectorActor')) }
  }

  /** The DOM writer of the current target. */
  async devtoolsWriter(options = {}) {
    const { target, reader } = await this.devtoolsDom(options)
    if (this.#writer !== null) return this.#writer
    this.#writer = new DomWriter({ reader, inspector: target.actor('inspectorActor') })
    return this.#writer
  }

  /** The interactive side of the page's accessibility tree. */
  async devtoolsPicker(options = {}) {
    if (this.#picker !== null) return this.#picker
    const reader = await this.devtoolsA11y(options)
    this.#picker = new A11yPicker({ reader })
    return this.#picker
  }

  /** The console listener of the current target. */
  async devtoolsConsoleListener(options = {}) {
    if (this.#consoleListener !== null) return this.#consoleListener
    const target = await this.devtoolsTarget(undefined, options)
    this.#consoleListener = new ConsoleListener({ client: await this.devtools(options), consoleActor: target.actor('consoleActor') })
    return this.#consoleListener
  }

  /** The remaining reads of the current target: fonts, manifest, simulator. */
  async devtoolsExtra(options = {}) {
    if (this.#extra !== null) return this.#extra
    const client = await this.devtools(options)
    const target = await this.devtoolsTarget(undefined, options)
    const frame = await target.resolve(options)
    this.#extra = new ExtraReader({ client, frame })
    return this.#extra
  }

  /**
   * The accessibility tree of the page ITSELF, not of the desktop.
   *
   * `hypr_a11y` reads AT-SPI, which is the desktop's tree; this reads the tree
   * Firefox builds for the page, which is the one its own accessibility
   * inspector shows.
   */
  async devtoolsA11y(options = {}) {
    if (this.#webA11y !== null) return this.#webA11y
    const client = await this.devtools(options)
    const target = await this.devtoolsTarget(undefined, options)
    const frame = await target.resolve(options)
    this.#webA11y = new A11yReader({ client, frame })
    return this.#webA11y
  }

  /**
   * The storage of the current page: localStorage, sessionStorage, IndexedDB.
   *
   * This build has no storageActor (the frame lists 17 actors and none is one),
   * so the storage is read through the page evaluator, which is the one channel
   * that answers what the page still holds.
   */
  async devtoolsStorage(options = {}) {
    if (this.#storage !== null) return this.#storage
    const client = await this.devtools(options)
    const target = await this.devtoolsTarget(undefined, options)
    const consoleActor = target.actor('consoleActor')
    this.#storage = new StorageReader({
      evaluate: (text, extra = {}) => evaluateInPage(client, consoleActor, text, { timeoutMs: this.#config.devtools?.requestTimeoutMs ?? 15000, ...extra }),
    })
    return this.#storage
  }

  /**
   * The system readers of the current target.
   *
   * Every read here works without a pause or an attach, so the reader is built
   * from the frame itself instead of from a session.
   */
  async devtoolsSystem(options = {}) {
    const target = await this.devtoolsTarget(undefined, options)
    if (this.#system !== null) return this.#system
    const client = await this.devtools(options)
    const frame = await target.resolve(options)
    this.#system = new SystemReader({ client, frame })
    return this.#system
  }

  /**
   * The debugging session of the current target.
   *
   * A session outlives one tool call because attaching and then setting a
   * breakpoint are two calls: a session created per call would attach again
   * for every step, and the page cannot be paused by two at once.
   */
  async debugger(options = {}) {
    const target = await this.devtoolsTarget(undefined, options)
    if (this.#debugger !== null) return this.#debugger
    this.#debugger = new DebuggerSession({ client: await this.devtools(options), thread: target.actor('threadActor') })
    return this.#debugger
  }

  /**
   * The session jar shared by hypr_http calls.
   *
   * A login and the request after it are two tool calls, so the cookie a login
   * earned has to outlive the call that earned it: the jar lives on the
   * service instead of inside one call, and `cookie:true` is what selects it.
   */
  get httpJar() {
    if (!this.#httpJar) this.#httpJar = new CookieJar()
    return this.#httpJar
  }

  /** The network recording of the current target, created once per plugin. */
  async devtoolsRecorder(options = {}) {
    const client = await this.devtools(options)
    const target = await this.devtoolsTarget(undefined, options)
    if (this.#recorder !== null) return this.#recorder
    this.#recorder = new RequestRecorder({
      client,
      target,
      keep: this.#config.devtools?.keepRequests ?? 500,
      bodyLimitBytes: this.#config.devtools?.bodyLimitBytes ?? 8 * 1024 * 1024,
    })
    return this.#recorder
  }

  /** Element ids handed out by the last reads. */
  get registry() {
    return this.#registry
  }

  /**
   * The visible text of the active window, as lines.
   *
   * Used by waits and by verification: "did the toast appear" is a text
   * question, and answering it from the accessibility tree costs no capture.
   */
  async readText(options = {}) {
    const { text } = await import('./a11y.js')
    // Firefox keeps every tab in one accessibility tree, so an unscoped read
    // walks whichever tab comes first and answers about the wrong page. The
    // window title names the active tab, so default the scope to it.
    let title = options.title
    if (title === undefined && options.app === undefined) {
      const active = await this.activeWindow().catch(() => null)
      if (active?.title) title = String(active.title)
    }
    return text(this, { ...options, title })
  }

  /** Read one cached piece of desktop state. */
  cached(key, load, options = {}) {
    return this.cache.read(key, load, options)
  }

  get events() {
    return this.#events
  }

  /** Discover the compositor and start the event stream. */
  async init() {
    if (this.#disposed) fail(Code.INTERNAL, 'The Hyprland service is disposed.')
    await this.#ensure()
    this.#events?.start()
    await this.#recoverOnce()
    return this
  }

/**
   * Put back what a killed process left behind, once per session.
   *
   * A run that is stopped between a change and its undo (a test killed
   * mid-scenario) would otherwise leave the desktop changed forever, and that
   * is how a touchpad stayed disabled.
   */
  async #recoverOnce() {
    if (this.#recovered) return
    this.#recovered = true
    if (this.#config.safety.restoreOnStart !== true) return
    const { recover } = await import('./hypr/ledger.js')
    try {
      const result = await recover(this)
      if (result.recovered.length > 0) {
        process.emitWarning('restored ' + result.recovered.length + ' change(s) a killed run left behind')
      }
    } catch {
      /* recovery never blocks the session */
    }
  }

  /** Refresh the instance after a compositor restart. */
  async rediscover() {
    this.#instance = null
    await this.#ensure()
    return this.#instance
  }

  async #ensure() {
    if (this.#client && this.#instance) {
      return { client: this.#client, instance: this.#instance }
    }
    const instance = await discoverInstance(this.#config, this.#env)
    if (!this.#client || this.#client.socketPath !== instance.socketPath) {
      this.#client = new HyprClient({
        socketPath: instance.socketPath,
        timeouts: { socket: this.#config.timeouts.socket },
      })
    }
    this.#instance = instance
    if (!this.#events) {
      this.#events = new HyprEvents({
        resolvePath: async () => {
          const current = await discoverInstance(this.#config, this.#env)
          this.#instance = current
          this.#client?.setSocketPath(current.socketPath)
          return current.eventSocketPath
        },
        bufferSize: this.#config.events.buffer,
        reconnectMinMs: this.#config.events.reconnectMinMs,
        reconnectMaxMs: this.#config.events.reconnectMaxMs,
      })
    }
    this.#log('using Hyprland instance ' + instance.signature)
    // The connection is established asynchronously, so a dispose that arrives
    // while discoverInstance was still waiting found nothing to close and left the
    // socket open: the tools are built synchronously, and a caller that built
    // them and disposed straight away leaked one connection per call.
    if (this.#disposedFlag) {
      try {
        this.#events?.dispose()
      } catch {
        /* best effort */
      }
      this.#client?.dispose()
      this.#events = null
      this.#client = null
      this.#instance = null
    }
    return { client: this.#client, instance: this.#instance }
  }

  /** Run one request, rediscovering once when the socket is gone. */
  async request(command, options = {}) {
    const { client } = await this.#ensure()
    try {
      return await client.request(command, options)
    } catch (error) {
      if (error instanceof HyprlandError && error.code === Code.HYPRLAND_REFUSED) {
        await this.rediscover()
        return this.#client.request(command, options)
      }
      throw error
    }
  }

  /** Run one JSON request. */
  async json(command, options = {}) {
    const { client } = await this.#ensure()
    try {
      return await client.json(command, options)
    } catch (error) {
      if (error instanceof HyprlandError && error.code === Code.HYPRLAND_REFUSED) {
        await this.rediscover()
        return this.#client.json(command, options)
      }
      throw error
    }
  }

  /** Run one Lua chunk. */
  async lua(code, options = {}) {
    const { client } = await this.#ensure()
    try {
      return await runLua(client, code, options)
    } catch (error) {
      if (error instanceof HyprlandError && error.code === Code.HYPRLAND_REFUSED) {
        await this.rediscover()
        return runLua(this.#client, code, options)
      }
      throw error
    }
  }

  /** Run one dispatcher expression. */
  async dispatchExpression(expression, options = {}) {
    const { client } = await this.#ensure()
    try {
      return await luaDispatch(client, expression, options)
    } catch (error) {
      if (error instanceof HyprlandError && error.code === Code.HYPRLAND_REFUSED) {
        await this.rediscover()
        return luaDispatch(this.#client, expression, options)
      }
      throw error
    }
  }

  /** Reject a mutation while the plugin runs in dry-run mode. */
  assertMutable() {
    if (this.#config.dryRun) {
      fail(Code.DRY_RUN, 'The plugin runs with dryRun: true, so this change was not applied.')
    }
  }

  /** Ask for confirmation through a feature gate (exit/kill). */
  assertAllowed(feature) {
    if (feature === 'exit' && !this.#config.safety.allowExit) {
      fail(Code.BLOCKED, 'Refusing to quit Hyprland: enable safety.allowExit to permit it (quitting would also end this harness session).')
    }
    if (feature === 'kill' && !this.#config.safety.allowKill) {
      fail(Code.BLOCKED, 'Refusing to SIGKILL a window: enable safety.allowKill to permit it.')
    }
  }

  /** Compositor version. */
  version(options = {}) {
    return readVersion(this.#clientFor(options), options)
  }

  #clientFor() {
    if (!this.#client) fail(Code.INTERNAL, 'The Hyprland service is not initialized.')
    return this.#client
  }

  /**
   * Every monitor with logical boxes.
   * Cached: a monitor topology changes only on a monitor event.
   */
  async monitors(options = {}) {
    const { value, cached } = await this.cached(
      'monitors',
      async () => readMonitors(this.#clientFor(), options),
      options,
    )
    if (cached) value.cached = true
    return value
  }

  /** Union of enabled monitor logical boxes. */
  async layoutBox(options = {}) {
    const { monitors } = await this.monitors(options)
    return layoutBox(monitors)
  }

  /** Every workspace. */
  async workspaces(options = {}) {
    const { monitors } = await this.monitors(options)
    const { value: workspaces, cached } = await this.cached(
      'workspaces',
      async () => readWorkspaces(this.#clientFor(), monitors, options),
      options,
    )
    if (cached) Object.defineProperty(workspaces, 'cached', { value: true, enumerable: false })
    return workspaces
  }

  /** Every window. */
  async windows(options = {}) {
    const { monitors } = await this.monitors(options)
    const { value: windows, cached } = await this.cached(
      'windows',
      async () => {
        const active = await readActiveWindow(this.#clientFor(), monitors, options)
        return readWindows(this.#clientFor(), monitors, active?.address, options)
      },
      options,
    )
    const list = options.filter ? filterWindows(windows, options.filter) : windows
    if (cached && !options.filter) return list
    return list
  }

  /** The active window, if any. */
  async activeWindow(options = {}) {
    const { monitors } = await this.monitors(options)
    const { value: window, cached } = await this.cached(
      'activeWindow',
      async () => {
        const focused = await readActiveWindow(this.#clientFor(), monitors, options)
        if (focused) return focused
        // Hyprland reports no active window while a layer surface (the bar, a
        // notification) owns the keyboard. The window the user would return to
        // is still the last one focused on the active workspace, which the
        // client list remembers as focusHistoryID.
        const active = await readActiveWorkspace(this.#clientFor(), monitors, options).catch(() => null)
        const idle = await readWindows(this.#clientFor(), monitors, null, options).catch(() => [])
        const sameWorkspace = idle.filter((item) => String(item.workspace?.id) === String(active?.id))
        const pool = sameWorkspace.length > 0 ? sameWorkspace : idle
        const best = pool
          .filter((item) => Number.isFinite(Number(item.focusHistoryID)))
          .sort((left, right) => Number(left.focusHistoryID) - Number(right.focusHistoryID))[0]
        return best ?? null
      },
      options,
    )
    return cached && window ? { ...window, cached: true } : window
  }

  /** The active workspace. */
  async activeWorkspace(options = {}) {
    const { monitors } = await this.monitors(options)
    const { value: workspace, cached } = await this.cached(
      'activeWorkspace',
      async () => readActiveWorkspace(this.#clientFor(), monitors, options),
      options,
    )
    return cached ? { ...workspace, cached: true } : workspace
  }

  /**
   * Resolve one window selector to the canonical window shape.
   *
   * Hyprland resolves the selector (it owns the RE2 matcher), the address is
   * then looked up in the JSON client list so every tool sees the same
   * normalized object as hypr_state.
   */
  /**
   * Resolve a window selector to the address a dispatcher can use.
   *
   * Hyprland's dispatchers take a selector string and, when it matches nothing,
   * act on the *active* window rather than reporting an error. Passing a caller's
   * string straight through therefore closed, moved or floated a window nobody
   * named. Resolving here turns that into WINDOW_NOT_FOUND.
   * @param {string} selector class:NAME, title:REGEX, address:0x…, activewindow, or a bare 0x address
   * @param {{ signal?: AbortSignal }} [options]
   * @returns {Promise<string>} "address:0x…"
   */
  async windowSelector(selector, options = {}) {
    const window = await this.findWindow(selector, options)
    if (!window) fail(Code.WINDOW_NOT_FOUND, 'No window matched "' + String(selector) + '".')
    return 'address:' + window.address
  }

  async findWindow(selector, options = {}) {
    // hypr_state reports a window as "0x55…", and Hyprland's own selector
    // grammar wants "address:0x55…". Accepting what a caller just read keeps the
    // two tools consistent: hypr_exec already prefixes it.
    const wanted = /^0x[0-9a-f]+$/i.test(String(selector ?? '').trim()) ? 'address:' + String(selector).trim() : selector
    const code =
      'local __w = hl.get_window(' +
      luaValue(wanted) +
      ')\nif __w == nil then return nil end\nreturn __w.address'
    const result = await this.lua(code, options)
    if (!result.ok) fail(Code.HYPRLAND_ACTION_FAILED, result.error ?? 'Failed to resolve the window selector.')
    const address = typeof result.value === 'string' ? result.value : null
    if (!address) return null
    const windows = await this.windows(options)
    return windows.find((window) => window.address === address) ?? null
  }

  /** The active window class (used to pick a paste shortcut). */
  async focusedClass(options = {}) {
    const window = await this.activeWindow(options)
    return window?.class ?? ''
  }

  /** Layer surfaces (cached: only a layer event changes them). */
  async layers(options = {}) {
    const { value, cached } = await this.cached('layers', async () => readLayers(this.#clientFor(), options), options)
    if (cached) value.cached = true
    return value
  }

  /** Input devices. */
  devices(options = {}) {
    return readDevices(this.#clientFor(), options)
  }

  /** Key binds. */
  binds(options = {}) {
    return readBinds(this.#clientFor(), options)
  }

  /** Current submap. */
  submap(options = {}) {
    return readSubmap(this.#clientFor(), options)
  }

  /** Cursor position in logical coordinates. */
  cursorPos(options = {}) {
    return readCursorPos(this.#clientFor(), options)
  }

  /** Config parse errors. */
  configErrors(options = {}) {
    return readConfigErrors(this.#clientFor(), options)
  }

  /** Loaded Hyprland plugins. */
  plugins(options = {}) {
    return readPlugins(this.#clientFor(), options)
  }

  /** Every animation the config sets, with the value each one holds. */
  animations(options = {}) {
    return readAnimations(this.#clientFor(), options)
  }

  /** The workspace rules Hyprland holds now. */
  workspaceRules(options = {}) {
    return readWorkspaceRules(this.#clientFor(), options)
  }

  /** Every config option with metadata. */
  descriptions(options = {}) {
    return readDescriptions(this.#clientFor(), options)
  }

  /** One config option as hyprctl reports it. */
  option(name, options = {}) {
    return readOption(this.#clientFor(), name, options)
  }

  /** Window decorations. */
  decorations(window, options = {}) {
    return readDecorations(this.#clientFor(), window, options)
  }

  /** Global shortcuts applications registered. */
  globalShortcuts(options = {}) {
    return readGlobalShortcuts(this.#clientFor(), options)
  }

  /** Internal status. */
  status(options = {}) {
    return readStatus(this.#clientFor(), options)
  }

  /**
   * Whether the session is locked (a session-lock client owns the seat).
   * Input injection still reaches the compositor but is delivered to the lock
   * surface, so clicks and keys cannot reach application windows.
   */
  async locked(options = {}) {
    try {
      const reply = await this.json('j/locked', options)
      return reply?.locked === true
    } catch {
      return false
    }
  }

  /** Every known instance. */
  instances() {
    return listInstances(this.#config, this.#env)
  }

  /** Ensure the virtual pointer exists. */
  async pointer(options = {}) {
    if (!this.#config.input.enabled) {
      fail(Code.INPUT_UNAVAILABLE, 'Synthetic input is disabled by the "input.enabled" option.')
    }
    if (!this.#pointer) {
      const socket = await resolveWaylandSocket(this.#config, this.#env)
      this.#pointer = new VirtualPointer(socket)
    }
    await this.#pointer.ensure(options.signal)
    return this.#pointer
  }

  /** Whether synthetic pointer input is currently available. */
  async inputStatus(options = {}) {
    try {
      const pointer = await this.pointer(options)
      return { available: pointer.ready, protocol: 'zwlr_virtual_pointer_manager_v1' }
    } catch (error) {
      return { available: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  /**
   * Capture the screen.
   * @param {{ target?: 'monitor'|'window'|'region'|'all', monitor?: string, window?: string, region?: any, scale?: number|'native', format?: string, quality?: number, save?: boolean, signal?: AbortSignal }} options
   */
  async capture(options = {}) {
    const socket = await resolveWaylandSocket(this.#config, this.#env)
    const target = options.target ?? 'monitor'
    const format = options.format ?? this.#config.capture.format
    const scale = options.scale === 'native' ? 'native' : (options.scale ?? this.#config.capture.scale)
    const quality = options.quality ?? this.#config.capture.quality
    const common = {
      waylandSocket: socket,
      env: this.#env,
      scale,
      format,
      quality,
      timeoutMs: this.#config.timeouts.capture,
      maxBytes: this.#config.capture.maxBytes,
      signal: options.signal,
    }
    let result
    let frame
    if (target === 'monitor') {
      const { monitors, focused } = await this.monitors(options)
      const monitor = options.monitor
        ? monitors.find((item) => item.name === options.monitor || String(item.id) === String(options.monitor))
        : focused
      if (!monitor) fail(Code.INVALID_ARGUMENT, 'No monitor matched "' + String(options.monitor ?? 'focused') + '".')
      result = await capture({ ...common, monitor: monitor.name })
      frame = { x: monitor.box.x, y: monitor.box.y, w: monitor.box.w, h: monitor.box.h }
    } else if (target === 'window') {
      if (!options.window) fail(Code.INVALID_ARGUMENT, 'target "window" requires a window selector.')
      const window = await this.findWindow(options.window, options)
      if (!window) fail(Code.WINDOW_NOT_FOUND, 'No window matched "' + options.window + '".')
      if (window.visible !== true) {
        fail(
          Code.CAPTURE_FAILED,
          'Window "' + options.window + '" is not visible right now (hidden, minimized or on a hidden special workspace), so grim cannot read its geometry. Focus its workspace first, or capture the monitor instead.',
        )
      }
      const at = window.at ?? { x: 0, y: 0 }
      const size = window.size ?? { w: 0, h: 0 }
      const width = Number(size.w ?? size.x ?? 0)
      const height = Number(size.h ?? size.y ?? 0)
      const { monitors } = await this.monitors(options)
      const visibleOnScreen = monitors.some((monitor) => {
        const box = monitor.box
        return (
          at.x < box.x + box.w &&
          at.y < box.y + box.h &&
          at.x + width > box.x &&
          at.y + height > box.y
        )
      })
      if (!visibleOnScreen) {
        fail(
          Code.CAPTURE_FAILED,
          'Window "' + options.window + '" sits outside every monitor (a scrolling or tiled layout can place it off screen), so grim cannot read it. Move the window into view first, or capture the monitor.',
        )
      }
      result = await capture({ ...common, region: { x: at.x, y: at.y, w: width, h: height } })
      frame = { x: at.x, y: at.y, w: width, h: height }
    } else if (target === 'region') {
      const region = options.region
      if (!region) fail(Code.INVALID_ARGUMENT, 'target "region" requires region {x,y,w,h}.')
      result = await capture({ ...common, region })
      frame = { x: Number(region.x), y: Number(region.y), w: Number(region.w), h: Number(region.h) }
    } else if (target === 'all') {
      result = await capture(common)
      const box = await this.layoutBox(options)
      frame = { x: box.x, y: box.y, w: box.w, h: box.h }
    } else {
      fail(Code.INVALID_ARGUMENT, 'Unknown capture target "' + target + '". Use monitor, window, region or all.')
    }
    let path = null
    if (options.save !== false && this.#config.capture.keepFiles !== 0) {
      path = await saveCapture(captureDir(this.#config, this.#env), result)
      await pruneCaptures(captureDir(this.#config, this.#env), this.#config.capture.keepFiles)
    }
    return { ...result, frame, path, target }
  }

  /** Scroll at the pointer, with an explicit axis source. */
  async scrollPointer(options, signal) {
    const pointer = await this.pointer({ signal })
    return pointer.scroll(options, signal)
  }

  /** Save one captured image as a durable attachment. */
  async attachImage(captureResult, name) {
    const attachments = this.#attachments?.()
    if (!attachments) return undefined
    const format = captureResult.format ?? 'jpeg'
    const mediaType =
      captureResult.mediaType ??
      (format === 'png' ? 'image/png' : format === 'webp' ? 'image/webp' : format === 'jpeg' ? 'image/jpeg' : 'image/png')
    const extension = format === 'jpeg' ? 'jpg' : format
    try {
      const refs = await attachments.saveImages([
        { data: captureResult.data, mediaType, name: name ?? 'hyprland-look.' + extension },
      ])
      const ref = refs?.[0]
      return ref && typeof ref.attachmentId === 'string' ? ref : undefined
    } catch {
      return undefined
    }
  }

  /** Dispose every connection and child process. */
  // dispose is async so the browser session really ends: a void call left the
  // BiDi session open, and the next attach failed with BROWSER_BUSY until
  // Firefox was restarted, which also reopened every tab.
  async dispose() {
    if (this.#disposedFlag) return
    this.#disposedFlag = true
    // A recording is a child process: leaving it behind records to a path the
    // plugin no longer knows about.
    closeRecording(this)
    this.#disposed = true
    try {
      this.#cacheOff?.()
    } catch {
      /* best effort */
    }
    try {
      this.#events?.dispose()
    } catch {
      /* best effort */
    }
    this.#cache = null
    this.#registry.clear()
    this.#actionLog.clear()
    // Awaited, not fired and forgotten: session.end is a request, and a
    // process that exits first leaves Firefox holding the session until it is
    // restarted.
    try {
      await this.#browser?.detach()
    } catch {
      /* best effort */
    }
    this.#browser = null
    // The DevTools connection is closed beside the BiDi one, for the same
    // reason: a socket left open keeps the process alive after the plugin ends.
    try {
      this.#recorder?.stop()
    } catch {
      /* best effort */
    }
    this.#recorder = null
    this.#target = null
    this.#httpJar = null
    // A page left paused stays frozen after the plugin ends, so the session is
    // detached and the page resumed before the connection closes.
    try {
      await this.#debugger?.detach()
    } catch {
      /* best effort */
    }
    this.#debugger = null
    this.#writer = null
    this.#system = null
    this.#storage = null
    this.#webA11y = null
    this.#extra = null
    this.#picker = null
    this.#consoleListener = null
    try {
      this.#devtools?.close()
    } catch {
      /* best effort */
    }
    this.#devtools = null
    try {
      this.#pointer?.close()
    } catch {
      /* best effort */
    }
    // The resident bridge is a module-level singleton: nothing else closes it,
    // so a plugin reload would leave one python process per reload behind.
    try {
      void import('./a11y/client.js').then(({ closeBridges }) => closeBridges()).catch(() => {})
    } catch {
      /* best effort */
    }
    this.#client?.dispose()
    this.#client = null
    this.#events = null
    this.#pointer = null
  }
}

/** Default capture directory. */
function joinCaptureDir(env) {
  const { cacheDir } = envHelpers()
  return cacheDir(env) + '/captures'
}

function envHelpers() {
  // Imported lazily so the module graph stays acyclic for tests.
  return globalThis.__dshHyprlandConfigHelpers ?? {}
}