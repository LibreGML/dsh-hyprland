/**
 * hypr_config: runtime configuration, rules and key binds.
 * @module dsh-hyprland/tools/config
 */
import { dspCall } from '../hypr/dispatch.js'
import { forget, list, restore } from '../hypr/ledger.js'
import {
  configGet,
  configSet,
  configSetMany,
  removeBind,
  writeBind,
  writeLayerRule,
  writeMonitorRule,
  writeWindowRule,
  writeWorkspaceRule,
} from '../hypr/rules.js'
import { Code, fail } from '../core/errors.js'
import { OUTPUT_SCHEMA, guard, optionalInteger, renderValue, requireString, toolParameters } from './helpers.js'

const ACTIONS = ['get', 'set', 'describe', 'rules', 'rules-list', 'animations', 'bind', 'unbind', 'binds', 'reload', 'errors', 'global', 'submap']

const DESCRIPTION =
  'Read and change Hyprland configuration at runtime. "get"/"set" use the Lua config manager (dotted paths such as ' +
  '"general.gaps_in" or "scrolling.column_width"); "describe" searches all 400+ options with their current values; ' +
  '"rules" registers window/workspace/layer/monitor rules (window rules are applied to existing windows immediately); ' +
  '"bind"/"unbind"/"binds" manage key combinations; "reload" reloads the config; "errors" reports parse errors.'

export function createConfigTool(toolkit) {
  const { service } = toolkit
  return {
    name: 'hypr_config',
    description: DESCRIPTION,
    parameters: toolParameters({
      action: { type: 'string', enum: ACTIONS, required: true },
      path: { type: 'string', description: 'Dotted config path for get/set, e.g. general.gaps_in; global: the shortcut name ("app:name"); submap: the submap name (empty leaves it).' },
      value: { description: 'New value for "set" (number, string, boolean, table or gradient).' },
      values: { description: 'Nested config table for "set" (applied in one call).' },
      query: { type: 'string', description: 'Substring filter for "describe".' },
      limit: { type: 'integer', description: 'Maximum describe results (default 30).' },
      kind: { type: 'string', enum: ['window', 'workspace', 'layer', 'monitor'], description: 'Rule kind for "rules". rules-list lists the workspace rules Hyprland holds now, which is the only kind it can list.' },
      rule: { description: 'Rule table: window {match={...}, ...effects}, workspace {workspace=..., ...}, layer, monitor.' },
      keys: { type: 'string', description: 'Key combination for bind/unbind, e.g. "SUPER+SHIFT+T".' },
      dispatcher: { type: 'string', description: 'Dispatcher path below hl.dsp, e.g. "exec_cmd", "window.close", "focus".' },
      dispatcher_args: { description: 'Dispatcher argument (table or string).' },
      bind_options: { description: 'hl.bind options: {repeating, locked, release, non_consuming, auto_consuming, transparent, ignore_mods, long_press, mouse, description}.' },
      full: { type: 'boolean', description: 'reload: perform a full config reset.' },
    }),
    output: { schema: OUTPUT_SCHEMA, render: renderValue },
    async execute(args, exec) {
      return guard(async () => {
        await service.init()
        const action = requireString(args.action, 'action')
        if (action === 'get') {
          const path = requireString(args.path, 'path')
          const result = await configGet(service.client, path, { signal: exec.signal })
          if (!result.ok) fail(Code.HYPRLAND_ACTION_FAILED, result.error ?? 'Failed to read the config value.')
          return { path, value: result.value ?? null }
        }
        if (action === 'set') {
          if (service.config.dryRun) return { dryRun: true, would: { action, path: args.path, value: args.value, values: args.values } }
          const path = args.path === undefined ? undefined : requireString(args.path, 'path')
          let result
          if (args.values !== undefined) result = await configSetMany(service.client, args.values, { signal: exec.signal })
          else result = await configSet(service.client, path, args.value, { signal: exec.signal })
          if (!result.ok) fail(Code.HYPRLAND_ACTION_FAILED, result.error ?? 'Failed to set the config value.')
          // A path Hyprland does not know is accepted by the Lua config
          // manager and then reads back as null, which used to be reported as
          // "applied: true" for an option that never changed.
          if (path !== undefined && result.value?.readBack === undefined) {
            fail(Code.INVALID_ARGUMENT, 'Hyprland has no config option named "' + path + '". The value was not stored.')
          }
          const errors = await service.configErrors({ signal: exec.signal }).catch(() => [])
          return { applied: true, path, value: result.value?.readBack ?? null, errors }
        }
        if (action === 'describe') {
          const descriptions = await service.descriptions({ signal: exec.signal })
          const query = typeof args.query === 'string' ? args.query.toLowerCase() : ''
          const limit = optionalInteger(args.limit, 30, 'limit', 200)
          const options = descriptions
            .filter((option) => query === '' || String(option.name).toLowerCase().includes(query) || String(option.description ?? '').toLowerCase().includes(query))
            .slice(0, limit)
            .map((option) => ({ name: option.name, description: option.description, default: option.default, current: option.current, min: option.min, max: option.max }))
          return { count: options.length, options }
        }
        if (action === 'rules') {
          const kind = requireString(args.kind, 'kind')
          if (args.rule === undefined || args.rule === null || typeof args.rule !== 'object') fail(Code.INVALID_ARGUMENT, 'rules requires a rule object.')
          if (service.config.dryRun) return { dryRun: true, would: { action, kind, rule: args.rule } }
          let result
          if (kind === 'window') result = await writeWindowRule(service.client, args.rule, { signal: exec.signal })
          else if (kind === 'workspace') result = await writeWorkspaceRule(service.client, args.rule, { signal: exec.signal })
          else if (kind === 'layer') result = await writeLayerRule(service.client, args.rule, { signal: exec.signal })
          else if (kind === 'monitor') result = await writeMonitorRule(service.client, args.rule, { signal: exec.signal })
          else fail(Code.INVALID_ARGUMENT, 'Unknown rule kind "' + kind + '".')
          if (!result.ok) fail(Code.HYPRLAND_ACTION_FAILED, result.error ?? 'The rule was rejected.')
          const errors = await service.configErrors({ signal: exec.signal }).catch(() => [])
          return { applied: kind, value: result.value ?? null, errors }
        }
        if (action === 'rules-list') {
          // Only workspace rules can be listed: hyprctl answers "unknown
          // request" for windowrules and layerrules on 0.57.2.
          return { action, ...(await service.workspaceRules({ signal: exec.signal })) }
        }
        if (action === 'animations') {
          return { action, ...(await service.animations({ signal: exec.signal })) }
        }
        if (action === 'bind') {
          const keys = requireString(args.keys, 'keys')
          const dispatcher = requireString(args.dispatcher, 'dispatcher')
          if (service.config.dryRun) return { dryRun: true, would: { action, keys, dispatcher } }
          const expression = dspCall(dispatcher, args.dispatcher_args)
          // Hyprland only treats a bind as a mouse bind (and only then routes
          // pointer buttons and wheel events to it) when the option is set.
          const mouseKey = /^mouse(:|_[a-z]+$)/.test(keys.trim())
          const options = mouseKey ? { mouse: true, ...(args.bind_options ?? {}) } : args.bind_options
          const result = await writeBind(service.client, keys, expression, options, { signal: exec.signal })
          if (!result.ok) fail(Code.HYPRLAND_ACTION_FAILED, result.error ?? 'Failed to bind the key.')
          return { bound: keys, dispatcher, value: result.value ?? null }
        }
        if (action === 'unbind') {
          const keys = requireString(args.keys, 'keys')
          if (service.config.dryRun) return { dryRun: true, would: { action, keys } }
          const result = await removeBind(service.client, keys, { signal: exec.signal })
          if (!result.ok) fail(Code.HYPRLAND_ACTION_FAILED, result.error ?? 'Failed to unbind the key.')
          return { removed: keys }
        }
        if (action === 'binds') return { binds: await service.binds({ signal: exec.signal }) }
        if (action === 'errors') return { errors: await service.configErrors({ signal: exec.signal }) }
        if (action === 'runtime') {
        const runtime = list()
        return {
          count: runtime.length,
          changes: runtime,
          note: 'Everything listed is runtime state inside the live compositor: a Hyprland restart discards it because no config file is written. restore-runtime reverts it now.',
        }
      }
      if (action === 'restore-runtime') {
        if (service.config.dryRun) return { dryRun: true, would: { action, changes: list() } }
        return { action, ...(await restore()) }
      }
      if (action === 'global') {
        // hl.dsp.global asks Hyprland to route a global shortcut to the
        // application that owns it ("app:name"); it is how a media key reaches
        // the app rather than the compositor.
        //
        // Measured: the shortcut list does not change when this is dispatched,
        // neither immediately nor after two seconds, and a fresh name behaves the
        // same. The call is a request the application answers over the
        // GlobalShortcuts portal, so a reply that reported a "registered"
        // shortcut list looked like the shortcut had appeared when nothing had.
        const app = requireString(args.path, 'path')
        if (service.config.dryRun) return { dryRun: true, would: { action, app } }
        const before = await service.globalShortcuts({ signal: exec.signal }).catch(() => [])
        const result = await service.dispatchExpression('hl.dsp.global(' + JSON.stringify(app) + ')', { signal: exec.signal })
        if (result.ok !== true) fail(Code.HYPRLAND_ACTION_FAILED, result.error ?? 'Hyprland rejected the global shortcut.')
        const after = await service.globalShortcuts({ signal: exec.signal }).catch(() => [])
        return {
          requested: app,
          passEvent: result.result?.pass_event === true,
          // What the portal lists now, and whether the call changed it: the
          // application owns the entry, so this stays false until it answers.
          shortcuts: after,
          appeared: after.length > before.length,
          note:
            'Hyprland forwarded the request; the application owns the shortcut and answers over the GlobalShortcuts portal, ' +
            'so it is listed here only after it does. An entry that never appears means the application does not handle it.',
        }
      }
      if (action === 'submap') {
        // hl.dsp.submap enters (or leaves, with an empty name) a submap: the
        // write half of what hypr_state reports as the active submap.
        const name = args.path === undefined ? '' : String(args.path)
        if (service.config.dryRun) return { dryRun: true, would: { action, name } }
        const result = await service.dispatchExpression('hl.dsp.submap(' + JSON.stringify(name) + ')', { signal: exec.signal })
        if (result.ok !== true) fail(Code.HYPRLAND_ACTION_FAILED, result.error ?? 'Hyprland rejected the submap.')
        // hypr_state reports the submap with the quotes the socket writes, so
        // it is stripped here to name it plainly.
        const current = await service.submap({ signal: exec.signal }).catch(() => null)
        const name2 = current === null ? null : String(current).trim().replace(/^"|"$/g, '')
        return { submap: name2, passEvent: result.result?.pass_event === true }
      }
      if (action === 'reload') {
          if (service.config.dryRun) return { dryRun: true, would: { action, full: args.full } }
          const reply = await service.request(args.full === true ? '/reload full-reset' : '/reload', { signal: exec.signal })
          return { reloaded: true, full: args.full === true, reply: reply.trim() }
        }
        fail(Code.INVALID_ARGUMENT, 'Unsupported action "' + action + '".')
      })
    },
  }
}
