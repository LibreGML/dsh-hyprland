/**
 * hypr_state: read the desktop.
 * @module dsh-hyprland/tools/state
 */
import { Code, fail } from '../core/errors.js'
import { OUTPUT_SCHEMA, guard, renderValue, windowFilter, toolParameters } from './helpers.js'

const WHAT = [
  'summary',
  'version',
  'monitors',
  'workspaces',
  'windows',
  'activewindow',
  'activeworkspace',
  'layers',
  'devices',
  'binds',
  'submap',
  'cursor',
  'configerrors',
  'plugins',
  'animations',
  'workspacerules',
  'decorations',
  'globalshortcuts',
  'layouts',
  'input',
  'pointer',
  'instances',
  'raw',
]

const DESCRIPTION =
  'Read Hyprland desktop state: version, monitors (logical boxes), workspaces, windows, active window/workspace, ' +
  'layer surfaces, input devices, key binds, submap, cursor position, config errors, loaded plugins, animation ' +
  'configuration, workspace rules, window decorations, global shortcuts, per-workspace layouts and synthetic-input ' +
  'availability. Every rectangle is a logical-layout rectangle; the same space used by hypr_capture frames and ' +
  'hypr_input coordinates. Use raw.command to reach any other hyprctl read command.'

export function createStateTool(toolkit) {
  const { service } = toolkit
  return {
    name: 'hypr_state',
    description: DESCRIPTION,
    parameters: toolParameters({
      what: {
        type: 'array',
        items: { type: 'string', enum: WHAT },
        description: 'State sections to return. Defaults to ["summary"].',
      },
      window: {
        type: 'object',
        additionalProperties: false,
        description: 'Filter for the windows section.',
        properties: {
          class: { type: 'string' },
          title: { type: 'string' },
          workspace: { type: 'string' },
          monitor: { type: 'string' },
          address: { type: 'string' },
          pid: { type: 'number' },
          floating: { type: 'boolean' },
        },
      },
      limit: {
        type: 'integer',
        description: 'Maximum number of windows to return (default 100, max 500).',
      },
      raw: {
        type: 'object',
        additionalProperties: false,
        description: 'Raw hyprctl read command, used with what:["raw"].',
        properties: {
          command: { type: 'string', required: true },
          json: { type: 'boolean' },
        },
      },
    }),
    output: { schema: OUTPUT_SCHEMA, render: renderValue },
    async execute(args, exec) {
      return guard(async () => {
        await service.init()
        const sections = Array.isArray(args.what) && args.what.length > 0 ? args.what : ['summary']
        // A misspelled section used to be dropped silently and the caller got an
        // empty object back, which reads as "the desktop has nothing".
        // A misspelled section used to be dropped silently and the caller got an
        // empty object back, which reads as "the desktop has nothing".
        for (const section of sections) {
          if (!WHAT.includes(String(section))) {
            fail(Code.INVALID_ARGUMENT, 'Unknown state section "' + String(section) + '". Use: ' + WHAT.join(', ') + '.')
          }
        }
        const result = {}
        const wants = new Set(sections)
        const limit = Math.max(1, Math.min(500, Number(args.limit) || 100))
        if (wants.has('summary') || wants.has('monitors') || wants.has('windows') || wants.has('activewindow') || wants.has('activeworkspace') || wants.has('layouts')) {
          const { monitors, focused } = await service.monitors({ signal: exec.signal })
          if (wants.has('summary') || wants.has('monitors')) result.monitors = monitors
          if (wants.has('summary') || wants.has('layouts')) result.focusedMonitor = focused?.name ?? null
        }
        if (wants.has('summary') || wants.has('version')) result.version = await service.version({ signal: exec.signal })
        if (wants.has('workspaces')) result.workspaces = await service.workspaces({ signal: exec.signal })
        if (wants.has('windows') || wants.has('summary')) {
          const filter = windowFilter(args.window)
          const windows = await service.windows({ signal: exec.signal, filter })
          result.windows = windows.slice(0, limit)
          result.windowCount = windows.length
        }
        if (wants.has('activewindow') || wants.has('summary')) result.activeWindow = await service.activeWindow({ signal: exec.signal })
        if (wants.has('activeworkspace') || wants.has('summary')) result.activeWorkspace = await service.activeWorkspace({ signal: exec.signal })
        if (wants.has('layers')) result.layers = await service.layers({ signal: exec.signal })
        if (wants.has('devices')) result.devices = await service.devices({ signal: exec.signal })
        if (wants.has('binds')) {
          const raw = await service.binds({ signal: exec.signal })
          result.binds = raw.map((bind) => ({
            modmask: bind.modmask,
            key: bind.key,
            keycode: bind.keycode,
            submap: bind.submap,
            mouse: bind.mouse === true,
            release: bind.release === true,
            repeat: bind.repeat === true,
            locked: bind.locked === true,
            dispatcher: bind.dispatcher,
            arg: bind.arg,
            description: bind.description,
          }))
        }
        if (wants.has('submap')) result.submap = await service.submap({ signal: exec.signal })
        if (wants.has('cursor')) result.cursor = await service.cursorPos({ signal: exec.signal })
        if (wants.has('configerrors')) result.configErrors = await service.configErrors({ signal: exec.signal })
        if (wants.has('plugins')) result.plugins = await service.plugins({ signal: exec.signal })
        if (wants.has('animations')) result.animations = await service.animations({ signal: exec.signal })
        if (wants.has('workspacerules')) result.workspaceRules = await service.workspaceRules({ signal: exec.signal })
        if (wants.has('decorations')) {
          // hyprctl matches decorations by window class/title regex, not by
          // address, so an address-only filter falls back to every window.
          const filter = args.window && typeof args.window === 'object' ? args.window : {}
          const target = typeof filter.class === 'string' ? filter.class : typeof filter.title === 'string' ? filter.title : '.*'
          result.decorations = await service.decorations(target, { signal: exec.signal })
        }
        if (wants.has('globalshortcuts')) result.globalShortcuts = await service.globalShortcuts({ signal: exec.signal })
        if (wants.has('pointer') || wants.has('summary')) {
          const configuration = async (path) =>
            service
              .lua('local ok, value = pcall(function() return hl.get_config(' + JSON.stringify(path) + ') end) return { ok = ok, value = ok and value or nil }', { signal: exec.signal })
              .then((reply) => (reply.value?.ok === true ? reply.value.value : null))
              .catch(() => null)
          const devices = await service.devices({ signal: exec.signal }).catch(() => ({}))
          const mice = (devices.mice ?? []).map((mouse) => ({ name: mouse.name, address: mouse.address }))
          result.pointer = {
            cursor: await service.cursorPos({ signal: exec.signal }),
            devices: mice,
            protocol: { manager: 'zwlr_virtual_pointer_manager_v1', version: 2 },
            buttons: { left: 0x110, right: 0x111, middle: 0x112, side: 0x113, extra: 0x114, forward: 0x115, back: 0x116, task: 0x117 },
            axis: { vertical: 0, horizontal: 1 },
            axisSources: { wheel: 0, finger: 1, continuous: 2, wheel_tilt: 3 },
            canInject: ['motion', 'motion_absolute', 'button', 'axis', 'axis_source', 'axis_stop', 'axis_discrete', 'frame'],
            cannotInject: ['swipe', 'pinch', 'hold'],
            followMouse: await configuration('input.follow_mouse'),
            alwaysFollowOnDnd: await configuration('misc.always_follow_on_dnd'),
            scrollEventDelay: await configuration('binds.scroll_event_delay'),
            dragThreshold: await configuration('binds.drag_threshold'),
            emulateDiscreteScroll: await configuration('input.emulate_discrete_scroll'),
          }
        }
        if (wants.has('input') || wants.has('summary')) result.input = await service.inputStatus({ signal: exec.signal })
        if (wants.has('input') || wants.has('summary')) result.locked = await service.locked({ signal: exec.signal })
        if (wants.has('instances')) result.instances = await service.instances()
        if (wants.has('layouts')) {
          const workspaces = await service.workspaces({ signal: exec.signal })
          const general = await service.lua('return hl.get_config("general.layout")', { signal: exec.signal })
          result.layouts = {
            default: general.ok ? general.value : null,
            workspaces: workspaces.map((workspace) => ({ id: workspace.id, name: workspace.name, layout: workspace.tiledLayout })),
            available: ['dwindle', 'master', 'scrolling', 'monocle'],
          }
        }
        if (wants.has('raw')) {
          if (!args.raw || typeof args.raw.command !== 'string' || args.raw.command.trim() === '') {
            fail(Code.INVALID_ARGUMENT, 'what:["raw"] requires raw.command.')
          }
          const command = (args.raw.json === true ? 'j/' : '') + args.raw.command
          const reply = await service.request(command, { signal: exec.signal, allowUnknown: true })
          if (args.raw.json === true) {
            try {
              result.raw = JSON.parse(reply)
            } catch {
              result.raw = reply
            }
          } else {
            result.raw = reply
          }
        }
        return result
      })
    },
  }
}
