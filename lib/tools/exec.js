/**
 * hypr_exec: launch programs and show notifications.
 * @module dsh-hyprland/tools/exec
 */
import { spawn } from 'node:child_process'
import { luaValue } from '../hypr/lua.js'
import { Code, fail } from '../core/errors.js'
import { OUTPUT_SCHEMA, guard, renderValue, requireString, toolParameters } from './helpers.js'

const ICONS = ['none', 'warn', 'warning', 'info', 'hint', 'err', 'error', 'confused', 'question', 'ok']

const DESCRIPTION =
  'Launch an application (through Hyprland so window rules apply, or directly with argv to learn its pid), optionally wait ' +
  'for its window, and push a Hyprland notification. The wait is event driven and returns the opened window snapshot. ' +
  'Also the compositor-level switches no other tool covers: force_renderer_reload (a screen-size or scale change that ' +
  'the layout did not notice), force_idle and release_input_capture (drop an input grab a stuck client holds), and no_op.'

export function createExecTool(toolkit) {
  const { service } = toolkit
  return {
    name: 'hypr_exec',
    description: DESCRIPTION,
    parameters: toolParameters({
      action: { type: 'string', enum: ['run', 'notify', 'open', 'force_renderer_reload', 'force_idle', 'release_input_capture', 'no_op'], required: true },
      command: { type: 'string', description: 'Shell command for "run" (executed through the compositor).' },
      argv: { type: 'array', items: { type: 'string' }, description: 'Direct argv for "run" (no shell; returns the pid).' },
      env: { type: 'object', additionalProperties: true, description: 'Environment for the launched program, e.g. {GTK_MODULES: "gail:atk-bridge"} to expose accessibility.' },
      rules: { description: 'Window rules applied to the launched window: {workspace, float, move, size, no_initial_focus, ...}.' },
      wait: {
        type: 'object',
        additionalProperties: false,
        description: 'Wait for the launched window.',
        properties: {
          class: { type: 'string' },
          title: { type: 'string' },
          timeoutMs: { type: 'integer' },
        },
      },
      text: { type: 'string', description: 'Notification text.' },
      durationMs: { type: 'integer', description: 'Notification duration (default 3000).' },
      icon: { type: 'string', enum: ICONS, description: 'Notification icon (default info).' },
      color: { description: 'Notification color (0 for the icon default).' },
      font_size: { type: 'integer' },
      seconds: { type: 'number', description: 'force_idle: how long to stay idle before the renderer is forced (default 0).' },
    }),
    output: { schema: OUTPUT_SCHEMA, render: renderValue },
    async execute(args, exec) {
      return guard(async () => {
        await service.init()
        const action = requireString(args.action, 'action')
        if (action === 'notify') {
          const text = requireString(args.text, 'text')
          if (service.config.dryRun) return { dryRun: true, would: { action, text } }
          const payload = { text, timeout: Math.max(0, Number(args.durationMs) || 3000) }
          if (args.icon !== undefined) payload.icon = String(args.icon)
          if (args.color !== undefined) payload.color = args.color
          if (args.font_size !== undefined) payload.font_size = Number(args.font_size)
          const result = await service.lua('local __n = hl.notification.create(' + luaValue(payload) + ')\nreturn { notified = __n ~= nil }', { signal: exec.signal })
          if (!result.ok || result.value?.notified !== true) fail(Code.HYPRLAND_ACTION_FAILED, result.error ?? 'The notification was rejected.')
          return { notified: true, text }
        }
        if (action === 'open') {
          // Handing a target to the desktop's default application. A scheme that
          // runs content (javascript:, data:, file:) is refused, and a path that
          // does not exist is refused, because xdg-open answers neither usefully.
          const target = String(args.path ?? args.command ?? '')
          if (target === '') fail(Code.INVALID_ARGUMENT, 'open needs "path": a file, a directory or a URL.')
          const { openTarget } = await import('../core/open.js')
          const opened = await openTarget(target, service.env ?? process.env, { dryRun: service.config.dryRun === true, reveal: args.reveal === true, signal: exec.signal })
          return { action, ...opened }
        }
        if (action === 'run') {
          if (service.config.dryRun) return { dryRun: true, would: { action, command: args.command, argv: args.argv, rules: args.rules } }
          let pid
          const extraEnv = args.env && typeof args.env === 'object' ? args.env : undefined
          if (Array.isArray(args.argv) && args.argv.length > 0) {
            const [command, ...rest] = args.argv.map(String)
            const child = spawn(command, rest, { detached: true, stdio: 'ignore', env: { ...process.env, ...(extraEnv ?? {}) } })
            child.unref()
            pid = child.pid
            if (!pid) fail(Code.INTERNAL, 'Failed to spawn the requested process.')
          } else {
            const baseCommand = requireString(args.command, 'command')
            const prefix = extraEnv
              ? Object.entries(extraEnv).map(([key, value]) => String(key) + '=' + quoteShell(String(value))).join(' ') + ' '
              : ''
            const command = prefix + baseCommand
            const expression = 'hl.dsp.exec_cmd(' + luaValue(command) + (args.rules !== undefined ? ', ' + luaValue(args.rules) : '') + ')'
            const result = await service.dispatchExpression(expression, { signal: exec.signal })
            if (result.ok !== true) fail(Code.HYPRLAND_ACTION_FAILED, result.error ?? 'Hyprland failed to start the command.')
          }
          const value = { launched: true, pid: pid ?? null }
          if (args.wait && typeof args.wait === 'object') {
            const timeoutMs = Math.max(200, Math.min(60000, Number(args.wait.timeoutMs) || 8000))
            const predicate = (event) => {
              if (event.name !== 'openwindow') return false
              const fields = event.fields
              if (typeof args.wait.class === 'string' && fields[2] !== args.wait.class) return false
              if (typeof args.wait.title === 'string' && !String(fields[3] ?? '').includes(args.wait.title)) return false
              return true
            }
            const outcome = await service.events.wait(predicate, { timeoutMs, signal: exec.signal })
            value.wait = { matched: outcome.matched, elapsedMs: outcome.elapsedMs }
            if (outcome.matched) {
              const address = String(outcome.event.fields[0] ?? '')
              const wanted = typeof args.wait.class === 'string' ? args.wait.class : undefined
              await new Promise((resolve) => setTimeout(resolve, 120))
              let window = null
              if (address !== '') {
                window = await service.findWindow('address:' + address, { signal: exec.signal }).catch(() => null)
              }
              if (!window && wanted !== undefined) {
                const list = await service.windows({ signal: exec.signal }).catch(() => [])
                window = list.find((item) => item.class === wanted) ?? null
              }
              value.window = window
            }
          }
          return value
        }
        if (action === 'force_renderer_reload' || action === 'release_input_capture' || action === 'no_op') {
          // The three switches take no argument: hl.dsp.<name>() is the whole
          // call, so a payload would make the constructor return nil.
          if (service.config.dryRun) return { dryRun: true, would: { action } }
          const result = await service.dispatchExpression('hl.dsp.' + action + '()', { signal: exec.signal })
          if (result.ok !== true) fail(Code.HYPRLAND_ACTION_FAILED, result.error ?? 'Hyprland rejected ' + action + '.')
          return { applied: action, passEvent: result.result?.pass_event === true }
        }
        if (action === 'force_idle') {
          if (service.config.dryRun) return { dryRun: true, would: { action, seconds: args.seconds } }
          const seconds = Math.max(0, Math.min(3600, Number(args.seconds) || 0))
          const result = await service.dispatchExpression('hl.dsp.force_idle(' + seconds + ')', { signal: exec.signal })
          if (result.ok !== true) fail(Code.HYPRLAND_ACTION_FAILED, result.error ?? 'Hyprland rejected force_idle.')
          return { applied: action, seconds }
        }
        fail(Code.INVALID_ARGUMENT, 'Unsupported action "' + action + '".')
      })
    },
  }
}
