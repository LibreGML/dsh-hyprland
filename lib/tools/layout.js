/**
 * hypr_layout: read and drive the active layout.
 *
 * Hyprland exposes one generic entry point for layout commands,
 * hl.dsp.layout("message"); the message vocabulary depends on the layout that
 * owns the workspace (scrolling, dwindle, master, monocle, or a custom
 * lua:<name> layout registered through hl.layout.register).
 * @module dsh-hyprland/tools/layout
 */
import { luaQuote, luaValue } from '../hypr/lua.js'
import { Code, fail } from '../errors.js'
import { OUTPUT_SCHEMA, guard, renderValue, requireString, toolParameters } from './helpers.js'
import { LAYOUTS, LAYOUT_HELP } from '../help.js'

const ACTIONS = ['state', 'set', 'message', 'help']

const DESCRIPTION =
  'Inspect and drive the window layout. "state" reports the default layout and each workspace layout; "set" assigns a ' +
  'layout (dwindle, master, scrolling, monocle, lua:<name>) to a workspace or globally; "message" sends a layout ' +
  'message such as "splitratio 0.6", "colresize +0.1", "orientationtop", "cyclenext" or "togglesplit"; "help" returns ' +
  'the per-layout message reference.'

export function createLayoutTool(toolkit) {
  const { service } = toolkit
  return {
    name: 'hypr_layout',
    description: DESCRIPTION,
    parameters: toolParameters({
      action: { type: 'string', enum: ACTIONS, required: true },
      layout: { type: 'string', description: 'dwindle, master, scrolling, monocle, or lua:<name>.' },
      workspace: { type: 'string', description: 'Workspace selector for "set" (omit to change the default layout).' },
      message: { type: 'string', description: 'Layout message for "message".' },
      direction: { type: 'string', description: 'scrolling direction or master orientation for "set" (layout_opts).' },
    }),
    output: { schema: OUTPUT_SCHEMA, render: renderValue },
    async execute(args, exec) {
      return guard(async () => {
        await service.init()
        const action = requireString(args.action, 'action')
        if (action === 'help') return { help: LAYOUT_HELP, layouts: LAYOUTS }
        if (action === 'state') {
          const workspaces = await service.workspaces({ signal: exec.signal })
          const general = await service.lua('return hl.get_config("general.layout")', { signal: exec.signal })
          const options = await service.lua(
            'return { scrolling = hl.get_config("scrolling"), dwindle = hl.get_config("dwindle"), master = hl.get_config("master") }',
            { signal: exec.signal },
          )
          return {
            default: general.ok ? general.value : null,
            workspaces: workspaces.map((workspace) => ({ id: workspace.id, name: workspace.name, layout: workspace.tiledLayout })),
            options: options.ok ? options.value : null,
            available: LAYOUTS,
          }
        }
        if (action === 'set') {
          const layout = requireString(args.layout, 'layout')
          if (!LAYOUTS.includes(layout) && !layout.startsWith('lua:')) {
            fail(Code.INVALID_ARGUMENT, 'Unknown layout "' + layout + '". Use dwindle, master, scrolling, monocle or lua:<name>.')
          }
          if (service.config.dryRun) return { dryRun: true, would: { action, layout, workspace: args.workspace } }
          const rule = { layout }
          if (args.workspace !== undefined) rule.workspace = String(args.workspace)
          if (args.direction !== undefined) {
            rule.layout_opts = layout === 'master' ? { orientation: String(args.direction) } : { direction: String(args.direction) }
          }
          if (args.workspace !== undefined) {
            const result = await service.lua('hl.workspace_rule(' + luaValue(rule) + ')\nreturn { applied = true }', { signal: exec.signal })
            if (!result.ok || result.value?.applied !== true) fail(Code.HYPRLAND_ACTION_FAILED, result.error ?? 'workspace rule was rejected')
          } else {
            const result = await service.lua('hl.config({ general = { layout = ' + luaQuote(layout) + ' } })\nreturn { applied = true }', { signal: exec.signal })
            if (!result.ok || result.value?.applied !== true) fail(Code.HYPRLAND_ACTION_FAILED, result.error ?? 'config change was rejected')
          }
          return { applied: 'set', layout, workspace: args.workspace ?? null }
        }
        if (action === 'message') {
          const message = requireString(args.message, 'message')
          if (service.config.dryRun) return { dryRun: true, would: { action, message } }
          const result = await service.dispatchExpression('hl.dsp.layout(' + luaQuote(message) + ')', { signal: exec.signal })
          if (result.ok !== true) fail(Code.HYPRLAND_ACTION_FAILED, result.error ?? 'layout message was rejected')
          return { applied: 'message', message, result: result.result }
        }
        fail(Code.INVALID_ARGUMENT, 'Unsupported action "' + action + '".')
      })
    },
  }
}

function luaValueSafe(value) {
  return JSON.stringify(value)
}