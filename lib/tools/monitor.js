/**
 * hypr_monitor: monitor configuration and power state.
 * @module dsh-hyprland/tools/monitor
 */
import { luaQuote, luaValue } from '../hypr/lua.js'
import { Code, fail } from '../core/errors.js'
import { OUTPUT_SCHEMA, SCREENSHOT_FLAG, captureAndAttach, guard, renderValue, requireString, shouldAttach, toolParameters } from './helpers.js'
import { writeMonitorRule } from '../hypr/rules.js'

const ACTIONS = ['state', 'focus', 'dpms', 'configure', 'fake_output']

const DESCRIPTION =
  'Focus, power and configure Hyprland monitors. "configure" applies a monitor rule (mode, position, scale, transform, ' +
  'mirror, disabled, reserved_area, vrr, bitdepth, cm) exactly like hl.monitor(); "dpms" turns a monitor off/on the ' +
  'screensaver way; "fake_output" creates or removes a headless output for testing or remote streaming.'

export function createMonitorTool(toolkit) {
  const { service, llm } = toolkit
  return {
    name: 'hypr_monitor',
    description: DESCRIPTION,
    parameters: toolParameters({
      action: { type: 'string', enum: ACTIONS, required: true },
      monitor: { type: 'string', description: 'Output name (eDP-1, DP-1) or "desc:..." description prefix.' },
      dpms: { type: 'string', enum: ['on', 'off', 'toggle'] },
      mode: { type: 'string', description: 'Mode: preferred, highres, highrr, maxwidth, WxH@Hz, or "modeline ...".' },
      position: { type: 'string', description: 'Position: auto, auto-right, auto-left, auto-up, auto-down, or "x,y".' },
      scale: { type: 'string', description: 'Scale factor or "auto".' },
      transform: { type: 'integer', description: 'Transform 0-7.' },
      mirror: { type: 'string', description: 'Output to mirror.' },
      disabled: { type: 'boolean' },
      reserved_area: { type: 'string', description: 'Reserved area: integer or css gaps "top right bottom left".' },
      vrr: { type: 'integer', description: 'VRR mode -1..3.' },
      bitdepth: { type: 'integer' },
      cm: { type: 'string', description: 'Color management preset.' },
      backend: { type: 'string', enum: ['headless', 'wayland', 'auto'], description: 'Backend for fake_output create.' },
      name: { type: 'string', description: 'Fake output name.' },
      remove: { type: 'boolean', description: 'Remove a fake output instead of creating it.' },
      screenshot: { ...SCREENSHOT_FLAG },
    }),
    output: { schema: OUTPUT_SCHEMA, render: renderValue },
    async execute(args, exec) {
      return guard(async () => {
        await service.init()
        const action = requireString(args.action, 'action')
        if (action === 'state') {
          const { monitors, focused } = await service.monitors({ signal: exec.signal })
          return {
            action,
            focused: focused?.name ?? null,
            monitors: monitors.map((monitor) => ({
              name: monitor.name,
              description: monitor.description ?? null,
              width: monitor.width,
              height: monitor.height,
              refreshRate: monitor.refreshRate,
              scale: monitor.scale,
              transform: monitor.transform ?? 0,
              box: monitor.box,
              focused: monitor.focused === true,
              disabled: monitor.disabled === true,
              currentFormat: monitor.currentFormat ?? null,
              availableModes: (monitor.availableModes ?? []).slice(0, 64),
            })),
          }
        }
        if (service.config.dryRun) return { dryRun: true, would: { action, monitor: args.monitor } }
        let result
        if (action === 'focus') {
          result = await service.dispatchExpression('hl.dsp.focus({ monitor = ' + luaQuote(requireString(args.monitor, 'monitor')) + ' })', { signal: exec.signal })
        } else if (action === 'dpms') {
          const verb = args.dpms ?? 'toggle'
          const payload = { action: verb === 'on' ? 'enable' : verb === 'off' ? 'disable' : 'toggle' }
          if (args.monitor !== undefined) payload.monitor = String(args.monitor)
          result = await service.dispatchExpression('hl.dsp.dpms(' + luaValue(payload) + ')', { signal: exec.signal })
        } else if (action === 'configure') {
          const rule = { output: requireString(args.monitor, 'monitor') }
          for (const key of ['mode', 'position', 'scale', 'mirror', 'cm']) {
            if (args[key] !== undefined) rule[key] = String(args[key])
          }
          for (const key of ['transform', 'vrr', 'bitdepth']) {
            if (args[key] !== undefined) rule[key] = Number(args[key])
          }
          if (args.disabled !== undefined) rule.disabled = args.disabled === true
          if (args.reserved_area !== undefined) rule.reserved_area = String(args.reserved_area)
          const written = await writeMonitorRule(service.client, rule, { signal: exec.signal })
          if (!written.ok) fail(Code.HYPRLAND_ACTION_FAILED, written.error ?? 'monitor rule was rejected')
          result = { ok: true }
        } else if (action === 'fake_output') {
          if (args.remove === true) {
            const name = requireString(args.name, 'name')
            const reply = await service.request('/output remove ' + name, { signal: exec.signal })
            if (reply.trim() !== 'ok') fail(Code.HYPRLAND_ACTION_FAILED, 'Hyprland refused to remove the output: ' + reply.trim())
          } else {
            const backend = args.backend ?? 'headless'
            const name = args.name ? ' ' + args.name : ''
            const reply = await service.request('/output create ' + backend + name, { signal: exec.signal })
            if (reply.trim() !== 'ok') fail(Code.HYPRLAND_ACTION_FAILED, 'Hyprland refused to create the output: ' + reply.trim())
          }
          result = { ok: true }
        } else {
          fail(Code.INVALID_ARGUMENT, 'Unsupported action "' + action + '".')
        }
        if (result && result.ok !== true && result.result === undefined) {
          fail(Code.HYPRLAND_ACTION_FAILED, result.error ?? 'Hyprland rejected the action.')
        }
        const { monitors, focused } = await service.monitors({ signal: exec.signal })
        const value = { applied: action, monitors, focused: focused?.name ?? null }
        if (args.screenshot === true && (await shouldAttach(service, exec, llm, true))) {
          value.capture = await captureAndAttach(service, { target: 'monitor', signal: exec.signal })
        }
        return value
      })
    },
  }
}
