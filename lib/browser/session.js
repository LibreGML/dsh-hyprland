/**
 * One Firefox window, driven through BiDi.
 *
 * The session owns the transport, remembers which browsing context (tab) is the
 * one the user is looking at, and answers the questions the tools ask: what does
 * this page say, which element is which, click that one, fill this field, wait
 * until that text appears. Every write is read back before it is reported as
 * done, so a caller never has to trust "it probably worked".
 * @module dsh-hyprland/browser/session
 */
import { Code, fail } from '../core/errors.js'
import {
  DESCRIBE_DECLARATION,
  FILL_SOURCE,
  MUTATIONS_SOURCE,
  OBSERVER_SOURCE,
  READ_SOURCE,
  SCROLL_INTO_VIEW_SOURCE,
  chooseElement,
  pickElements,
  toElement,
} from './dom.js'
import { BidiTransport, deserialize } from './transport.js'

/** A keystroke name for one character, for input.performActions. */
const KEY_NAMES = {
  ' ': ' ',
  '\n': 'Enter',
  '\t': 'Tab',
  '\b': 'Backspace',
  '\u007f': 'Delete',
  '\u001b': 'Escape',
}

function escapeForScript(value) {
  return JSON.stringify(value)
}

export class BrowserSession {
  #transport
  #context = null
  #config

  constructor({ config, transport, context = null }) {
    this.#config = config
    this.#transport = transport ?? new BidiTransport({ port: config?.browser?.port ?? 9222, timeoutMs: config?.browser?.timeoutMs ?? 15000 })
    // A session can be created for a tab the caller already knows: reading it
    // does not have to pick the tab the user is looking at.
    this.#context = context
  }

  get transport() {
    return this.#transport
  }

  get attached() {
    return this.#transport.connected
  }

  /** Attach and pick the tab the user is looking at. */
  async attach(options = {}) {
    await this.#transport.attach(options)
    await this.#transport.send('session.subscribe', {
      events: ['browsingContext.navigationStarted', 'browsingContext.load', 'browsingContext.domContentLoaded', 'browsingContext.userPromptOpened'],
    }, { timeoutMs: 4000 }).catch(() => null)
    const tree = await this.#tree(options)
    const context = this.#pickContext(tree, options.tab)
    if (!context) fail(Code.BROWSER_FAILED, 'The browser has no browsing context (tab) to drive.')
    this.#context = context.context
    await this.#installObserver(options)
    return {
      sessionId: this.#transport.sessionId,
      tabs: tree.contexts,
      tab: { id: context.context, url: context.url, title: context.title },
    }
  }

  async #tree(options = {}) {
    const reply = await this.#transport.send('browsingContext.getTree', { maxDepth: 2 }, { signal: options.signal })
    const contexts = []
    const visit = (node) => {
      if (!node) return
      if (node.context) contexts.push({ context: node.context, url: node.url, title: node.title, children: node.children?.length ?? 0, userContext: node.userContext })
      for (const child of node.children ?? []) visit(child)
    }
    for (const node of reply.contexts ?? []) visit(node)
    return { contexts }
  }

  #pickContext(tree, wanted) {
    const tabs = tree.contexts.filter((item) => item.children === 0)
    if (tabs.length === 0) return null
    if (wanted !== undefined && wanted !== '') {
      const needle = String(wanted).toLowerCase()
      const index = Number(wanted)
      if (Number.isInteger(index) && index >= 0 && index < tabs.length) return tabs[index]
      const byUrl = tabs.find((tab) => String(tab.url ?? '').toLowerCase().includes(needle))
      if (byUrl) return byUrl
      const byTitle = tabs.find((tab) => String(tab.title ?? '').toLowerCase().includes(needle))
      if (byTitle) return byTitle
      fail(Code.INVALID_ARGUMENT, 'No tab matched "' + wanted + '". Tabs: ' + tabs.map((tab, order) => order + ':' + String(tab.title ?? '').slice(0, 40)).join(', '))
    }
    return tabs[0]
  }

  /** Switch the controlled tab. */
  async select(tab, options = {}) {
    const tree = await this.#tree(options)
    const context = this.#pickContext(tree, tab)
    if (!context) fail(Code.BROWSER_FAILED, 'No tab matched.')
    this.#context = context.context
    return { id: context.context, url: context.url, title: context.title }
  }

  async #contextId(options = {}) {
    if (this.#context !== null) return this.#context
    const tree = await this.#tree(options)
    const context = this.#pickContext(tree)
    if (!context) fail(Code.BROWSER_FAILED, 'The browser has no option to drive.')
    this.#context = context.context
    return this.#context
  }

  async #call(functionDeclaration, args = [], options = {}) {
    const context = await this.#contextId(options)
    const reply = await this.#transport.send(
      'script.callFunction',
      {
        functionDeclaration,
        target: { context },
        arguments: args.map((value) => {
          if (typeof value === 'number') return { type: 'number', value }
          if (typeof value === 'boolean') return { type: 'boolean', value }
          return { type: 'string', value: String(value) }
        }),
        awaitPromise: true,
        resultOwnership: 'root',
      },
      { signal: options.signal, timeoutMs: this.#config?.browser?.timeoutMs ?? 15000 },
    )
    // script.callFunction answers with {type:'success', result: RemoteValue};
    // the RemoteValue is the one thing here that needs decoding.
    if (!reply || reply.type !== 'success') {
      const text = reply?.exceptionDetails?.text ?? reply?.error ?? 'the page did not answer'
      fail(Code.BROWSER_FAILED, 'The page evaluated with an exception: ' + String(text).slice(0, 300))
    }
    return deserialize(reply.result)
  }

  async #installObserver(options = {}) {
    await this.#call(OBSERVER_SOURCE, [], options).catch(() => null)
  }

  /** What the page says: lines, elements, tables, modal. */
/**
   * Resolve when one of the given events arrives on this tab.
   *
   * The session already subscribes navigationStarted, load and
   * domContentLoaded on attach, so a wait on them costs nothing extra: a
   * poll of the URL also answers "did it load" only after the page settled,
   * and misses a navigation that started and finished inside one poll.
   * @param {string[]} names the event methods to wait for
   * @param {{ timeoutMs?: number, signal?: AbortSignal }} [options]
   * @returns {Promise<{ method: string, params: any, elapsedMs: number } | null>}
   */
  async waitEvent(names, options = {}) {
    const wanted = new Set((Array.isArray(names) ? names : [names]).map((name) => String(name)))
    const timeoutMs = Math.max(100, Math.min(60000, Number(options.timeoutMs) || 8000))
    const started = Date.now()
    return new Promise((resolve, reject) => {
      let settled = false
      let unsubscribe = () => {}
      const finish = (value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        options.signal?.removeEventListener('abort', onAbort)
        unsubscribe()
        resolve(value)
      }
      const onAbort = () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        unsubscribe()
        const error = new Error('The operation was aborted.')
        error.name = 'AbortError'
        reject(error)
      }
      const timer = setTimeout(() => finish(null), timeoutMs)
      if (options.signal?.aborted) {
        onAbort()
        return
      }
      options.signal?.addEventListener('abort', onAbort, { once: true })
      unsubscribe = this.#transport.onEvent((event) => {
        if (!event || typeof event !== 'object') return
        if (!wanted.has(String(event.method ?? ''))) return
        // Firefox reports every tab on one socket, so an unscoped wait
        // resolved on a navigation in whichever tab came first.
        const context = event.params?.context ?? null
        if (this.#context && context !== null && String(context) !== String(this.#context)) return
        finish({ method: String(event.method), params: deserialize(event.params ?? null), elapsedMs: Date.now() - started })
      })
    })
  }

  async describe(options = {}) {
    const value = await this.#call(DESCRIBE_DECLARATION, [{ maxText: options.maxLines ?? 400, maxElements: options.maxElements ?? 120, bandPx: options.bandPx ?? 6 }], options)
    const viewport = options.viewport
    const elements = (value?.elements ?? []).map((descriptor) => toElement(descriptor, { viewport }))
    return {
      url: value?.url ?? null,
      title: value?.title ?? null,
      readyState: value?.readyState ?? null,
      scroll: value?.scroll ?? null,
      lines: (value?.lines ?? []).map((line, index) => ({ index, text: line.text, role: line.role, tag: line.tag, rect: line.rect })),
      elements,
      tables: value?.tables ?? [],
      modal: value?.modal ?? { present: false },
      mutations: value?.mutations ?? 0,
    }
  }

  /** Scroll one element into view and return its fresh viewport rectangle. */
  async scrollTo(index, options = {}) {
    return this.#call(SCROLL_INTO_VIEW_SOURCE, [Number(index)], options)
  }

  /** Read one element's current value and state. */
  async readElement(index, options = {}) {
    return this.#call(READ_SOURCE, [Number(index)], options)
  }

  /**
   * Click one element with real pointer input.
   *
   * The click goes through BiDi input.performActions at the element's viewport
   * centre, which is what a user does, so frameworks and hit testing behave
   * normally. The result is verified by a DOM mutation, a navigation or a state
   * change, never assumed.
   */
  /**
   * Move the pointer over one element without pressing a button.
   *
   * BiDi has no hover primitive: the move is a pointer action whose only step
   * is pointerMove. The tool passed -1 to click() instead, and -1 is not a
   * valid index, so every hover failed with STALE_ELEMENT.
   */
  async hover(index, options = {}) {
    const rect = await this.scrollTo(index, options)
    if (!rect || rect.w <= 0 || rect.h <= 0) fail(Code.STALE_ELEMENT, 'Element ' + index + ' has no visible box any more.')
    const x = Math.round(rect.x + rect.w / 2)
    const y = Math.round(rect.y + rect.h / 2)
    const stateBefore = await this.readElement(index, options)
    await this.#transport.send(
      'input.performActions',
      {
        context: await this.#contextId(options),
        actions: [
          {
            type: 'pointer',
            id: 'mouse',
            parameters: { pointerType: 'mouse' },
            actions: [{ type: 'pointerMove', x, y, origin: 'viewport', duration: 0 }],
          },
        ],
      },
      { signal: options.signal },
    )
    const stateAfter = await this.readElement(index, options)
    return { hovered: true, rect, x, y, stateBefore: stateBefore?.value ?? null, stateAfter: stateAfter?.value ?? null }
  }

  async click(index, options = {}) {
    // The observer lives in the page and dies with a navigation, so it is
    // installed again before the counter is read.
    await this.#call(OBSERVER_SOURCE, [], options).catch(() => null)
    const before = await this.#call(MUTATIONS_SOURCE, [], options)
    const rect = await this.scrollTo(index, options)
    if (!rect || rect.w <= 0 || rect.h <= 0) fail(Code.STALE_ELEMENT, 'Element ' + index + ' has no visible box any more.')
    const x = Math.round(rect.x + rect.w / 2)
    const y = Math.round(rect.y + rect.h / 2)
    const stateBefore = await this.readElement(index, options)
    await this.#transport.send(
      'input.performActions',
      {
        context: await this.#contextId(options),
        actions: [
          {
            type: 'pointer',
            id: 'mouse',
            parameters: { pointerType: 'mouse' },
            actions: [
              { type: 'pointerMove', x, y, origin: 'viewport', duration: 0 },
              { type: 'pointerDown', button: 0 },
              { type: 'pointerUp', button: 0 },
            ],
          },
        ],
      },
      { signal: options.signal },
    ).catch((error) => {
      fail(Code.BROWSER_FAILED, 'input.performActions failed: ' + String(error?.message ?? error))
    })
    const change = await this.#awaitChange(index, before, stateBefore, options)
    return {
      x,
      y,
      rect,
      verified: change.changed,
      mutationsBefore: before,
      mutationsAfter: change.mutations,
      state: change.state,
    }
  }

  async #awaitChange(index, mutationBefore, stateBefore, options = {}) {
    const deadline = Date.now() + Math.max(150, Math.min(2000, Number(options.settleMs) || 500))
    let mutations = mutationBefore
    let state = stateBefore
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 60))
      mutations = await this.#call(MUTATIONS_SOURCE, [], options).catch(() => mutations)
      state = await this.readElement(index, options).catch(() => state)
      const changed =
        mutations > mutationBefore ||
        (state && stateBefore && (state.value !== stateBefore.value || state.checked !== stateBefore.checked))
      if (changed) return { mutations, changed: true, state }
    }
    return { mutations, changed: false, state }
  }

  /** Fill one field with the events a real keystroke fires, then read it back. */
  async fill(index, text, options = {}) {
    const result = await this.#call(FILL_SOURCE, [Number(index), String(text)], options)
    const after = await this.readElement(index, options)
    const value = after?.value ?? result?.value ?? null
    return {
      ok: result?.ok === true && String(value ?? '') === String(text),
      wrote: String(text),
      value,
      error: result?.error ?? null,
      ...(result?.options ? { options: result.options } : {}),
    }
  }

  /**
   * Type ASCII text as real key events.
   *
   * Text outside ASCII cannot be produced reliably from key names, so it falls
   * back to `fill` on a focused field: the value still arrives, and the caller
   * is told which method was used.
   */
  async type(index, text, options = {}) {
    const value = String(text)
    if (/^[\x20-\x7e\n\t]*$/.test(value)) {
      await this.scrollTo(index, options)
      await this.#focus(index, options)
      const actions = []
      for (const character of value) {
        const name = KEY_NAMES[character] ?? character
        actions.push({ type: 'keyDown', value: name })
        actions.push({ type: 'keyUp', value: name })
      }
      await this.#transport.send(
        'input.performActions',
        { context: await this.#contextId(options), actions: [{ type: 'key', id: 'keyboard', actions }] },
        { signal: options.signal },
      )
      const after = await this.readElement(index, options)
      return { method: 'keys', value: after?.value ?? null, verified: String(after?.value ?? '').includes(value) }
    }
    const filled = await this.fill(index, value, options)
    return { method: 'fill', value: filled.value, verified: filled.ok }
  }

  async #focus(index, options = {}) {
    await this.#transport.send(
      'script.callFunction',
      {
        functionDeclaration: '(index) => { const node = window.__dsh.nodes[index]; if (node) { node.focus(); return true } return false }',
        target: { context: await this.#contextId(options) },
        arguments: [{ type: 'number', value: Number(index) }],
        awaitPromise: true,
      },
      { signal: options.signal },
    )
  }

  /** Select one option of a select element. */
  async selectOption(index, value, options = {}) {
    const filled = await this.fill(index, value, options)
    return { selected: filled.value, options: filled.options, verified: filled.ok }
  }

  /** Navigate the controlled tab. */
  async goto(url, options = {}) {
    const context = await this.#contextId(options)
    const reply = await this.#transport.send(
      'browsingContext.navigate',
      { context, url: String(url), wait: options.wait ?? 'complete' },
      { signal: options.signal, timeoutMs: this.#config?.browser?.timeoutMs ?? 15000 },
    )
    return { url: String(url), navigatedTo: reply.url ?? String(url), id: reply.navigation ?? null }
  }

  /**
   * Evaluate a user expression in the page.
   *
   * BiDi wants a function *declaration*, not a statement: an expression is
   * wrapped as `() => (expr)`, and something that already looks like a
   * function declaration is passed through. Without the wrapper the engine tries
   * to call the expression's last value, which fails on a plain expression.
   */
  async evaluate(expression, options = {}) {
    const source = String(expression).trim()
    if (source === '') fail(Code.INVALID_ARGUMENT, 'evaluate needs a non-empty expression.')
    const looksLikeFunction = /^(async\s+)?(function\b|\([^)]*\)\s*=>|\w+\s*=>)/.test(source)
    return this.#call(looksLikeFunction ? source : '() => (' + source + ')', [], options)
  }

  /**
   * Wait until a text is visible, gone, or until the page stops changing.
   * A timeout is an ordinary answer, never an error.
   */
  async waitForText(text, mode, timeoutMs, options = {}) {
    const wanted = String(text)
    const deadline = Date.now() + Math.max(1, Math.min(60000, Number(timeoutMs) || 5000))
    const started = Date.now()
    let seen = null
    while (Date.now() < deadline) {
      const page = await this.describe({ maxLines: 600, maxElements: 0 }).catch(() => null)
      const hit = page ? page.lines.find((line) => String(line.text).includes(wanted)) ?? null : null
      seen = hit
      if (mode === 'appear' && hit) return { matched: true, elapsedMs: Date.now() - started, line: hit }
      if (mode === 'disappear' && !hit) return { matched: true, elapsedMs: Date.now() - started }
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    return { matched: false, elapsedMs: Date.now() - started, line: seen }
  }

  /** Wait until the page has been mutation-free for a while. */
  async waitIdle(idleMs, timeoutMs, options = {}) {
    const deadline = Date.now() + Math.max(1, Math.min(60000, Number(timeoutMs) || 8000))
    const quiet = Math.max(50, Number(idleMs) || 500)
    const started = Date.now()
    let last = -1
    let lastChange = Date.now()
    while (Date.now() < deadline) {
      const mutations = await this.#call(MUTATIONS_SOURCE, [], options).catch(() => last)
      if (mutations !== last) {
        last = mutations
        lastChange = Date.now()
      }
      if (Date.now() - lastChange >= quiet) return { idle: true, elapsedMs: Date.now() - started, mutations: last }
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    return { idle: false, elapsedMs: Date.now() - started, mutations: last }
  }

  /** Answer a native prompt (alert / confirm / beforeunload). */
  async handlePrompt(accept, text, options = {}) {
    const context = await this.#contextId(options)
    await this.#transport.send(
      'browsingContext.handleUserPrompt',
      // accept is sent explicitly: omitting it for a dismissal left the field
      // out, Firefox took its own default, and confirm() returned true where
      // the caller asked to decline. Measured: accept:false answered "确认:yes".
      { context, accept: accept !== false, ...(text === undefined ? {} : { userText: String(text) }) },
      { signal: options.signal },
    )
    return { accepted: accept !== false, userText: text ?? null }
  }

  detach() {
    // #context is cleared before the transport goes: the statement after a
    // return never ran, so a detached session kept the old context id.
    this.#context = null
    return this.#transport.detach()
  }
}

export { escapeForScript, chooseElement, pickElements }
