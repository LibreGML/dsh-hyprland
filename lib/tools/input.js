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
import { Code, fail } from '../errors.js'
import { pressKeys, typeText, clearDrag } from '../hypr/text.js'
import { OUTPUT_SCHEMA, WINDOW_SELECTOR, guard, lockedWarning, renderValue, requireString, toolParameters } from './helpers.js'

const ACTIONS = ['pointer', 'key', 'text', 'scroll']
const KINDS = ['move', 'click', 'dblclick', 'rightclick', 'middleclick', 'down', 'up', 'drag', 'scroll', 'clear-drag']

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
      action: { type: 'string', enum: ACTIONS, required: true },
      kind: { type: 'string', enum: KINDS, description: 'Pointer gesture (action "pointer").' },
      at: { ...POINT },
      clearDrag: { type: 'boolean', description: 'click: cancel a drag-and-drop stuck in the compositor first (it silently drops every button).' },
      from: { ...POINT, description: 'Drag start point.' },
      to: { ...POINT, description: 'Drag end point.' },
      button: { type: 'string', description: 'Mouse button: left, right, middle, side, extra, or a numeric event code.' },
      count: { type: 'integer', description: 'Click count (1-3).' },
      dx: { type: 'number', description: 'Horizontal scroll amount per notch.' },
      dy: { type: 'number', description: 'Vertical scroll amount per notch (positive scrolls down).' },
      steps: { type: 'integer', description: 'Scroll notches or drag interpolation steps.' },
      durationMs: { type: 'number', description: 'Smooth movement/drag duration in milliseconds (0 = instant).' },
      keys: { type: 'string', description: 'Key combination such as "SUPER+SHIFT+Q" or "CTRL+c".' },
      mode: { type: 'string', enum: ['tap', 'down', 'up'], description: 'Key mode (default tap).' },
      window: { type: 'string', description: 'Window selector used as the key target (default focused window).' },
      text: { type: 'string', description: 'Text to type (action "text").' },
      method: { type: 'string', enum: ['auto', 'keys', 'clipboard'], description: 'Typing method (default auto).' },
    }),
    output: { schema: OUTPUT_SCHEMA, render: renderValue },
    async execute(args, exec) {
      return guard(async () => {
        await service.init()
        const action = requireString(args.action, 'action')
        if (service.config.dryRun) return { dryRun: true, would: { action, kind: args.kind, at: args.at } }
        const lock = await lockedWarning(service, { signal: exec.signal })
        if (action === 'key') {
          const keys = requireString(args.keys, 'keys')
          const result = await pressKeys(service.client, keys, args.mode ?? 'tap', args.window, { signal: exec.signal })
          if (result.ok !== true) fail(Code.INPUT_FAILED, result.error ?? 'Hyprland rejected the key combination.')
          return { ...lock, applied: 'key', keys, mode: args.mode ?? 'tap' }
        }
        if (action === 'text') {
          const result = await typeText(service, requireString(args.text, 'text'), { window: args.window, method: args.method ?? 'auto' }, { signal: exec.signal })
          if (result.ok !== true) fail(Code.INPUT_FAILED, result.error ?? 'Typing failed.')
          return { ...lock, applied: 'text', typed: result.typed, method: result.method }
        }
        const pointer = await service.pointer({ signal: exec.signal })
        const box = await service.layoutBox({ signal: exec.signal })
        if (action === 'pointer') {
          const kind = requireString(args.kind, 'kind')
          if (kind === 'drag') {
            const from = await resolvePoint(service, args.from, exec)
            const to = await resolvePoint(service, args.to, exec)
            await pointer.drag(from, to, box, {
              button: args.button ?? 'left',
              durationMs: Math.max(0, Math.min(2000, Number(args.durationMs) || 0)),
              steps: args.steps,
            }, exec.signal)
            return { ...lock, applied: 'drag', from: { x: from.x, y: from.y }, to: { x: to.x, y: to.y }, cursor: await service.cursorPos({ signal: exec.signal }) }
          }
          if (kind === 'scroll') {
            const point = args.at ? await resolvePoint(service, args.at, exec) : undefined
            if (point) pointer.moveTo(point.x, point.y, box)
            await pointer.scroll({ dx: Number(args.dx) || 0, dy: args.dy ?? 15, steps: args.steps ?? 1 }, exec.signal)
            return { ...lock, applied: 'scroll', cursor: await service.cursorPos({ signal: exec.signal }) }
          }
          const point = args.at ? await resolvePoint(service, args.at, exec) : undefined
          if (kind === 'clear-drag') {
    const cleared = await clearDrag(service, { signal: exec.signal })
    return { ...lock, applied: 'clear-drag', ...cleared, cursor: await service.cursorPos({ signal: exec.signal }) }
  }
  if (kind === 'move') {
            if (!point) fail(Code.INVALID_ARGUMENT, 'pointer move requires at.')
            const durationMs = Math.max(0, Math.min(2000, Number(args.durationMs) || 0))
            if (durationMs > 0) {
              const current = await service.cursorPos({ signal: exec.signal })
              await pointer.moveSmooth(current, point, box, durationMs, args.steps, exec.signal)
            } else {
              pointer.moveTo(point.x, point.y, box)
            }
            return { ...lock, applied: 'move', at: { x: point.x, y: point.y }, cursor: await service.cursorPos({ signal: exec.signal }) }
          }
          if (point) pointer.moveTo(point.x, point.y, box)
          if (kind === 'click' || kind === 'dblclick' || kind === 'rightclick' || kind === 'middleclick') {
            const button = kind === 'rightclick' ? 'right' : kind === 'middleclick' ? 'middle' : args.button ?? 'left'
            const count = kind === 'dblclick' ? 2 : Math.max(1, Math.min(3, Number(args.count) || 1))
            let cleared = null
            if (args.clearDrag === true) {
              cleared = await clearDrag(service, { signal: exec.signal })
              pointer.moveTo(point.x, point.y, box)
              await new Promise((resolve) => setTimeout(resolve, 120))
            }
            const before = await service.windows({ signal: exec.signal }).catch(() => [])
            await pointer.click(button, count, exec.signal)
            await new Promise((resolve) => setTimeout(resolve, 180))
            const after = await service.windows({ signal: exec.signal }).catch(() => [])
            const active = await service.activeWindow({ signal: exec.signal }).catch(() => null)
            const value = { ...lock, applied: kind, button, count, cursor: await service.cursorPos({ signal: exec.signal }), focus: active?.class ?? null, cleared }
            if (before.length === after.length) {
              value.hint = 'A synthetic click focuses the window under the pointer; if it had no visible effect, a drag-and-drop may be stuck in the compositor (it drops every button). Retry with clearDrag:true, or use hypr_a11y activate / hypr_input key for widgets.'
            }
            return value
          }
          if (kind === 'down') {
            pointer.buttonDown(args.button ?? 'left', exec.signal)
            return { ...lock, applied: 'down', button: args.button ?? 'left' }
          }
          if (kind === 'up') {
            pointer.buttonUp(args.button ?? 'left', exec.signal)
            return { ...lock, applied: 'up', button: args.button ?? 'left' }
          }
          fail(Code.INVALID_ARGUMENT, 'Unknown pointer kind "' + kind + '".')
        }
        if (action === 'scroll') {
          const point = args.at ? await resolvePoint(service, args.at, exec) : undefined
          if (point) pointer.moveTo(point.x, point.y, box)
          await pointer.scroll({ dx: Number(args.dx) || 0, dy: args.dy ?? 15, steps: args.steps ?? 1 }, exec.signal)
          return { ...lock, applied: 'scroll', cursor: await service.cursorPos({ signal: exec.signal }) }
        }
        fail(Code.INVALID_ARGUMENT, 'Unsupported action "' + action + '".')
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
