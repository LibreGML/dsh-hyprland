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
import { record } from '../hypr/ledger.js'
import { Code, fail } from '../core/errors.js'
import { OUTPUT_SCHEMA, guard, renderValue, requireString, toolParameters } from './helpers.js'
import { LAYOUTS, LAYOUT_HELP } from '../help.js'

const ACTIONS = ['state', 'set', 'message', 'scroll', 'help']

const DESCRIPTION =
  'Inspect and drive the window layout. "state" reports the default layout and each workspace layout; "set" assigns a ' +
  'layout (dwindle, master, scrolling, monocle, lua:<name>) to a workspace or globally; "message" sends a layout ' +
  'message such as "splitratio 0.6", "colresize +0.1", "orientationtop", "cyclenext" or "togglesplit"; ' +
  '"scroll" moves through the scrolling tape (focus-based, so focus survives); "help" returns the per-layout reference.'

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
      direction: { type: 'string', enum: ['left', 'right'], description: 'scroll: which way to move through the tape.' },
      columns: { type: 'integer', description: 'scroll: how many columns to move (default 1).' },
      layout_opts_direction: { type: 'string', description: 'For "set": scrolling direction or master orientation (layout_opts).' },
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
          const layoutBefore = await service
            .lua(
              args.workspace === undefined ?
                'local w = hl.get_active_workspace() return { v = w and w.tiled_layout or nil }' :
                'local w = hl.get_workspace(' + luaQuote(String(args.workspace)) + ') return { v = w and w.tiled_layout or nil }',
              {},
            )
            .catch(() => ({ value: null }))
          const previousLayout = layoutBefore?.value?.v ?? layout
          if (args.workspace === undefined) {
            // A default layout is global: a test (or a crash) that leaves it on
            // "scrolling" makes every later dwindle message fail, which is how
            // one run broke the next. Record the undo in the durable ledger.
            const { record } = await import('../hypr/ledger.js')
            record({
              kind: 'layout',
              detail: 'default layout ' + previousLayout + ' -> ' + layout,
              state: { type: 'layout', default: previousLayout },
              undo: async () => {
                await service.dispatchExpression(
                  'hl.config(' + 'general' + ', ' + 'layout' + ', ' + luaQuote(previousLayout) + ')',
                  { signal: exec.signal },
                )
              },
            })
          }
          const rule = { layout }
          if (args.workspace !== undefined) rule.workspace = String(args.workspace)
          const optsDirection = args.layout_opts_direction ?? (args.direction === 'left' || args.direction === 'right' ? args.direction : undefined)
          if (optsDirection !== undefined) {
            rule.layout_opts = layout === 'master' ? { orientation: String(optsDirection) } : { direction: String(optsDirection) }
          }
          if (args.workspace !== undefined) {
            // A workspace rule schedules a prop refresh that Hyprland runs at the
            // end of the current Lua call; flushing it makes the new layout apply
            // immediately instead of on the next unrelated refresh.
            const result = await service.lua(
              'hl.workspace_rule(' + luaValue(rule) + ')\n' +
                'hl.exec_scheduled_prop_refresh_immediately()\n' +
                'return { applied = true }',
              { signal: exec.signal },
            )
            if (!result.ok || result.value?.applied !== true) fail(Code.HYPRLAND_ACTION_FAILED, result.error ?? 'workspace rule was rejected')
          } else {
            const result = await service.lua('hl.config({ general = { layout = ' + luaQuote(layout) + ' } })\nreturn { applied = true }', { signal: exec.signal })
            if (!result.ok || result.value?.applied !== true) fail(Code.HYPRLAND_ACTION_FAILED, result.error ?? 'config change was rejected')
          }
          // A layout change is runtime state; record the previous one so it can
          // be put back without reloading the config.
          record({
            kind: 'workspace-layout',
            detail: (args.workspace === undefined ? 'default' : 'workspace ' + args.workspace) + ' -> ' + layout,
            undo: async () => {
              if (args.workspace === undefined) {
                await service.lua('hl.config({ general = { layout = ' + luaQuote(previousLayout) + ' } }) return { ok = true }', {}).catch(() => {})
                return
              }
              await service
                .lua(
                  'hl.workspace_rule(' + luaValue({ workspace: String(args.workspace), layout: previousLayout }) + ')' + nl +
                    'hl.exec_scheduled_prop_refresh_immediately() return { ok = true }',
                  {},
                )
                .catch(() => {})
            },
          })
          return { applied: 'set', layout, workspace: args.workspace ?? null, previous: previousLayout }
        }
        if (action === 'message') {
          const message = requireString(args.message, 'message')
          if (service.config.dryRun) return { dryRun: true, would: { action, message } }
          const before = await service.activeWindow({ signal: exec.signal }).catch(() => null)
          const result = await service.dispatchExpression('hl.dsp.layout(' + luaQuote(message) + ')', { signal: exec.signal })
          if (result.ok !== true) fail(Code.HYPRLAND_ACTION_FAILED, result.error ?? 'layout message was rejected')
          // A tape move (move ±col, swapcol) can leave no focused window behind; restore
          // it so later clicks and keys still have a target, and say that it happened.
          const after = await service.activeWindow({ signal: exec.signal }).catch(() => null)
          const value = { applied: 'message', message, result: result.result, focus: after?.class ?? null }
          if (!after && before) {
            const restored = await service
              .dispatchExpression('hl.dsp.focus({ last = true })', { signal: exec.signal })
              .catch(() => ({ ok: false }))
            const focus = await service.activeWindow({ signal: exec.signal }).catch(() => null)
            value.focusRestored = restored.ok === true && focus !== null
            value.focus = focus?.class ?? null
            value.note = 'The layout message left no focused window; focus was restored afterwards with hl.dsp.focus({ last = true }).'
          }
          return value
        }
        if (action === 'scroll') {
          const direction = args.direction === 'left' ? 'left' : 'right'
          const columns = Math.max(1, Math.min(20, Number(args.columns) || 1))
          if (service.config.dryRun) return { dryRun: true, would: { action, direction, columns } }
          const before = await service.windows({ signal: exec.signal })
          let result = { ok: true }
          let moved = 0
          for (let step = 0; step < columns; step += 1) {
            result = await service.dispatchExpression('hl.dsp.layout(' + luaQuote('focus ' + (direction === 'left' ? 'l' : 'r')) + ')', {
              signal: exec.signal,
            })
            // Hitting the edge of the tape is not an error: the layout answers
            // "no window to focus" and nothing moved.
            if (result.ok !== true) break
            moved += 1
          }
          const edge = result.ok !== true
          if (edge && moved === 0) {
            const current = await service.activeWorkspace({ signal: exec.signal }).catch(() => null)
            return {
              applied: 'scroll',
              direction,
              columns,
              moved: 0,
              focus: (await service.activeWindow({ signal: exec.signal }).catch(() => null))?.class ?? null,
              reason:
                result.error ??
                'There is nothing to scroll to in that direction on the active workspace' +
                  (current?.tiledLayout ? ' (' + current.tiledLayout + ' layout)' : '') +
                  '. A single window or column sits at the edge of the tape.',
            }
          }
          const after = await service.windows({ signal: exec.signal })
          const active = await service.activeWindow({ signal: exec.signal }).catch(() => null)
          const shift = (list) => list.filter((window) => window.tiledLayoutShift !== undefined)
          void shift
          return {
            applied: 'scroll',
            direction,
            columns,
            moved,
            ...(edge ? { atEdge: true } : {}),
            focus: active?.class ?? null,
            windows: after.map((window) => ({ class: window.class, x: window.at?.x })),
            before: before.map((window) => ({ class: window.class, x: window.at?.x })),
            note: 'Scrolling uses the layout focus message, so focus and the tape stay consistent.',
          }
        }
        fail(Code.INVALID_ARGUMENT, 'Unsupported action "' + action + '".')
      })
    },
  }
}

function luaValueSafe(value) {
  return JSON.stringify(value)
}