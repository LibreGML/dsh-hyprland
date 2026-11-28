/**
 * hypr_bar: read and control the status bar.
 * @module dsh-hyprland/tools/bar
 */
import { BAR_SIGNAL_RELOAD, BAR_SIGNAL_TOGGLE, BAR_TOGGLE_HINT, readBars, signalBars } from '../desktop/shell.js'
import { Code, fail } from '../core/errors.js'
import { OUTPUT_SCHEMA, guard, renderValue, requireString, toolParameters } from './helpers.js'

const DESCRIPTION =
  'Read the status bar (waybar/polybar) and control it. "status" lists every bar layer with its geometry and every ' +
  'module label, description and clickable centre read through AT-SPI; "toggle" hides or shows the bar (Waybar SIGUSR1); ' +
  '"reload" reloads it (SIGUSR2). Hiding the bar gives a clean full-screen capture.'

export function createBarTool(toolkit) {
  const { service } = toolkit
  return {
    name: 'hypr_bar',
    description: DESCRIPTION,
    parameters: toolParameters({
      action: { type: 'string', enum: ['status', 'toggle', 'reload'], required: true },
    }),
    output: { schema: OUTPUT_SCHEMA, render: renderValue },
    async execute(args, exec) {
      return guard(async () => {
        await service.init()
        const action = requireString(args.action, 'action')
        if (action === 'status') {
          const bars = await readBars(service, { signal: exec.signal })
          return { action, ...bars }
        }
        if (service.config.dryRun) return { dryRun: true, would: { action } }
        if (action === 'toggle') {
          const before = (await readBars(service, { signal: exec.signal })).bars.length > 0
          const sent = await signalBars(BAR_SIGNAL_TOGGLE, { signal: exec.signal })
          await new Promise((resolve) => setTimeout(resolve, 260))
          const after = (await readBars(service, { signal: exec.signal })).bars.length > 0
          const value = { action, ...sent, visibleBefore: before, visible: after, changed: before !== after }
          if (!value.changed) value.hint = BAR_TOGGLE_HINT
          return value
        }
        if (action === 'reload') {
          const sent = await signalBars(BAR_SIGNAL_RELOAD, { signal: exec.signal })
          return { action, ...sent }
        }
        fail(Code.INVALID_ARGUMENT, 'Unknown bar action "' + action + '".')
      })
    },
  }
}
