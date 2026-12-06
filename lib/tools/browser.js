/**
 * hypr_browser: drive a Firefox page through WebDriver BiDi.
 * @module dsh-hyprland/tools/browser
 */
import { enable, status } from '../browser/activate.js'
import { snapshotContext, snapshotPage } from '../core/action-log.js'
import { chooseElement, pickElements } from '../browser/dom.js'
import { BrowserSession } from '../browser/session.js'
import { Code, fail } from '../core/errors.js'
import { classify, guard as riskGuard } from '../safety/risk.js'
import { OUTPUT_SCHEMA, guard, renderValue, toolParameters } from './helpers.js'

const ACTIONS = [
  'status',
  'enable',
  'attach',
  'detach',
  'tabs',
  'select',
  'tree',
  'text',
  'find',
  'tables',
  'click',
  'fill',
  'type',
  'key',
  'select-option',
  'check',
  'scroll',
  'hover',
  'wait',
  'evaluate',
  'open',
  'reload',
  'back',
  'forward',
  'prompt',
]

const DESCRIPTION =
  'Read and drive the page inside Firefox through WebDriver BiDi, which is the only channel that sees the DOM: ' +
  '"status" reports whether the agent is reachable and where the profile is; "enable" (confirm:true) relaunches ' +
  'Firefox with the debugging port and reopens the page that was visible; "text" returns what the page says, and ' +
  '"tree"/"find" return the DOM elements with an id (tabs and frames are "tabs"); ' +
  '"click"/"fill"/"type"/"key"/"select-option"/"check"/"scroll"/"hover" act on one element and report whether ' +
  'anything changed; "wait" waits for text, an element state, an idle page, a navigation to start or the page to ' +
  'finish loading; "prompt" answers a native ' +
  'alert/confirm/prompt, which stays open until it is accepted or dismissed. ' +
  'A control whose label means delete/remove/reset is refused without confirm:true.'

export function createBrowserTool(toolkit) {
  const { service } = toolkit
  const getSession = () => service.browser

  return {
    name: 'hypr_browser',
    description: DESCRIPTION,
    parameters: toolParameters({
      action: { type: 'string', enum: ACTIONS, required: true },
      port: { type: 'integer', description: 'Remote Agent port (default browser.port, 9222).' },
      profile: { type: 'string', description: 'Firefox profile directory (default: auto-detected).' },
      confirm: { type: 'boolean', description: 'Allow enable (restart Firefox) and a destructive click.' },
      force: { type: 'boolean', description: 'enable: restart even when the agent already answers (clears a session another client holds).' },
      url: { type: 'string', description: 'open: the URL to navigate to. enable: the page to reopen.' },
      tab: { type: 'string', description: 'Tab selector: an index, a title substring or a URL substring.' },
      query: { type: 'string', description: 'Keep elements whose label/value contains this text.' },
      role: { type: 'string', description: 'Keep elements with this role, e.g. button, textbox, link, checkbox.' },
      index: { type: 'integer', description: 'Which match to use when several are equally good (default 0).' },
      id: { type: 'string', description: 'Element id from hypr_browser find or hypr_read (el:<n>:<m>).' },
      text: { type: 'string', description: 'fill/type: the text to write. wait: the text to wait for.' },
      value: { type: 'string', description: 'select-option: the option value or label.' },
      key: { type: 'string', description: 'key: the key to press, e.g. Enter, Escape, Tab, Ctrl+S.' },
      mode: { type: 'string', enum: ['appear', 'disappear', 'idle', 'visible', 'gone', 'navigation', 'load'], description: 'wait: what to wait for; "navigation" for a new navigation to start, "load" for the page to finish loading.' },
      deltaY: { type: 'number', description: 'scroll: vertical pixels (positive scrolls down).' },
      deltaX: { type: 'number', description: 'scroll: horizontal pixels.' },
      maxLines: { type: 'integer', description: 'Maximum text lines to return (default 120).' },
      maxElements: { type: 'integer', description: 'Maximum elements to return (default 80).' },
      expression: { type: 'string', description: 'evaluate: a JavaScript expression evaluated in the page (allowed unless browser.allowEval is false).' },
      accept: { type: 'boolean', description: 'prompt: accept (default true) or dismiss the native dialog.' },
      timeoutMs: { type: 'integer', description: 'Deadline in milliseconds (default 8000).' },
      full: { type: 'boolean', description: 'Return the whole page instead of the filtered view.' },
    }),
    output: { schema: OUTPUT_SCHEMA, render: renderValue },
    async execute(args, exec) {
      return guard(async () => {
        await service.init()
        const action = String(args.action)
        // Validated before anything is started: an unknown action used to reach
        // the browser first and then report BROWSER_FAILED, which blamed the
        // browser for a bad argument.
        if (!ACTIONS.includes(action)) {
          fail(Code.INVALID_ARGUMENT, 'Unknown browser action "' + action + '". Use: ' + ACTIONS.join(', ') + '.')
        }
        const port = Number(args.port) || service.config.browser?.port || 9222
        if (action === 'status') {
          return { action, ...(await status({ port, profile: args.profile })) }
        }
        if (action === 'enable') {
          if (service.config.dryRun) return { dryRun: true, would: { action, port } }
          return {
            action,
            ...(await enable(service, {
              port,
              profile: args.profile,
              confirm: args.confirm === true,
              force: args.force === true,
              url: args.url,
              signal: exec.signal,
              attach: async () => {
                try {
                  await getSession().attach({ signal: exec.signal })
                  // A restarted Firefox can come back on about:blank; the tab
                  // the user was on is the one to reopen.
                  const page = await getSession().describe({ maxElements: 0, signal: exec.signal }).catch(() => null)
                  if (page && (!page.url || page.url === 'about:blank') && args.url) {
                    await getSession().goto(String(args.url), { signal: exec.signal }).catch(() => null)
                  }
                  return true
                } catch {
                  try {
                    await getSession().detach()
                  } catch {
                    /* already gone */
                  }
                  return false
                }
              },
            })),
          }
        }
        const browser = getSession()
        if (action === 'detach') {
          await browser.detach()
          return { action, detached: true }
        }
        if (action === 'attach') {
          return { action, ...(await browser.attach({ tab: args.tab, signal: exec.signal })) }
        }
        if (!browser.attached) {
          await browser.attach({ tab: args.tab, signal: exec.signal })
        }
        if (action === 'tabs') {
          const reply = await browser.transport.send('browsingContext.getTree', { maxDepth: 2 }, { signal: exec.signal })
          return { action, contexts: reply.contexts ?? [] }
        }
        if (action === 'tree') {
          // The DOM, not the tab list: browsingContext.getTree returns the
          // browsing contexts (one per tab and frame), so "tree" was a second
          // "tabs" and never reported a single element. A caller that asked
          // for the document got children: [] with no error.
          const page = await browser.describe({ maxLines: 0, maxElements: Math.max(1, Math.min(4000, Number(args.maxElements) || 200)), signal: exec.signal })
          const wanted = String(args.query ?? '').toLowerCase()
          const role = String(args.role ?? '').toLowerCase()
          let elements = page.elements
          // find filters the same way, so tree follows the same grammar.
          if (role !== '') elements = elements.filter((element) => String(element.role ?? '').toLowerCase().includes(role))
          if (wanted !== '') elements = elements.filter((element) => String(element.name ?? element.text ?? '').toLowerCase().includes(wanted))
          const contexts = (await browser.transport.send('browsingContext.getTree', { maxDepth: 2 }, { signal: exec.signal })).contexts ?? []
          return {
            action,
            url: page.url,
            title: page.title,
            readyState: page.readyState,
            count: elements.length,
            total: page.elements.length,
            elements: elements.slice(0, Math.max(1, Number(args.maxElements) || 200)),
            contexts,
          }
        }
        if (action === 'select') {
          return { action, ...(await browser.select(args.tab, { signal: exec.signal })) }
        }
        if (action === 'open') {
          const url = String(args.url ?? '')
          if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) fail(Code.INVALID_ARGUMENT, 'open needs an absolute URL, e.g. https://…')
          return { action, ...(await browser.goto(url, { signal: exec.signal })) }
        }
        if (action === 'reload') {
          const page = await browser.describe({ maxElements: 0, signal: exec.signal })
          return { action, ...(await browser.goto(page.url, { signal: exec.signal })) }
        }
        if (action === 'back' || action === 'forward') {
          return { action, ...(await pageHistory(browser, action === 'back' ? -1 : 1, exec)) }
        }
        if (action === 'prompt') {
          return { action, ...(await browser.handlePrompt(args.accept !== false, args.text, { signal: exec.signal })) }
        }
        if (action === 'evaluate') {
          if (service.config.browser?.allowEval !== true) {
            fail(Code.BLOCKED, 'Refusing to evaluate JavaScript in the page: browser.allowEval is set to false.')
          }
          const expression = String(args.expression ?? '')
          if (expression.trim() === '') fail(Code.INVALID_ARGUMENT, 'evaluate needs expression.')
          const value = await browser.evaluate(expression, { signal: exec.signal })
          return { action, value }
        }
        if (action === 'text') {
          const page = await browser.describe({ maxLines: 2000, maxElements: 0, signal: exec.signal })
          const wanted = String(args.query ?? '').toLowerCase()
          // `full` says "ignore the filter and return everything"; the flag was
          // declared and never read, so a query always narrowed the result.
          const lines = wanted === '' || args.full === true ? page.lines : page.lines.filter((line) => String(line.text).toLowerCase().includes(wanted))
          const max = Math.max(1, Math.min(5000, Number(args.maxLines) || service.config.read?.maxLines || 120))
          return {
            action,
            url: page.url,
            title: page.title,
            readyState: page.readyState,
            scroll: page.scroll,
            lines: lines.slice(0, max),
            truncated: lines.length > max,
            modal: page.modal,
          }
        }
        if (action === 'tables') {
          const page = await browser.describe({ maxLines: 0, maxElements: 0, signal: exec.signal })
          const tables = page.tables.slice(0, 10).map((table) => ({
            id: service.registry.add({ source: 'dom', app: 'firefox', rect: table.rect, role: 'table', name: (table.headers ?? []).join(' ') }),
            headers: table.headers,
            rows: table.rows,
            rowCount: table.rows.length,
            columnCount: (table.headers ?? [])[0]?.length ?? 0,
            rect: table.rect,
          }))
          return { action, url: page.url, count: tables.length, tables }
        }
        if (action === 'find') {
          const page = await browser.describe({ maxLines: 0, maxElements: 400, signal: exec.signal })
          const max = Math.max(1, Math.min(500, Number(args.maxElements) || service.config.read?.maxElements || 80))
          const kept = pickElements(page.elements, { query: args.query, role: args.role, index: args.index, limit: max })
          const registered = kept.map((element) => {
            const risk = riskGuard(
              { name: element.name, text: element.value, role: element.role },
              { confirm: true, allowBulkSelect: service.config.safety?.allowBulkSelect === true, dryRun: true },
            )
            const id = service.registry.add({
              source: 'dom',
              app: 'firefox',
              role: element.role,
              name: element.name,
              text: element.value,
              rect: element.rect,
              logical: null,
              domIndex: element.index,
              url: page.url,
            })
            return {
              id,
              role: element.role,
              name: element.name,
              ...(element.value ? { value: element.value } : {}),
              rect: element.rect,
              disabled: element.disabled,
              checked: element.checked,
              ...(element.options ? { options: element.options } : {}),
              destructive: risk.level === 'destructive',
              ...(risk.level === 'destructive' ? { riskReason: risk.reason } : {}),
            }
          })
          return { action, url: page.url, count: registered.length, matches: kept.length, elements: registered, truncated: kept.length >= max }
        }
        if (action === 'wait') {
          const mode = args.mode ?? 'appear'
          const timeoutMs = Math.max(100, Math.min(60000, Number(args.timeoutMs) || 8000))
          if (mode === 'idle') return { action, mode, ...(await browser.waitIdle(args.timeoutMs ?? 500, timeoutMs, { signal: exec.signal })) }
          if (mode === 'navigation' || mode === 'load') {
            // The events are already subscribed by attach(): a navigation that
            // started and finished between two polls is invisible to a wait that
            // reads the URL, and the event answers the moment it happened.
            const names = mode === 'navigation'
              ? ['browsingContext.navigationStarted']
              : ['browsingContext.load', 'browsingContext.domContentLoaded']
            const event = await browser.waitEvent(names, { timeoutMs, signal: exec.signal })
            const page = await browser.describe({ maxLines: 0, maxElements: 0, signal: exec.signal }).catch(() => null)
            return {
              action,
              mode,
              matched: event !== null,
              ...(event === null ? {} : { event: event.method, elapsedMs: event.elapsedMs, context: event.params?.context ?? null, navigation: event.params?.url ?? null }),
              url: page?.url ?? null,
              title: page?.title ?? null,
              readyState: page?.readyState ?? null,
            }
          }
          if (mode === 'visible' || mode === 'gone') {
            const element = await resolveElement(service, browser, args, exec)
            const deadline = Date.now() + timeoutMs
            const started = Date.now()
            while (Date.now() < deadline) {
              const state = await browser.readElement(element.domIndex, { signal: exec.signal }).catch(() => null)
              const seen = !!state && state.rect && state.rect.w > 0 && state.rect.h > 0
              if (mode === 'visible' && seen) return { action, mode, matched: true, elapsedMs: Date.now() - started, state }
              if (mode === 'gone' && !seen) return { action, mode, matched: true, elapsedMs: Date.now() - started }
              await new Promise((resolve) => setTimeout(resolve, 100))
            }
            return { action, mode, matched: false, elapsedMs: Date.now() - started }
          }
          const text = String(args.text ?? args.query ?? '')
          if (text === '') fail(Code.INVALID_ARGUMENT, 'wait needs text.')
          return { action, mode, ...(await browser.waitForText(text, mode, timeoutMs, { signal: exec.signal })) }
        }
        // ---- actions that need one element
        const element = await resolveElement(service, browser, args, exec)
        const guardOptions = {
          confirm: args.confirm === true,
          allowBulkSelect: service.config.safety?.allowBulkSelect === true,
          dryRun: service.config.dryRun,
        }
        // A refusal throws, so the record (and the text snapshot taken before
        // the pointer would have moved) has to happen first.
        const precheck = classify(
          { name: element.name, text: element.text ?? element.value, role: element.role },
          guardOptions,
        )
        if (precheck.level === 'destructive' && guardOptions.confirm !== true && service.config.dryRun !== true) {
          const page = await browser.describe({ maxLines: 200, maxElements: 200, signal: exec.signal }).catch(() => null)
          const snapshot = page ? snapshotPage(page) : null
          const record = service.actionLog.record({
            action,
            app: 'firefox',
            url: page?.url ?? null,
            target: { id: element.id, role: element.role, name: String(element.name ?? '').slice(0, 120), value: element.value ?? null },
            result: { status: 'blocked', verified: false, risk: precheck.level, reason: precheck.reason },
            context: page ? snapshotContext(page) : null,
            snapshot,
            undoReason: 'nothing happened: the click was refused before the pointer moved',
          })
          void record
        }
        const risk = riskGuard(
          { name: element.name, text: element.text ?? element.value, role: element.role },
          guardOptions,
        )
        if (risk.blocked) {
          const page = await browser.describe({ maxLines: 200, maxElements: 200, signal: exec.signal }).catch(() => null)
          const snapshot = page ? snapshotPage(page) : null
          const record = service.actionLog.record({
            action,
            app: 'firefox',
            url: page?.url ?? null,
            target: { id: element.id, role: element.role, name: String(element.name ?? '').slice(0, 120), value: element.value ?? null },
            result: { status: 'blocked', verified: false, risk: risk.level, reason: risk.reason },
            context: page ? snapshotContext(page) : null,
            snapshot,
            undoReason: 'nothing happened: the click was refused before the pointer moved',
          })
          return { action, element: describe(element), risk, verified: false, applied: 'none', seq: record.seq, snapshot }
        }
        if (service.config.dryRun) return { dryRun: true, would: { action, element: describe(element) } }
        if (action === 'click' || action === 'check' || action === 'hover') {
          const log = service.actionLog
          // A click that removes something is worth remembering in words: the
          // lines, the table and how many rows or boxes were in play, taken
          // before the pointer moves.
          const destructive = risk.level === 'destructive'
          let snapshot = null
          let context = null
          if (destructive) {
            const page = await browser.describe({ maxLines: 200, maxElements: 200, signal: exec.signal }).catch(() => null)
            snapshot = page ? snapshotPage(page) : null
            context = page ? snapshotContext(page) : null
          }
          const previousValue = element.value ?? null
          const previousChecked = element.checked === true
          // hover moves the pointer without pressing it: -1 was passed to click
          // as a placeholder index, and click rejected it as stale.
          const clicked = action === 'hover'
            ? await browser.hover(element.domIndex, { signal: exec.signal })
            : await browser.click(element.domIndex, { signal: exec.signal })
          const record = log.record({
            action,
            app: 'firefox',
            window: (await browser.describe({ maxLines: 0, maxElements: 0, signal: exec.signal }).catch(() => null))?.url ?? null,
            url: snapshot?.url ?? null,
            target: { id: element.id, role: element.role, name: String(element.name ?? '').slice(0, 120), value: previousValue },
            result: {
              status: clicked.verified ? 'ok' : 'unverified',
              verified: clicked.verified === true,
              risk: risk.level,
            },
            context,
            snapshot,
            ...(action === 'check' || (element.role === 'checkbox' && action === 'click')
              ? {
                  undo: async () => {
                    const back = await browser.click(element.domIndex, { signal: exec.signal })
                    const state = await browser.readElement(element.domIndex, { signal: exec.signal })
                    return { ok: state?.checked === previousChecked, value: state?.checked, verified: back.verified !== false }
                  },
                }
              : { undoReason: 'a click on a control this plugin cannot write a value back into' }),
          })
          return { action, element: describe(element), risk, ...(clicked ?? {}), seq: record.seq, ...(snapshot ? { snapshot } : {}) }
        }
        if (action === 'fill') {
          const text = String(args.text ?? '')
          const page = await browser.describe({ maxLines: 0, maxElements: 200, signal: exec.signal }).catch(() => null)
          const before = await browser.readElement(element.domIndex, { signal: exec.signal }).catch(() => null)
          const previousValue = before?.value ?? element.value ?? ''
          const filled = await browser.fill(element.domIndex, text, { signal: exec.signal })
          const record = service.actionLog.record({
            action,
            app: 'firefox',
            url: page?.url ?? null,
            target: { id: element.id, role: element.role, name: String(element.name ?? '').slice(0, 120), value: previousValue },
            result: { status: filled.ok ? 'ok' : 'unverified', verified: filled.ok === true, wrote: String(text).slice(0, 200) },
            context: snapshotContext(page),
            ...(element.role === 'textbox' || element.role === 'combobox' || element.isContentEditable
              ? {
                  undo: async () => {
                    const back = await browser.fill(element.domIndex, previousValue, { signal: exec.signal })
                    return { ok: back.ok === true, value: back.value, verified: back.ok === true }
                  },
                }
              : { undoReason: 'this control does not hold a text value this plugin can rewrite' }),
          })
          return { action, element: describe(element), risk, ...filled, verified: filled.ok, seq: record.seq }
        }
        if (action === 'type') {
          const page = await browser.describe({ maxLines: 0, maxElements: 200, signal: exec.signal }).catch(() => null)
          const before = await browser.readElement(element.domIndex, { signal: exec.signal }).catch(() => null)
          const previousValue = before?.value ?? element.value ?? ''
          const typed = await browser.type(element.domIndex, String(args.text ?? ''), { signal: exec.signal })
          const record = service.actionLog.record({
            action,
            app: 'firefox',
            url: page?.url ?? null,
            target: { id: element.id, role: element.role, name: String(element.name ?? '').slice(0, 120), value: previousValue },
            result: { status: typed.verified ? 'ok' : 'unverified', verified: typed.verified === true, method: typed.method, wrote: String(args.text ?? '').slice(0, 200) },
            context: snapshotContext(page),
            undo: async () => {
              const back = await browser.fill(element.domIndex, previousValue, { signal: exec.signal })
              return { ok: back.ok === true, value: back.value, verified: back.ok === true }
            },
          })
          return { action, element: describe(element), risk, ...typed, seq: record.seq }
        }
        if (action === 'select-option') {
          const page = await browser.describe({ maxLines: 0, maxElements: 200, signal: exec.signal }).catch(() => null)
          const before = await browser.readElement(element.domIndex, { signal: exec.signal }).catch(() => null)
          const previousValue = before?.value ?? element.value ?? ''
          const selected = await browser.selectOption(element.domIndex, String(args.value ?? args.text ?? ''), { signal: exec.signal })
          const record = service.actionLog.record({
            action,
            app: 'firefox',
            url: page?.url ?? null,
            target: { id: element.id, role: element.role, name: String(element.name ?? '').slice(0, 120), value: previousValue },
            result: { status: selected.ok === false ? 'failed' : 'ok', verified: selected.verified === true, selected: selected.selected ?? null },
            context: snapshotContext(page),
            undo: async () => {
              const back = await browser.fill(element.domIndex, previousValue, { signal: exec.signal })
              return { ok: back.ok === true, value: back.value, verified: back.ok === true }
            },
          })
          return { action, element: describe(element), risk, ...selected, seq: record.seq }
        }
        if (action === 'key') {
          const key = String(args.key ?? 'Enter')
          const typed = await browser.type(element.domIndex, '', { signal: exec.signal }).catch(() => null)
          void typed
          const pressed = await pressKey(browser, key, exec)
          return { action, element: describe(element), key, ...pressed }
        }
        if (action === 'scroll') {
          const deltaY = Number(args.deltaY ?? 400)
          const deltaX = Number(args.deltaX ?? 0)
          const before = await browser.describe({ maxElements: 0, signal: exec.signal })
          await browser.transport.send(
            'input.performActions',
            {
              context: await browser.transport.send('browsingContext.getTree', { maxDepth: 1 }, { signal: exec.signal }).then((reply) => reply.contexts?.[0]?.context),
              actions: [
                { type: 'wheel', id: 'wheel', actions: [{ type: 'scroll', x: 0, y: 0, deltaX, deltaY, origin: 'viewport' }] },
              ],
            },
            { signal: exec.signal },
          )
          await new Promise((resolve) => setTimeout(resolve, 150))
          const after = await browser.describe({ maxElements: 0, signal: exec.signal })
          return {
            action,
            element: describe(element),
            deltaX,
            deltaY,
            scrollBefore: before.scroll,
            scrollAfter: after.scroll,
            verified: JSON.stringify(before.scroll) !== JSON.stringify(after.scroll),
          }
        }
        fail(Code.INVALID_ARGUMENT, 'Unknown browser action "' + action + '".')
      })
    },
  }
}

async function pageHistory(browser, delta, exec) {
  const page = await browser.describe({ maxElements: 0, signal: exec.signal })
  void page
  await browser.evaluate('history.go(' + delta + ')', { signal: exec.signal })
  return { navigated: true, delta }
}

// WebDriver BiDi names a named key by its Unicode code point, not by the label a
// caller writes: "Enter" is \uE007. Passing the label sent five literal
// characters and Firefox refused the whole action, so every key press failed.
const KEY_CODES = {
  Enter: '\uE007', Tab: '\uE004', Escape: '\uE00C', Backspace: '\uE003',
  Delete: '\uE017', Insert: '\uE016', Home: '\uE011', End: '\uE010',
  PageUp: '\uE00E', PageDown: '\uE00F', Space: ' ',
  ArrowUp: '\uE013', ArrowDown: '\uE015', ArrowLeft: '\uE012', ArrowRight: '\uE014',
  Shift: '\uE008', Control: '\uE009', Ctrl: '\uE009', Alt: '\uE00A',
  Meta: '\uE03D', Command: '\uE03D', Super: '\uE03D',
  F1: '\uE031', F2: '\uE032', F3: '\uE033', F4: '\uE034', F5: '\uE035', F6: '\uE036',
  F7: '\uE037', F8: '\uE038', F9: '\uE039', F10: '\uE03A', F11: '\uE03B', F12: '\uE03C',
}

/** The value BiDi expects for one key part. */
function keyValue(part) {
  if (KEY_CODES[part] !== undefined) return KEY_CODES[part]
  // A single character (a letter, a digit, a symbol) is its own value.
  return part.length === 1 ? part : part
}

async function pressKey(browser, key, exec) {
  const parts = String(key).split('+').map((part) => part.trim()).filter(Boolean)
  const name = keyValue(parts.pop() ?? 'Enter')
  const modifiers = parts.map((part) => keyValue(part))
  const actions = []
  for (const modifier of modifiers) actions.push({ type: 'keyDown', value: modifier })
  actions.push({ type: 'keyDown', value: name })
  actions.push({ type: 'keyUp', value: name })
  for (const modifier of [...modifiers].reverse()) actions.push({ type: 'keyUp', value: modifier })
  const tree = await browser.transport.send('browsingContext.getTree', { maxDepth: 1 }, { signal: exec.signal })
  await browser.transport.send(
    'input.performActions',
    { context: tree.contexts?.[0]?.context, actions: [{ type: 'key', id: 'keyboard', actions }] },
    { signal: exec.signal },
  )
  return { pressed: true, key: name, modifiers }
}

/** One element: an id from a previous read, or a fresh filter match. */
async function resolveElement(service, browser, args, exec) {
  if (typeof args.id === 'string' && args.id !== '') {
    const saved = service.registry.get(args.id)
    // An element from an accessibility tree is not in the page: click it through
    // the tool that owns it instead of failing with a browser error about a
    // session that has nothing to do with the id.
    if (saved && saved.source === 'a11y' && (args.action === 'click' || args.action === 'check' || args.action === 'hover')) {
      const { actOnElement } = await import('./input.js')
      const acted = await actOnElement(
        service,
        { target: args.id, confirm: args.confirm, expect: args.expect, expectGone: args.expectGone, timeoutMs: args.timeoutMs },
        exec,
      )
      return { action: args.action, via: 'a11y', ...acted }
    }
    if (!saved) {
      const error = new Error('Element id "' + args.id + '" is not known to this session; call hypr_browser action:"find" again.')
      error.code = 'STALE_ELEMENT'
      throw error
    }
    const page = await browser.describe({ maxLines: 0, maxElements: 400, signal: exec.signal })
    const candidates = page.elements.filter(
      (element) => element.role === saved.role && String(element.name).includes(String(saved.name).slice(0, 40)),
    )
    if (candidates.length === 0) {
      const error = new Error(
        'Element "' + saved.name + '" is no longer on the page. Nothing was clicked; call find again.',
      )
      error.code = 'STALE_ELEMENT'
      throw error
    }
    const match = candidates[0]
    return { ...saved, ...match, domIndex: match.index, id: args.id }
  }
  const page = await browser.describe({ maxLines: 0, maxElements: 400, signal: exec.signal })
  const chosen = chooseElement(page.elements, { query: args.query, role: args.role, index: args.index })
  if (!chosen.element) {
    fail(
      Code.INVALID_ARGUMENT,
      'No element matched query=' + JSON.stringify(args.query ?? '') + ' role=' + JSON.stringify(args.role ?? '') + '. Call action:"find" to list what is there.',
    )
  }
  const element = chosen.element
  const id = service.registry.add({
    source: 'dom',
    app: 'firefox',
    role: element.role,
    name: element.name,
    text: element.value,
    rect: element.rect,
    domIndex: element.index,
  })
  return { ...element, domIndex: element.index, id }
}

function describe(element) {
  return {
    id: element.id,
    role: element.role,
    name: String(element.name ?? '').slice(0, 120),
    ...(element.value ? { value: String(element.value).slice(0, 200) } : {}),
    rect: element.rect,
  }
}
