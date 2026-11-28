/**
 * hypr_lua: run Lua in Hyprland's own state (full power, advanced).
 * @module dsh-hyprland/tools/lua
 */
import { Code, fail } from '../core/errors.js'
import { OUTPUT_SCHEMA, guard, renderValue, requireString, toolParameters } from './helpers.js'

const DESCRIPTION =
  'Run a Lua function body inside Hyprland persistent Lua state (the same state as the user config). Use "return" to ' +
  'produce a value; every hl.* API is available (hl.dsp, hl.get_*, hl.config, hl.monitor, hl.window_rule, hl.bind, ' +
  'hl.on, hl.timer, hl.layout.register, ...). Two helpers are injected: _dsh.win/ws/mon/dev/layer(object) expand a ' +
  'Hyprland object into a plain table, and _dsh.encode(value) serializes one. This is the escape hatch for anything the ' +
  'typed tools do not cover; it is refused in dry-run mode.'

export function createLuaTool(toolkit) {
  const { service } = toolkit
  return {
    name: 'hypr_lua',
    description: DESCRIPTION,
    parameters: toolParameters({
      code: { type: 'string', required: true, description: 'Lua function body. Use "return <value>" to yield a result.' },
    }),
    output: { schema: OUTPUT_SCHEMA, render: renderValue },
    async execute(args, exec) {
      return guard(async () => {
        await service.init()
        if (service.config.dryRun) fail(Code.DRY_RUN, 'hypr_lua is refused while dryRun: true is active.')
        const code = requireString(args.code, 'code')
        const result = await service.lua(code, { signal: exec.signal })
        return {
          ok: result.ok,
          value: result.value ?? null,
          prints: result.prints ?? '',
          error: result.error ?? null,
        }
      })
    },
  }
}
