/**
 * hypr_keys: understand a user configuration, then use it.
 * @module dsh-hyprland/tools/keys
 */
import { comboKey, discoverConfigs, isDestructiveScript, listScripts, readKeybinds, runBind, runScript } from '../desktop/keys.js'
import { Code, fail } from '../core/errors.js'
import { OUTPUT_SCHEMA, guard, renderValue, requireString, toolParameters } from './helpers.js'

/**
 * Bindings that destroy state: closing a window, killing a process, locking,
 * suspending, powering off or quitting. Reading a config is safe; *pressing* such
 * a binding is not, so it needs an explicit confirmation.
 */
const DESTRUCTIVE =
  /\b(close|closewindow|kill|exit|quit|reload_config|reboot|poweroff|shutdown|suspend|logout|wlogout|lock|hyprlock|swaylock|systemctl|pkill|killall)\b/i

/** Whether one bind would destroy state if it ran. */
export function isDestructive(row) {
  const text = typeof row === 'string' ? row : [row?.expression, row?.description].filter(Boolean).join(' ')
  return DESTRUCTIVE.test(String(text ?? ''))
}

const DESCRIPTION =
  'Understand the Hyprland configuration of whoever owns this session, then use it. "configs" discovers every ' +
  'readable config (lua and hyprlang, for this and other users) with its purpose and bind count; "scripts" lists the ' +
  'user scripts with what they do and which tools they drive; "list" returns the binds with a human description; ' +
  '"press" runs what a bind does (a destructive one, which closes or kills, needs confirm:true); "script" runs one of ' +
  'the user scripts. Use it to learn a machine-specific workflow; standard actions live in hypr_act.'

export function createKeysTool(toolkit) {
  const { service } = toolkit
  return {
    name: 'hypr_keys',
    description: DESCRIPTION,
    parameters: toolParameters({
      action: { type: 'string', enum: ['configs', 'list', 'press', 'scripts', 'script'], required: true },
      config: { type: 'string', description: 'Restrict to one config path or file name, e.g. hyprland.lua.' },
      combo: { type: 'string', description: 'press: the combo to run, e.g. "SUPER + SHIFT + N".' },
      query: { type: 'string', description: 'list: filter by combo or description substring.' },
      script: { type: 'string', description: 'script: the script file name, e.g. WallpaperSelect.sh.' },
      args: { type: 'string', description: 'script: space-separated arguments, e.g. "--inc".' },
      limit: { type: 'integer', description: 'list/scripts: maximum rows (default 200).' },
      confirm: { type: 'boolean', description: 'press/script: allow a destructive binding or script (one that closes, kills, locks, powers off or cuts connectivity).' },
    }),
    output: { schema: OUTPUT_SCHEMA, render: renderValue },
    async execute(args, exec) {
      return guard(async () => {
        await service.init()
        const action = requireString(args.action, 'action')
        if (action === 'configs') {
          const configs = await discoverConfigs(service.env)
          return { count: configs.length, configs }
        }
        if (action === 'scripts') {
          const scripts = await listScripts()
          const limit = Math.max(1, Math.min(400, Number(args.limit) || 200))
          return { count: scripts.length, scripts: scripts.slice(0, limit) }
        }
        if (action === 'script') {
          const name = requireString(args.script, 'script')
          const scripts = await listScripts()
          const chosen =
            scripts.find((entry) => entry.name === name) ??
            scripts.find((entry) => entry.name.toLowerCase() === name.toLowerCase()) ??
            scripts.find((entry) => entry.name.toLowerCase().includes(name.toLowerCase()))
          if (!chosen) {
            fail(Code.INVALID_ARGUMENT, 'No user script matches "' + name + '". Available: ' + scripts.map((entry) => entry.name).join(', '))
          }
          // A user script is arbitrary code: read it before running it, and
          // refuse one that cuts the network, locks or powers the machine
          // unless the caller confirmed. Probing a script "to see whether it
          // works" once took this machine offline (AirplaneMode.sh).
          const { readFile } = await import('node:fs/promises')
          const body = await readFile(chosen.path, 'utf8').catch(() => '')
          if (isDestructiveScript(body) && args.confirm !== true) {
            fail(
              Code.BLOCKED,
              'Refusing to run "' + chosen.name + '": it changes connectivity, power or the session. ' +
                'Pass confirm: true only when the user asked for exactly that.',
            )
          }
          if (service.config.dryRun) return { dryRun: true, would: { script: chosen.path, args: args.args } }
          const result = await runScript(chosen.path, args.args ?? [], { env: service.env })
          return { ...result, name: chosen.name, description: chosen.description }
        }
        const read = await readKeybinds(service, { query: args.query, signal: exec.signal })
        let binds = read.binds
        if (typeof args.config === 'string' && args.config.trim() !== '') {
          const wanted = args.config.trim().toLowerCase()
          binds = binds.filter((row) => String(row.config ?? read.path).toLowerCase().includes(wanted))
        }
        if (action === 'list') {
          const limit = Math.max(1, Math.min(800, Number(args.limit) || 400))
          return {
            path: read.path,
            configs: read.configs,
            runtime: read.runtime ?? 0,
            total: read.total,
            count: Math.min(limit, binds.length),
            binds: binds.slice(0, limit).map((row) => ({ ...row, destructive: isDestructive(row) })),
          }
        }
        if (action !== 'press') fail(Code.INVALID_ARGUMENT, 'Unknown keys action "' + action + '".')
        const combo = requireString(args.combo, 'combo')
        // Modifier order does not change which binding a combination names:
        // the runtime list writes "SUPER + ALT + F17" where a caller may write
        // "ALT + SUPER + F17", and the exact string comparison missed it.
        const wanted = comboKey(combo)
        const row = binds.find((bind) => comboKey(bind.combo) === wanted)
        if (!row) {
          const similar = binds.filter((bind) => String(bind.combo).toLowerCase().includes(wanted.split(' + ').pop())).slice(0, 8)
          fail(
            Code.INVALID_ARGUMENT,
            'No bind matches "' + combo + '".' +
              (similar.length > 0 ? ' Closest: ' + similar.map((bind) => bind.combo).join(', ') : ' Use action "list" to see them.'),
          )
        }
        // Replaying a bind the user never asked for can be irreversible: a close,
        // a kill, an exit or a lock cannot be undone by this plugin.
        if (isDestructive(row) && args.confirm !== true) {
          fail(
            Code.BLOCKED,
            'Refusing to replay "' + row.combo + '" (' + row.description + '): it closes, kills, locks or powers off. ' +
              'Pass confirm: true only when the user asked for exactly that.',
          )
        }
        if (service.config.dryRun) return { dryRun: true, would: { combo: row.combo, expression: row.expression } }
        if (String(row.expression).startsWith('hyprlang:')) {
          const mapped = mapHyprlang(row)
          if (!mapped) {
            fail(
              Code.NOT_SUPPORTED,
              'This bind uses the hyprlang dispatcher "' + row.dispatcher + '", which has no equivalent call here yet.',
            )
          }
          const result = await runBind(service, { ...row, expression: mapped }, { variables: read.variables, signal: exec.signal })
          return { ...result, ran: true, line: row.line, config: row.config }
        }
        const result = await runBind(service, row, { variables: read.variables, signal: exec.signal })
        return { ...result, ran: true, line: row.line, config: row.config }
      })
    },
  }
}

/** Map a hyprlang dispatcher onto the Lua dispatcher that means the same thing. */
export function mapHyprlang(row) {
  const dispatcher = String(row.dispatcher ?? '')
  const argument = String(row.argument ?? '').trim()
  const quote = (value) => JSON.stringify(String(value))
  if (dispatcher === 'killactive' || dispatcher === 'closewindow') return 'hl.dsp.window.close()'
  if (dispatcher === 'fullscreen') {
    return 'hl.dsp.window.fullscreen({ action = ' + quote(argument === '1' ? 'enable' : 'toggle') + ', mode = ' + quote(argument === '1' ? 'maximized' : 'fullscreen') + ' })'
  }
  if (dispatcher === 'togglefloating') return 'hl.dsp.window.float()'
  if (dispatcher === 'pseudo') return 'hl.dsp.window.pseudo()'
  if (dispatcher === 'pin') return 'hl.dsp.window.pin()'
  if (dispatcher === 'workspace') return 'hl.dsp.focus({ workspace = ' + quote(argument) + ' })'
  if (dispatcher === 'movetoworkspace') return 'hl.dsp.window.move({ workspace = ' + quote(argument) + ' })'
  if (dispatcher === 'movetoworkspacesilent') return 'hl.dsp.window.move({ workspace = ' + quote(argument) + ', follow = false })'
  if (dispatcher === 'movefocus') return 'hl.dsp.focus({ direction = ' + quote(argument) + ' })'
  if (dispatcher === 'movewindow') return 'hl.dsp.window.move({ direction = ' + quote(argument) + ' })'
  if (dispatcher === 'togglespecialworkspace') return 'hl.dsp.workspace.toggle_special(' + quote(argument.replace(/^special:/, '')) + ')'
  if (dispatcher === 'exec' || dispatcher === 'execr') return 'hl.dsp.exec_cmd(' + quote(argument) + ')'
  if (dispatcher === 'exit') return 'hl.dsp.exit()'
  return null
}
