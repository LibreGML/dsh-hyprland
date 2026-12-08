/**
 * hypr_input: pointer and keyboard injection.
 *
 * Pointer events go through a wlr virtual pointer, so they enter Hyprland's
 * normal input pipeline (hit testing, focus, window dragging, client delivery).
 * Keyboard events use Hyprland's send_shortcut / send_key_state dispatchers.
 * Coordinates are logical layout pixels; a point can also be given as a
 * fraction of a window or monitor.
 * @module dsh-hyprland/tools/input
 */
import { Code, fail } from '../core/errors.js'
import { captureEvents, deviceNode, listInputDevices, MAX_DURATION_MS, readDeviceCaps, deviceDir } from '../input/evdev.js'
import { keyCode, keyName } from '../input/keymap.js'
import { pressKeys, typeText, clearDrag } from '../hypr/text.js'
import { activate as a11yActivate, locate } from '../a11y/actions.js'
import { guard as riskGuard } from '../safety/risk.js'
import { integerInRange, OUTPUT_SCHEMA, WINDOW_SELECTOR, guard, lockedWarning, optionalInteger, renderValue, requireString, toolParameters } from './helpers.js'

const ACTIONS = ['pointer', 'key', 'text', 'scroll', 'devices', 'device-info', 'capture']
const KINDS = ['move', 'click', 'dblclick', 'rightclick', 'middleclick', 'down', 'up', 'drag', 'scroll', 'clear-drag', 'corner', 'pass']

const POINT = {
  type: 'object',
  additionalProperties: false,
  description: 'Target point: absolute {x,y}, or {window|monitor} with optional fractions fx/fy (default 0.5).',
  properties: {
    x: { type: 'number' },
    y: { type: 'number' },
    window: { type: 'string' },
    monitor: { type: 'string' },
    fx: { type: 'number' },
    fy: { type: 'number' },
  },
}

const DESCRIPTION =
  'Inject real input into Hyprland. pointer moves/clicks/drags/scrolls the shared cursor through a Wayland virtual ' +
  'pointer (exactly like a physical mouse: hit testing, focus, window dragging and client delivery all apply). key sends ' +
  'key combinations, text types characters (ASCII through key events, anything else through the clipboard and restores ' +
  'the previous clipboard). Coordinates are logical layout pixels, the same space as hypr_capture frames.'

export function createInputTool(toolkit) {
  const { service } = toolkit
  return {
    name: 'hypr_input',
    description: DESCRIPTION,
    parameters: toolParameters({
      action: { type: 'string', enum: ACTIONS, description: 'Required unless target names an element, which implies activate.' },
      kind: { type: 'string', enum: KINDS, description: 'Pointer gesture (action "pointer").' },
      at: { ...POINT },
      clearDrag: { type: 'boolean', description: 'click: cancel a drag-and-drop stuck in the compositor first (it silently drops every button).' },
      corner: { type: 'integer', description: 'corner: 0 top-left, 1 top-right, 2 bottom-left, 3 bottom-right (default 0).' },
      button: { type: 'string', description: 'click/down/up/drag: left, right, middle, side, extra, forward, back, task, or an evdev code such as 272.' },
      axis: { type: 'string', enum: ['vertical', 'horizontal'], description: 'scroll: which axis (default vertical).' },
      source: { type: 'string', enum: ['wheel', 'finger', 'continuous', 'wheel_tilt'], description: 'scroll: what produced it. wheel sends discrete notches (default); finger/continuous send one smooth vector then a stop, as a touchpad does.' },
      steps: { type: 'integer', description: 'scroll: wheel notches (default 1, max 50); drag: interpolation steps.' },
      intervalMs: { type: 'integer', description: 'scroll: gap between notches in ms (default 12). binds:scroll_event_delay drops a wheel bind when two scrolls are closer than 300 ms, so use 350+ to fire a wheel bind.' },
      value: { type: 'number', description: 'scroll: touchpad units for one continuous vector (default 15 per notch).' },
      stop: { type: 'boolean', description: 'scroll: send the axis stop a touchpad reports (default true for finger/continuous).' },
      modifiers: { type: 'array', items: { type: 'string' }, description: 'click/down/up/drag: keyboard keys to hold during it, modifiers only. A window drag needs ["SUPER"] plus a FLOATING window: a tiled one is positioned by the layout, so float it with hypr_window first. Measured, 200px lands at 199px.' },
      durationMs: { type: 'number', description: 'drag: how long the drag takes (default 500, 0 places instantly).' },
      from: { ...POINT, description: 'Drag start point.' },
      to: { ...POINT, description: 'Drag end point.' },
      count: { type: 'integer', description: 'Click count (1-3).' },
      dx: { type: 'number', description: 'Horizontal scroll amount per notch.' },
      dy: { type: 'number', description: 'Vertical scroll amount per notch (positive scrolls down).' },
      keys: { type: 'string', description: 'Key combination such as "SUPER+SHIFT+Q" or "CTRL+c".' },
      mode: { type: 'string', enum: ['tap', 'down', 'up'], description: 'Key mode (default tap).' },
      window: { type: 'string', description: 'Window selector used as the key target (default focused window).' },
      text: { type: 'string', description: 'Text to type (action "text").' },
      method: { type: 'string', enum: ['auto', 'keys', 'clipboard'], description: 'Typing method (default auto).' },
      target: { type: 'string', description: 'Element id from hypr_read (el:<n>:<m>), or a text/name/role selector such as "button:保存". Clicking it names the control instead of a coordinate.' },
      confirm: { type: 'boolean', description: 'Allow an element whose label is destructive (删除/清空/退出/…). Without it such a click is refused and nothing happens.' },
      expect: { type: 'string', description: 'After the action, wait until this text appears on screen (up to timeoutMs) and report verified.' },
      expectGone: { type: 'string', description: 'After the action, wait until this text disappears and report verified.' },
      verify: { type: 'boolean', description: 'Verify the action landed (default true for target clicks).' },
    }),
    output: { schema: OUTPUT_SCHEMA, render: renderValue },
    async execute(args, exec) {
      return guard(async () => {
        await service.init()
        // An element id names what to act on, so the action is implied: the
        // documented call is hypr_input { target:"el:3:7" }, and demanding an
        // action there rejected it with "must be a non-empty string".
        const actingOnElement = typeof args.target === 'string' && args.target !== ''
        const action = actingOnElement && args.action === undefined ? 'activate' : requireString(args.action, 'action')
        // An element id is acted on through its own interface (activate, set
        // text, click), so only a pointer-level action is checked against the
        // list. Without the check an unknown action fell through the dispatch,
        // connected the virtual pointer and died on a property read.
        if (!actingOnElement && !ACTIONS.includes(action)) {
          fail(Code.INVALID_ARGUMENT, 'Unknown input action "' + action + '". Use: ' + ACTIONS.join(', ') + '.')
        }
        if (service.config.dryRun) return { dryRun: true, would: { action, kind: args.kind, at: args.at } }
        const lock = await lockedWarning(service, { signal: exec.signal })
        if (actingOnElement) {
          return { ...lock, ...(await actOnElement(service, { ...args, action }, exec)) }
        }
        if (action === 'devices') {
          const found = listInputDevices()
          return { action, ...found }
        }
        if (action === 'device-info') {
          const node = deviceNode(args.node)
          if (node === null) fail(Code.INVALID_ARGUMENT, 'device-info needs "node" ("event3" or "/dev/input/event3").')
          const dir = deviceDir(node)
          const caps = readDeviceCaps(dir)
          if (caps.name === null) {
            const available = listInputDevices().devices.map((device) => device.node)
            fail(Code.EVDEV_UNAVAILABLE, 'there are no capabilities at ' + dir + '. This machine has: ' + available.join(', ') + '.')
          }
          // The names are what a caller filters by; the codes stay because a name
          // this plugin does not know is still a code that works.
          return { action, node, ...caps }
        }
        if (action === 'capture') {
          // Reading a physical device is the only way to see a real key on
          // Wayland: a synthetic event never reaches this layer.
          if (service.config.dryRun) {
            return { dryRun: true, would: { action, node: args.node ?? 'event3', durationMs: args.duration_ms ?? 2000, keys: args.keys ?? [] } }
          }
          if (args.until === true && (!Array.isArray(args.keys) || args.keys.length === 0)) {
            fail(Code.INVALID_ARGUMENT, 'until:true needs "keys": a capture that waits for a key must name one.')
          }
          const captured = await captureEvents({
            node: args.node,
            keys: args.keys,
            kinds: args.kinds,
            durationMs: optionalInteger(args.duration_ms, 2000, 'duration_ms', MAX_DURATION_MS),
            limit: optionalInteger(args.limit, 200, 'limit', 10000),
            includeSyn: args.include_syn === true,
            until: args.until === true,
          }, exec)
          return { action, ...captured }
        }
        if (action === 'key') {
          const keys = requireString(args.keys, 'keys')
          // A selector the compositor cannot resolve makes send_shortcut deliver
          // to the active window, so it is resolved to an address first.
          const keyWindow = typeof args.window === 'string' && args.window !== '' ? await service.windowSelector(args.window, { signal: exec.signal }) : undefined
          const result = await pressKeys(service.client, keys, args.mode ?? 'tap', keyWindow, { signal: exec.signal })
          if (result.ok !== true) fail(Code.INPUT_FAILED, result.error ?? 'Hyprland rejected the key combination.')
          return { ...lock, applied: 'key', keys, mode: args.mode ?? 'tap' }
        }
        if (action === 'text') {
          const textWindow = typeof args.window === 'string' && args.window !== '' ? await service.windowSelector(args.window, { signal: exec.signal }) : undefined
          const result = await typeText(service, requireString(args.text, 'text'), { window: textWindow, method: args.method ?? 'auto' }, { signal: exec.signal })
          if (result.ok !== true) fail(Code.INPUT_FAILED, result.error ?? 'Typing failed.')
          return { ...lock, applied: 'text', typed: result.typed, method: result.method }
        }
        const pointer = await service.pointer({ signal: exec.signal })
        const box = await service.layoutBox({ signal: exec.signal })
        if (action === 'pointer') {
          const kind = requireString(args.kind, 'kind')
          const { resolveButton } = await import('../wayland/virtual-pointer.js')
          const modifiers = Array.isArray(args.modifiers) ? args.modifiers.map(String) : []
          const holdKeys = async () => {
            for (const key of modifiers) await pressKeys(service.client, key, 'down', undefined, { signal: exec.signal })
          }
          const releaseKeys = async () => {
            for (const key of [...modifiers].reverse()) await pressKeys(service.client, key, 'up', undefined, { signal: exec.signal })
          }
          const withKeys = async (body) => {
            if (modifiers.length === 0) return body()
            await holdKeys()
            try {
              return await body()
            } finally {
              await releaseKeys()
            }
          }
          if (kind === 'corner') {
            // hl.dsp.cursor.move_to_corner parks the pointer in a monitor
            // corner, which is where a hit test for an edge or a hot corner
            // needs it; the number is the corner, not a coordinate.
            const corner = Math.max(0, Math.min(3, Number(args.corner) || 0))
            // The dispatcher takes a table, not a bare number: a position
            // argument makes the constructor return nil.
            const result = await service.dispatchExpression('hl.dsp.cursor.move_to_corner({corner = ' + corner + '})', { signal: exec.signal })
            if (result.ok !== true) fail(Code.HYPRLAND_ACTION_FAILED, result.error ?? 'Hyprland rejected the corner move.')
            return { ...lock, applied: 'corner', corner, cursor: await service.cursorPos({ signal: exec.signal }) }
          }
          if (kind === 'pass') {
            // hl.dsp.pass hands the next key to the submap a window declares
            // instead of the top-level bind: it is the escape a modal window
            // needs, and it is the only way to reach that submap's binds.
            const passWindow = await service.windowSelector(
              typeof args.window === 'string' && args.window !== '' ? args.window : 'activewindow',
              { signal: exec.signal },
            )
            const result = await service.dispatchExpression('hl.dsp.pass({window = ' + JSON.stringify(passWindow) + '})', { signal: exec.signal })
            if (result.ok !== true) fail(Code.HYPRLAND_ACTION_FAILED, result.error ?? 'Hyprland rejected pass.')
            return { ...lock, applied: 'pass', passEvent: result.result?.pass_event === true }
          }
          if (kind === 'clear-drag') {
            const cleared = await clearDrag(service, { signal: exec.signal })
            return { ...lock, applied: 'clear-drag', ...cleared, cursor: await service.cursorPos({ signal: exec.signal }) }
          }
          if (kind === 'scroll') {
            const point = args.at ? await resolvePoint(service, args.at, exec) : undefined
            if (point) pointer.moveTo(point.x, point.y, box)
            const result = await pointer.scroll(
              {
                dx: Number(args.dx) || 0,
                dy: Number(args.dy) || 0,
                axis: args.axis,
                source: args.source ?? 'wheel',
                steps: args.steps,
                value: args.value,
                stop: args.stop,
                intervalMs: args.intervalMs,
              },
              exec.signal,
            )
            return { ...lock, applied: 'scroll', ...result, cursor: await service.cursorPos({ signal: exec.signal }) }
          }
          if (kind === 'drag') {
            const from = await resolvePoint(service, args.from, exec)
            const to = await resolvePoint(service, args.to, exec)
            const button = resolveButton(args.button ?? 'left')
            const durationMs = Math.max(0, Math.min(2000, Number(args.durationMs) || 0))
            await withKeys(() =>
              pointer.drag(from, to, box, { button, durationMs, steps: args.steps }, exec.signal),
            )
            return {
              ...lock,
              applied: 'drag',
              button,
              modifiers,
              from: { x: from.x, y: from.y },
              to: { x: to.x, y: to.y },
              cursor: await service.cursorPos({ signal: exec.signal }),
            }
          }
          if (kind === 'move') {
            const relative = args.dx !== undefined || args.dy !== undefined
            if (relative) {
              const dx = Number(args.dx) || 0
              const dy = Number(args.dy) || 0
              const before = await service.cursorPos({ signal: exec.signal })
              pointer.moveBy(dx, dy, exec.signal)
              return { ...lock, applied: 'move-relative', dx, dy, before, cursor: await service.cursorPos({ signal: exec.signal }) }
            }
            const point = await resolvePoint(service, args.at, exec)
            const durationMs = Math.max(0, Math.min(2000, Number(args.durationMs) || 0))
            if (durationMs > 0) {
              const current = await service.cursorPos({ signal: exec.signal })
              await pointer.moveSmooth(current, point, box, durationMs, args.steps, exec.signal)
            } else {
              pointer.moveTo(point.x, point.y, box)
            }
            return { ...lock, applied: 'move', at: { x: point.x, y: point.y }, cursor: await service.cursorPos({ signal: exec.signal }) }
          }
          const point = args.at ? await resolvePoint(service, args.at, exec) : undefined
          if (point) pointer.moveTo(point.x, point.y, box)
          if (kind === 'click' || kind === 'dblclick' || kind === 'rightclick' || kind === 'middleclick') {
            const button = kind === 'rightclick' ? 0x111 : kind === 'middleclick' ? 0x112 : resolveButton(args.button ?? 'left')
            const count = kind === 'dblclick' ? 2 : Math.max(1, Math.min(3, Number(args.count) || 1))
            let cleared = null
            if (args.clearDrag === true) {
              cleared = await clearDrag(service, { signal: exec.signal })
              pointer.moveTo(point.x, point.y, box)
              await new Promise((resolve) => setTimeout(resolve, 120))
            }
            const before = await service.windows({ signal: exec.signal }).catch(() => [])
            await withKeys(() => pointer.click(button, count, exec.signal))
            await new Promise((resolve) => setTimeout(resolve, 180))
            const after = await service.windows({ signal: exec.signal }).catch(() => [])
            const active = await service.activeWindow({ signal: exec.signal }).catch(() => null)
            const value = {
              ...lock,
              applied: kind,
              button,
              count,
              modifiers,
              cursor: await service.cursorPos({ signal: exec.signal }),
              focus: active?.class ?? null,
              cleared,
            }
            if (before.length === after.length) {
              // A click inside a bar's tray icon reaches the bar widget, so an
              // application-owned menu never opens from it and the click looks
              // lost. That is a property of who renders the menu, so the hint
              // names the tool that does carry it instead of a retry that cannot.
              const overBar = await overBarLayer(service, value.cursor, { signal: exec.signal })
              value.overBar = overBar
              value.hint = overBar
                ? 'The click landed on a bar. If it was a tray icon, the menu belongs to the application and a synthetic click cannot open it: read it with hypr_tray action:"menu" and trigger an entry with action:"click". Otherwise a drag-and-drop may be stuck in the compositor (it drops every button): retry with clearDrag:true.'
                : 'A synthetic click focuses the window under the pointer; if it had no visible effect, a drag-and-drop may be stuck in the compositor (it drops every button). Retry with clearDrag:true, or use hypr_a11y activate / hypr_input key for widgets.'
            }
            return value
          }
          if (kind === 'down' || kind === 'up') {
            const button = resolveButton(args.button ?? 'left')
            if (args.clearDrag === true) {
              await clearDrag(service, { signal: exec.signal })
              if (point) pointer.moveTo(point.x, point.y, box)
              await new Promise((resolve) => setTimeout(resolve, 100))
            }
            if (modifiers.length > 0) await holdKeys()
            if (kind === 'down') pointer.buttonDown(button, exec.signal)
            else pointer.buttonUp(button, exec.signal)
            return { ...lock, applied: kind, button, modifiers, held: kind === 'down' }
          }
          fail(Code.INVALID_ARGUMENT, 'Unknown pointer kind "' + kind + '".')
        }
      })
    },
  }
}

async function resolvePoint(service, at, exec) {
  if (!at || typeof at !== 'object') fail(Code.INVALID_ARGUMENT, 'A point is required (x/y, window or monitor).')
  const box = await service.layoutBox({ signal: exec.signal })
  if (at.window !== undefined) {
    const window = await service.findWindow(String(at.window), { signal: exec.signal })
    if (!window) fail(Code.WINDOW_NOT_FOUND, 'No window matched "' + at.window + '".')
    const geometry = windowGeometry(window)
    const fx = typeof at.fx === 'number' ? at.fx : 0.5
    const fy = typeof at.fy === 'number' ? at.fy : 0.5
    return { x: geometry.x + geometry.w * fx, y: geometry.y + geometry.h * fy, box }
  }
  if (at.monitor !== undefined) {
    const { monitors } = await service.monitors({ signal: exec.signal })
    const monitor = monitors.find((item) => item.name === String(at.monitor) || String(item.id) === String(at.monitor))
    if (!monitor) fail(Code.INVALID_ARGUMENT, 'No monitor matched "' + at.monitor + '".')
    const fx = typeof at.fx === 'number' ? at.fx : 0.5
    const fy = typeof at.fy === 'number' ? at.fy : 0.5
    return { x: monitor.box.x + monitor.box.w * fx, y: monitor.box.y + monitor.box.h * fy, box }
  }
  if (typeof at.x === 'number' && typeof at.y === 'number') return { x: at.x, y: at.y, box }
  fail(Code.INVALID_ARGUMENT, 'A point needs x+y, window or monitor.')
}

function windowGeometry(window) {
  const at = window.at ?? {}
  const size = window.size ?? {}
  const x = Number(at.x ?? at[0] ?? 0)
  const y = Number(at.y ?? at[1] ?? 0)
  const w = Number(size.x ?? size.w ?? size[0] ?? 0)
  const h = Number(size.y ?? size.h ?? size[1] ?? 0)
  return { x, y, w, h }
}

/**
 * Resolve one element id back to a live control and act on it.
 *
 * The id names the element, not a position: the registry is asked again, the
 * element is matched by role and label, a destructive label is refused unless
 * the caller confirmed it, and the result says whether anything actually
 * changed. A dead id is an error with candidates, never a blind click.
 */
export async function actOnElement(service, args, exec) {
  const registry = service.registry
  const id = String(args.target)
  const saved = registry.get(id)
  const options = { signal: exec.signal }
  if (!saved) {
    const error = new Error(
      'Element id "' + id + '" is not known to this session. Call hypr_read again and use an id from that result.',
    )
    error.code = 'STALE_ELEMENT'
    throw error
  }
  // A page element carries a DOM index, not an accessibility path. Acting on it
  // goes through the browser session, which is the only side that can click or
  // fill inside the page; the alternative was failing every page id with
  // STALE_ELEMENT while telling the caller to read the screen again, which mints
  // the same kind of id.
  if (saved.source === 'dom') {
    return actOnPageElement(service, args, saved, exec)
  }
  const selector = {
    app: saved.app,
    ...(saved.path ? { path: saved.path.slice(1) } : {}),
    ...(saved.role ? { role: saved.role } : {}),
  }
  const live = await locate(service, { ...selector, query: saved.name || saved.text }, { ...options, allowMissing: true }).catch(() => null)
  const element = live?.entry ? { ...saved, ...live.entry } : saved
  if (!element.path) {
    const error = new Error('Element "' + id + '" could no longer be located; read the screen again.')
    error.code = 'STALE_ELEMENT'
    throw error
  }
  const risk = riskGuard(
    { name: element.name, text: element.text, description: element.description, role: element.role },
    { confirm: args.confirm === true, allowBulkSelect: service.config.safety?.allowBulkSelect === true, dryRun: service.config.dryRun },
  )
  if (risk.blocked) return { element: describeElement(id, element), risk, verified: false, applied: 'none' }
  if (service.config.dryRun) return { dryRun: true, would: { action: 'activate', element: describeElement(id, element) } }
  const before = await readTextBlock(service, element, exec)
  const activated = await a11yActivate(service, selector, { ...options, actionName: args.actionName }).catch((error) => ({
    error: String(error?.message ?? error),
  }))
  // `verify` decides whether the action reports a verdict of its own: false
  // asks for the action without the extra read-back, while an explicit
  // expect/expectGone always runs because the caller named the condition.
  const wantsVerdict = args.verify !== false || args.expect !== undefined || args.expectGone !== undefined
  let verified = wantsVerdict ? activated?.verified === true : null
  let evidence = wantsVerdict ? (activated?.how ?? null) : null
  if (args.expect !== undefined || args.expectGone !== undefined) {
    const wanted = String(args.expect ?? args.expectGone ?? '')
    const timeoutMs = Math.max(200, Math.min(20000, Number(args.timeoutMs) || 4000))
    const appeared = await waitForText(service, wanted, args.expectGone !== undefined ? 'disappear' : 'appear', timeoutMs, exec)
    verified = appeared.matched
    evidence = (evidence ? evidence + '+' : '') + (args.expectGone !== undefined ? 'disappear' : 'appear') + ':' + wanted
  }
  const after = await readTextBlock(service, element, exec)
  return {
    applied: 'activate',
    element: describeElement(id, element),
    risk,
    how: activated?.how ?? null,
    via: 'a11y',
    verified,
    evidence,
    changed: before !== after,
    before,
    after,
  }
}

/**
 * Act on an element that came from a page instead of an accessibility tree.
 *
 * Only the actions a page element supports are accepted; a keyboard or scroll
 * request still belongs to the browser tool, and saying so is better than
 * clicking something else.
 */
async function actOnPageElement(service, args, saved, exec) {
  const browser = service.browser
  const kind = typeof args.kind === 'string' ? args.kind : args.action === 'activate' ? 'click' : null
  const wanted = kind === 'doubleclick' ? 'dblclick' : kind
  if (wanted !== 'click' && wanted !== 'dblclick' && wanted !== 'hover' && wanted !== 'rightclick') {
    fail(
      Code.INVALID_ARGUMENT,
      'Element "' + saved.id + '" is a page element: use hypr_browser { action: "click" | "fill" | "check" | "hover" } for it, ' +
        'or drop the target to send a raw pointer action.',
    )
  }
  const risk = riskGuard(
    { name: saved.name, text: saved.text, role: saved.role },
    {
      confirm: args.confirm === true,
      allowBulkSelect: service.config.safety?.allowBulkSelect === true,
      dryRun: service.config.dryRun,
    },
  )
  if (risk.blocked) return { element: describeElement(saved.id, saved), risk, verified: false, applied: 'none' }
  if (service.config.dryRun) return { dryRun: true, would: { action: wanted, element: describeElement(saved.id, saved) } }
  const result = await browser
    .click(wanted === 'hover' ? -1 : saved.domIndex, { signal: exec.signal })
    .catch((error) => ({ error: String(error?.message ?? error) }))
  if (result?.error) fail(Code.BROWSER_FAILED, result.error)
  let verified = result?.verified === true
  let evidence = 'mutation'
  if (args.expect !== undefined || args.expectGone !== undefined) {
    const wanted2 = String(args.expect ?? args.expectGone ?? '')
    const timeoutMs = Math.max(200, Math.min(20000, Number(args.timeoutMs) || 4000))
    const appeared = await waitForText(service, wanted2, args.expectGone !== undefined ? 'disappear' : 'appear', timeoutMs, exec)
    verified = appeared.matched
    evidence = (args.expectGone !== undefined ? 'disappear' : 'appear') + ':' + wanted2
  }
  return {
    applied: wanted,
    element: describeElement(saved.id, saved),
    risk,
    via: 'dom',
    verified,
    evidence,
  }
}

function describeElement(id, element) {
  return {
    id,
    role: element.role,
    name: String(element.name ?? '').slice(0, 120),
    ...(element.text ? { text: String(element.text).slice(0, 200) } : {}),
    rect: element.rect,
    logical: element.logical,
  }
}

/** The text a control currently shows, used as before/after evidence. */
async function readTextBlock(service, element, exec) {
  const again = await locate(
    service,
    { app: element.app, ...(element.path ? { path: element.path.slice(1) } : {}), ...(element.role ? { role: element.role } : {}) },
    { signal: exec.signal, allowMissing: true },
  ).catch(() => null)
  return again?.entry ? String(again.entry.text ?? again.entry.name ?? '') : null
}

/** Wait until a literal text appears or disappears on screen. */
export async function waitForText(service, text, mode, timeoutMs, exec) {
  const wanted = String(text)
  const deadline = Date.now() + timeoutMs
  const started = Date.now()
  let seen = null
  while (Date.now() < deadline) {
    const screen = await service.readText({ limit: 400, signal: exec.signal }).catch(() => null)
    const hit = (screen?.lines ?? []).some((line) => String(line.text).includes(wanted))
    seen = hit
    if (mode === 'appear' && hit) return { matched: true, elapsedMs: Date.now() - started, text: wanted }
    if (mode === 'disappear' && !hit) return { matched: true, elapsedMs: Date.now() - started, text: wanted }
    await new Promise((resolve) => setTimeout(resolve, 120))
  }
  return { matched: false, elapsedMs: Date.now() - started, text: wanted, seen }
}

/**
 * Whether a logical point sits on a bar's layer surface.
 *
 * Waybar and polybar are layer surfaces, not windows: a click there reaches the
 * bar, so it neither focuses a window nor opens an application-owned tray menu.
 * Detecting that turns a silent "the click did nothing" into the tool that does
 * work on it.
 * @param {object} service
 * @param {{x:number,y:number}|null} point
 * @param {{signal?:AbortSignal}} [options]
 */
async function overBarLayer(service, point, options = {}) {
  if (!point || typeof point.x !== "number" || typeof point.y !== "number") return false
  const layers = await service.layers({ signal: options.signal }).catch(() => ({}))
  for (const info of Object.values(layers ?? {})) {
    for (const items of Object.values(info?.levels ?? {})) {
      for (const item of items ?? []) {
        if (String(item.namespace ?? "") !== "waybar" && String(item.namespace ?? "") !== "polybar") continue
        const x = Number(item.x)
        const y = Number(item.y)
        const w = Number(item.w)
        const h = Number(item.h)
        if (point.x >= x && point.x <= x + w && point.y >= y && point.y <= y + h) return true
      }
    }
  }
  return false
}

