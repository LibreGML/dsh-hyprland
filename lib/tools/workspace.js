/**
 * hypr_workspace: workspace operations.
 * @module dsh-hyprland/tools/workspace
 */
import { luaQuote, luaValue } from '../hypr/lua.js'
import { Code, fail } from '../core/errors.js'
import { actionFailureCode, cleanActionError } from '../hypr/errors.js'
import { OUTPUT_SCHEMA, SCREENSHOT_FLAG, captureAndAttach, guard, renderValue, requireString, shouldAttach, toolParameters } from './helpers.js'

const ACTIONS = ['focus', 'create', 'rename', 'move', 'move_window', 'swap_monitors', 'toggle_special', 'change_id']

const DESCRIPTION =
  'Switch, create, rename and move Hyprland workspaces, move windows between them, swap two monitors\' workspaces, ' +
  'toggle named special (scratchpad) workspaces and renumber a workspace. Workspaces are referenced by name or id; ' +
  'special workspaces use "special:name" when a normal workspace selector is expected.'

export function createWorkspaceTool(toolkit) {
  const { service, llm } = toolkit
  return {
    name: 'hypr_workspace',
    description: DESCRIPTION,
    parameters: toolParameters({
      action: { type: 'string', enum: ACTIONS, required: true },
      workspace: { type: 'string', description: 'Workspace name/id, or "special:name" where a workspace selector is expected.' },
      name: { type: 'string', description: 'New name (rename) or special-workspace name (toggle_special).' },
      monitor: { type: 'string', description: 'Target monitor name.' },
      monitor2: { type: 'string', description: 'Second monitor for swap_monitors.' },
      window: { type: 'string', description: 'Window selector for move_window (default activewindow).' },
      follow: { type: 'boolean', description: 'Follow the window when moving it (default true).' },
      id: { type: 'integer', description: 'New numeric id (change_id).' },
      screenshot: { ...SCREENSHOT_FLAG },
    }),
    output: { schema: OUTPUT_SCHEMA, render: renderValue },
    async execute(args, exec) {
      return guard(async () => {
        await service.init()
        const action = requireString(args.action, 'action')
        if (service.config.dryRun) return { dryRun: true, would: { action, workspace: args.workspace, name: args.name } }
        let result
        if (action === 'focus' || action === 'create') {
          result = await dispatch(service, 'focus', { workspace: requireString(args.workspace, 'workspace') }, exec)
        } else if (action === 'rename') {
          // Hyprland accepts a rename of a workspace that does not exist and
          // changes nothing, so the result is checked against the workspace
          // list instead of reporting a success that never happened.
          const wanted = requireString(args.workspace, 'workspace')
          result = await dispatch(service, 'workspace.rename', {
            workspace: /^\d+$/.test(wanted) ? Number(wanted) : wanted,
            name: requireString(args.name, 'name'),
          }, exec)
          if (result && result.ok === true) {
            const spaces = await service.workspaces({ signal: exec.signal }).catch(() => [])
            if (!spaces.some((space) => String(space.name) === String(args.name))) {
              fail(Code.INVALID_ARGUMENT, 'No workspace "' + wanted + '" was renamed: the compositor reports no workspace with that name.')
            }
          }
        } else if (action === 'move') {
          if (!args.monitor) fail(Code.INVALID_ARGUMENT, 'move requires monitor.')
          result = await dispatch(service, 'workspace.move', {
            ...(args.workspace !== undefined ? { workspace: String(args.workspace) } : {}),
            monitor: String(args.monitor),
          }, exec)
        } else if (action === 'move_window') {
          if (!args.workspace) fail(Code.INVALID_ARGUMENT, 'move_window requires workspace.')
          // Resolved first for the same reason as hypr_window: an unmatched
          // selector would move the active window instead of failing.
          const moved = await service.windowSelector(args.window ?? 'activewindow', { signal: exec.signal })
          result = await dispatch(service, 'window.move', {
            window: moved,
            workspace: String(args.workspace),
            follow: args.follow !== false,
          }, exec)
        } else if (action === 'swap_monitors') {
          if (!args.monitor || !args.monitor2) fail(Code.INVALID_ARGUMENT, 'swap_monitors requires monitor and monitor2.')
          result = await dispatch(service, 'workspace.swap_monitors', { monitor1: String(args.monitor), monitor2: String(args.monitor2) }, exec)
        } else if (action === 'toggle_special') {
          result = await dispatch(service, 'workspace.toggle_special', String(args.name ?? args.workspace ?? ''), exec)
        } else if (action === 'change_id') {
          if (!Number.isInteger(args.id) || args.id <= 0) fail(Code.INVALID_ARGUMENT, 'change_id requires a positive integer id.')
          // hl.workspace.change_id matches the workspace by its numeric id: a
          // string ("7") is rejected with "no such workspace", so every call
          // used to fail. A name is resolved to the id it currently holds.
          const wanted = requireString(args.workspace, 'workspace')
          let current = Number(wanted)
          if (!Number.isInteger(current) || current <= 0) {
            const spaces = await service.workspaces({ signal: exec.signal }).catch(() => [])
            const found = spaces.find((space) => String(space.name) === wanted)
            if (!found) fail(Code.INVALID_ARGUMENT, 'No workspace named "' + wanted + '" exists; change_id needs the id it holds now.')
            current = found.id
          }
          result = await dispatch(service, 'workspace.change_id', { workspace: current, id: args.id }, exec)
        } else {
          fail(Code.INVALID_ARGUMENT, 'Unsupported action "' + action + '".')
        }
        // The Lua chunk prefix ("=[C]:-1:") belongs to the compositor, not to
        // the caller's error, and a missing window/workspace has its own code.
        if (result && result.ok !== true) {
          const message = cleanActionError(result.error ?? '') || 'Hyprland rejected the action.'
          fail(actionFailureCode(result.error ?? ''), message)
        }
        const value = { applied: action, workspaces: await service.workspaces({ signal: exec.signal }) }
        if (args.screenshot === true && (await shouldAttach(service, exec, llm, true))) {
          value.capture = await captureAndAttach(service, { target: 'monitor', signal: exec.signal })
        }
        return value
      })
    },
  }
}

async function dispatch(service, path, payload, exec) {
  const expression = 'hl.dsp.' + path + '(' + (typeof payload === 'string' ? luaQuote(payload) : luaValue(payload)) + ')'
  return service.dispatchExpression(expression, { signal: exec.signal })
}
