/**
 * hypr_window: window operations with optional eased geometry changes.
 * @module dsh-hyprland/tools/window
 */
import { luaQuote, luaValue } from '../hypr/lua.js'
import { actionFailureCode, cleanActionError } from '../hypr/errors.js'
import { Code, fail } from '../core/errors.js'
import { OUTPUT_SCHEMA, SCREENSHOT_FLAG, WINDOW_SELECTOR, captureAndAttach, guard, optionalBoolean, optionalInteger, renderValue, requireString, shouldAttach, toolParameters } from './helpers.js'

const ACTIONS = [
  'focus', 'close', 'kill', 'float', 'fullscreen', 'pin', 'pseudo', 'center', 'move', 'resize',
  'swap', 'cycle_next', 'tag', 'clear_tags', 'group_toggle', 'group_next', 'group_prev',
  'group_active', 'group_lock', 'group_move', 'zorder', 'set_prop', 'signal', 'deny_from_group',
  'bring_to_top', 'fullscreen_state', 'toggle_swallow', 'group_lock_active', 'get_prop',
]

const DESCRIPTION =
  'Operate one Hyprland window: focus, close, kill, float, fullscreen (and read its state), pin, pseudo-tile, center, ' +
  'move, resize, swap, cycle, bring to top, swallow, tag, groups, z-order, dynamic properties (read and write) and ' +
  'signals. Coordinate moves/resizes target floating windows, are eased by default (160 ms easeOutCubic) and always ' +
  'finish at the exact target. Tiled windows are position-owned by the layout; move them between ' +
  'workspaces/monitors or use hypr_layout for column/split changes.'

export function createWindowTool(toolkit) {
  const { service, llm } = toolkit
  return {
    name: 'hypr_window',
    description: DESCRIPTION,
    parameters: toolParameters({
      action: { type: 'string', enum: ACTIONS, required: true, description: 'Operation to perform.' },
      window: { ...WINDOW_SELECTOR },
      x: { type: 'number', description: 'Target x (move) or width (resize), in logical layout pixels.' },
      y: { type: 'number', description: 'Target y (move) or height (resize), in logical layout pixels.' },
      relative: { type: 'boolean', description: 'Treat x/y as a delta.' },
      workspace: { type: 'string', description: 'Destination workspace selector (move).' },
      monitor: { type: 'string', description: 'Destination monitor name (move).' },
      direction: { type: 'string', enum: ['left', 'right', 'up', 'down'] },
      follow: { type: 'boolean', description: 'Follow the window when moving to another workspace/monitor (default true).' },
      group_aware: { type: 'boolean' },
      into_group: { type: 'string', enum: ['left', 'right', 'up', 'down'] },
      into_or_create_group: { type: 'string', enum: ['left', 'right', 'up', 'down'] },
      out_of_group: { type: 'string', enum: ['left', 'right', 'up', 'down'] },
      verb: { type: 'string', enum: ['toggle', 'enable', 'disable'], description: 'Tri-state verb for float/fullscreen/pin/pseudo/group_lock.' },
      fullscreen_mode: { type: 'string', enum: ['fullscreen', 'maximized'] },
      layout_aware: { type: 'boolean', description: 'Use the layout fullscreen handler (scrolling supports it).' },
      target: { type: 'string', description: 'Other window selector for swap.' },
      next: { type: 'boolean' },
      prev: { type: 'boolean' },
      index: { type: 'number' },
      forward: { type: 'boolean' },
      all: { type: 'boolean' },
      prop: { type: 'string', description: 'set_prop / get_prop: the dynamic property name.' },
      value: { type: 'string' },
      signal: { type: 'integer' },
      tag: { type: 'string' },
      animate: { type: 'boolean', description: 'Ease coordinate moves/resizes (default true; floating windows only).' },
      durationMs: { type: 'number', description: 'Easing duration in milliseconds (default 160).' },
      easing: { type: 'string', enum: ['easeOutCubic', 'linear'] },
      screenshot: { ...SCREENSHOT_FLAG },
    }),
    output: { schema: OUTPUT_SCHEMA, render: renderValue },
    async execute(args, exec) {
      return guard(async () => {
        await service.init()
        const wanted = typeof args.window === 'string' && args.window.trim() !== '' ? args.window : 'activewindow'
        const action = requireString(args.action, 'action')
        const verb = args.verb ?? 'toggle'
        if (service.config.dryRun) return { dryRun: true, would: { action, window: wanted } }
        if (action === 'kill') service.assertAllowed('kill')
        // Hyprland acts on the *active* window when a dispatcher's selector
        // matches nothing, so the selector is resolved to an address first: an
        // unknown window is an error, never a different window's close or kill.
        const selector = await service.windowSelector(wanted, { signal: exec.signal })
        let dispatchResult

        if (action === 'focus') {
          dispatchResult = await call(service, 'focus', { window: selector }, exec)
        } else if (action === 'close' || action === 'center' || action === 'clear_tags') {
          dispatchResult = await call(service, 'window.' + action, { window: selector }, exec)
        } else if (action === 'float' || action === 'pin' || action === 'pseudo' || action === 'deny_from_group' || action === 'kill') {
          dispatchResult = await call(service, 'window.' + action, { window: selector, action: verb }, exec)
        } else if (action === 'fullscreen') {
          // Hyprland fullscreen accepts toggle/set/unset; enable/disable belong to
          // float, pin and pseudo. Translate instead of sending a rejected verb.
          const fullscreenAction = verb === 'enable' || verb === 'on' ? 'set' : verb === 'disable' || verb === 'off' ? 'unset' : verb
          dispatchResult = await call(service, 'window.fullscreen', {
            window: selector,
            action: fullscreenAction,
            mode: args.fullscreen_mode ?? 'fullscreen',
            layout_aware: args.layout_aware !== false,
          }, exec)
        } else if (action === 'move') {
          const move = buildMove(args, selector)
          const resolved = await service.findWindow(selector, { signal: exec.signal })
          if (!resolved) fail(Code.WINDOW_NOT_FOUND, 'No window matched "' + selector + '".')
          const coordinateMove = args.x !== undefined && args.y !== undefined && !args.workspace && !args.monitor && !args.direction
          if (coordinateMove && resolved.floating !== true) {
            fail(Code.NOT_SUPPORTED, 'Window "' + selector + '" is tiled, so its geometry is owned by the layout. Float it first, move it between workspaces/monitors, or use hypr_layout.')
          }
          if (coordinateMove && optionalBoolean(args.animate, true)) {
            dispatchResult = await animateMove(service, selector, resolved, args, exec)
          } else {
            dispatchResult = await call(service, 'window.move', move, exec)
          }
        } else if (action === 'resize') {
          if (args.x === undefined || args.y === undefined) fail(Code.INVALID_ARGUMENT, 'resize requires x and y (width/height).')
          const resolved = await service.findWindow(selector, { signal: exec.signal })
          if (!resolved) fail(Code.WINDOW_NOT_FOUND, 'No window matched "' + selector + '".')
          if (resolved.floating !== true) fail(Code.NOT_SUPPORTED, 'Window "' + selector + '" is tiled; float it before resizing it by coordinates.')
          const from = asSize(resolved.size)
          const size = args.relative
            ? { w: from.w + Number(args.x), h: from.h + Number(args.y) }
            : { w: Number(args.x), h: Number(args.y) }
          if (optionalBoolean(args.animate, true)) {
            dispatchResult = await animateResize(service, selector, resolved, size, args, exec)
          } else {
            dispatchResult = await call(service, 'window.resize', { window: selector, x: size.w, y: size.h, relative: false }, exec)
          }
        } else if (action === 'swap') {
          const swap = {}
          if (args.direction) swap.direction = args.direction
          else if (typeof args.target === 'string') swap.target = args.target
          else if (args.next) swap.next = true
          else if (args.prev) swap.prev = true
          else fail(Code.INVALID_ARGUMENT, 'swap requires direction, target, next or prev.')
          dispatchResult = await call(service, 'window.swap', { window: selector, ...swap }, exec)
        } else if (action === 'cycle_next') {
          dispatchResult = await call(service, 'window.cycle_next', { window: selector, next: args.next !== false }, exec)
        } else if (action === 'tag') {
          dispatchResult = await call(service, 'window.tag', { window: selector, tag: requireString(args.tag, 'tag') }, exec)
        } else if (action === 'group_toggle') {
          // into_group / into_or_create_group / out_of_group belong to
          // hl.window.move, not hl.group.toggle: the toggle dispatcher takes
          // only a window, so a direction was silently dropped and the window
          // was toggled in or out of whatever group it happened to be in.
          const grouped =
            args.into_group !== undefined || args.into_or_create_group !== undefined || args.out_of_group !== undefined
          dispatchResult = grouped
            ? await call(service, 'window.move', buildMove(args, selector), exec)
            : await call(service, 'group.toggle', { window: selector }, exec)
        } else if (action === 'group_next' || action === 'group_prev') {
          dispatchResult = await call(service, 'group.' + (action === 'group_next' ? 'next' : 'prev'), { window: selector }, exec)
        } else if (action === 'group_active') {
          dispatchResult = await call(service, 'group.active', { window: selector, index: Number(args.index ?? 0) }, exec)
        } else if (action === 'group_lock') {
          dispatchResult = await call(service, 'group.lock', args.all ? { all: true, action: verb } : { window: selector, action: verb }, exec)
        } else if (action === 'group_move') {
          const grouped =
            args.into_group !== undefined || args.into_or_create_group !== undefined || args.out_of_group !== undefined
          dispatchResult = grouped
            ? await call(service, 'window.move', buildMove(args, selector), exec)
            : await call(service, 'group.move_window', { forward: args.forward !== false }, exec)
        } else if (action === 'zorder') {
          dispatchResult = await call(service, 'window.alter_zorder', { window: selector, mode: args.value ?? 'top' }, exec)
        } else if (action === 'set_prop') {
          dispatchResult = await call(service, 'window.set_prop', {
            window: selector,
            prop: requireString(args.prop, 'prop'),
            value: String(args.value ?? ''),
          }, exec)
        } else if (action === 'signal') {
          dispatchResult = await call(service, 'window.signal', { window: selector, signal: optionalInteger(args.signal, 15, 'signal', 64) }, exec)
        } else if (action === 'bring_to_top' || action === 'toggle_swallow') {
          // Hyprland 0.57 exposes these without a window argument: they act on
          // the active window, so a different target is focused first and the
          // result says the focus moved instead of silently touching another one.
          const active = await service.activeWindow({ signal: exec.signal }).catch(() => null)
          const isActive = active && 'address:' + active.address === selector
          if (!isActive) {
            const focused = await call(service, 'focus', { window: selector }, exec)
            if (focused && focused.ok !== true) {
              fail(actionFailureCode(focused.error), cleanActionError(focused.error) || 'Focusing "' + selector + '" failed.')
            }
          }
          dispatchResult = await call(service, 'window.' + action, undefined, exec)
          if (!isActive) dispatchResult = { ...dispatchResult, focusedFirst: true }
        } else if (action === 'fullscreen_state') {
          // hl.dsp.window.fullscreen_state cannot be constructed on 0.57.2 (every
          // argument shape returns nil), and the window list already reports the
          // state, so it is read from there instead of dispatched.
          const target = await service.findWindow(selector, { signal: exec.signal })
          if (!target) fail(Code.WINDOW_NOT_FOUND, 'No window matched "' + selector + '".')
          const state = target.fullscreen ?? { mode: 0, client: 0, handler: 'default' }
          return {
            applied: 'fullscreen_state',
            window: target,
            fullscreen: {
              mode: state.mode === 0 ? 'none' : state.mode === 1 ? 'fullscreen' : 'maximized',
              client: state.client === 0 ? 'none' : state.client === 1 ? 'fullscreen' : 'maximized',
              handler: state.handler,
            },
          }
        } else if (action === 'group_lock_active') {
          dispatchResult = await call(service, 'group.lock_active', args.all ? { all: true, action: verb } : { window: selector, action: verb }, exec)
        } else if (action === 'get_prop') {
          // The read half of set_prop: hyprctl getprop answers the value the
          // property holds now, so a write can be checked instead of assumed.
          const prop = requireString(args.prop, 'prop')
          const target = await service.findWindow(selector, { signal: exec.signal })
          if (!target || typeof target.address !== 'string') fail(Code.WINDOW_NOT_FOUND, 'get_prop needs a resolved window address.')
          const address = target.address
          const reply = await service.request('getprop ' + address + ' ' + prop, { signal: exec.signal, allowUnknown: true })
          dispatchResult = { ok: true, value: String(reply ?? '').trim() }
        } else {
          fail(Code.INVALID_ARGUMENT, 'Unsupported action "' + action + '".')
        }

        if (dispatchResult && dispatchResult.ok !== true) {
          // Hyprland answers with the Lua error it hit; name it with the code a
          // caller can branch on instead of the chunk's own location.
          fail(actionFailureCode(dispatchResult.error), cleanActionError(dispatchResult.error) || 'Hyprland rejected the action.')
        }
        const resolved = await service.findWindow(selector, { signal: exec.signal }).catch(() => null)
        let window = resolved
        if (resolved && typeof resolved.address === 'string') {
          window = await service
            .windows({ signal: exec.signal, filter: { address: resolved.address } })
            .then((list) => list[0] ?? resolved)
            .catch(() => resolved)
        }
        const value = { applied: action, window: window ?? null }
        if (args.screenshot === true && (await shouldAttach(service, exec, llm, true))) {
          value.capture = await captureAndAttach(service, { target: 'window', window: selector, signal: exec.signal })
        }
        return value
      })
    },
  }
}

function asSize(value) {
  if (Array.isArray(value)) return { w: Number(value[0]) || 0, h: Number(value[1]) || 0 }
  if (value && typeof value === 'object') return { w: Number(value.w ?? value.x) || 0, h: Number(value.h ?? value.y) || 0 }
  return { w: 0, h: 0 }
}

function buildMove(args, selector) {
  const payload = { window: selector }
  if (args.workspace !== undefined) {
    payload.workspace = String(args.workspace)
    payload.follow = args.follow !== false
  } else if (args.monitor !== undefined) {
    payload.monitor = String(args.monitor)
    payload.follow = args.follow !== false
  } else if (args.direction !== undefined) {
    payload.direction = args.direction
    if (args.group_aware === true) payload.group_aware = true
  } else if (args.into_group !== undefined) {
    payload.into_group = args.into_group
  } else if (args.into_or_create_group !== undefined) {
    payload.into_or_create_group = args.into_or_create_group
  } else if (args.out_of_group !== undefined) {
    payload.out_of_group = args.out_of_group
  } else if (args.x !== undefined && args.y !== undefined) {
    payload.x = Number(args.x)
    payload.y = Number(args.y)
    payload.relative = args.relative === true
  } else {
    fail(Code.INVALID_ARGUMENT, 'move requires x+y, workspace, monitor, direction, into_group, into_or_create_group or out_of_group.')
  }
  return payload
}

async function call(service, path, payload, exec) {
  const expression = 'hl.dsp.' + path + '(' + (payload === undefined ? '' : luaValue(payload)) + ')'
  return service.dispatchExpression(expression, { signal: exec.signal })
}

function delay(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      const error = new Error('The operation was aborted.')
      error.name = 'AbortError'
      reject(error)
      return
    }
    const onAbort = () => {
      clearTimeout(timer)
      const error = new Error('The operation was aborted.')
      error.name = 'AbortError'
      reject(error)
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

async function animateMove(service, selector, window, args, exec) {
  const durationMs = Math.max(16, Math.min(2000, Number(args.durationMs) || 160))
  const from = window.at ?? { x: 0, y: 0 }
  const targetX = args.relative ? Number(from.x) + Number(args.x) : Number(args.x)
  const targetY = args.relative ? Number(from.y) + Number(args.y) : Number(args.y)
  const step = 16
  const totalSteps = Math.max(2, Math.round(durationMs / step))
  const curve = args.easing === 'linear' ? '__t' : '1 - (1 - __t) ^ 3'
  const lines = [
    'local __w = hl.get_window(' + luaQuote(selector) + ')',
    'if __w == nil then return { ok = false, error = "window not found" } end',
    'if __w.floating ~= true then return { ok = false, error = "window is not floating" } end',
    'local __from = __w.at',
    'local __n = 0',
    'local __timer',
    '__timer = hl.timer(function()',
    '  local __w2 = hl.get_window(' + luaQuote(selector) + ')',
    '  if __w2 == nil then __timer:set_enabled(false) return end',
    '  __n = __n + 1',
    '  local __t = __n / ' + totalSteps,
    '  if __t > 1 then __t = 1 end',
    '  local __e = ' + curve,
    '  local __x = __from.x + (' + targetX + ' - __from.x) * __e',
    '  local __y = __from.y + (' + targetY + ' - __from.y) * __e',
    '  hl.dispatch(hl.dsp.window.move({ window = ' + luaQuote(selector) + ', x = __x, y = __y }))',
    '  if __n >= ' + totalSteps + ' then __timer:set_enabled(false) end',
    'end, { timeout = ' + step + ', type = "repeat" })',
    'return { ok = true, from = __from, to = { x = ' + targetX + ', y = ' + targetY + ' } }',
  ]
  const started = await service.lua(lines.join('\n'), { signal: exec.signal })
  if (!started.ok) return { ok: false, error: started.error }
  if (started.value?.ok !== true) return { ok: false, error: started.value?.error ?? 'animation failed' }
  await delay(durationMs + 40, exec.signal)
  return call(service, 'window.move', { window: selector, x: targetX, y: targetY, relative: false }, exec)
}

async function animateResize(service, selector, window, size, args, exec) {
  const durationMs = Math.max(16, Math.min(2000, Number(args.durationMs) || 160))
  const from = asSize(window.size)
  const step = 16
  const totalSteps = Math.max(2, Math.round(durationMs / step))
  const curve = args.easing === 'linear' ? '__t' : '1 - (1 - __t) ^ 3'
  const lines = [
    'local __w = hl.get_window(' + luaQuote(selector) + ')',
    'if __w == nil then return { ok = false, error = "window not found" } end',
    'local __from = __w.size',
    'local __n = 0',
    'local __timer',
    '__timer = hl.timer(function()',
    '  local __w2 = hl.get_window(' + luaQuote(selector) + ')',
    '  if __w2 == nil then __timer:set_enabled(false) return end',
    '  __n = __n + 1',
    '  local __t = __n / ' + totalSteps,
    '  if __t > 1 then __t = 1 end',
    '  local __e = ' + curve,
    '  local __x = __from.x + (' + size.w + ' - __from.x) * __e',
    '  local __y = __from.y + (' + size.h + ' - __from.y) * __e',
    '  hl.dispatch(hl.dsp.window.resize({ window = ' + luaQuote(selector) + ', x = __x, y = __y, relative = false }))',
    '  if __n >= ' + totalSteps + ' then __timer:set_enabled(false) end',
    'end, { timeout = ' + step + ', type = "repeat" })',
    'return { ok = true, from = __from, to = { w = ' + size.w + ', h = ' + size.h + ' } }',
  ]
  const started = await service.lua(lines.join('\n'), { signal: exec.signal })
  if (!started.ok) return { ok: false, error: started.error }
  if (started.value?.ok !== true) return { ok: false, error: started.value?.error ?? 'animation failed' }
  await delay(durationMs + 40, exec.signal)
  return call(service, 'window.resize', { window: selector, x: size.w, y: size.h, relative: false }, exec)
}