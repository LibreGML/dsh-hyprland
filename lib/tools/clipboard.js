/**
 * hypr_clipboard: read and write the Wayland clipboard.
 * @module dsh-hyprland/tools/clipboard
 */
import { readClipboard, writeClipboard, waylandEnv, typeText } from '../hypr/text.js'
import { Code, fail } from '../errors.js'
import { OUTPUT_SCHEMA, guard, renderValue, requireString, toolParameters } from './helpers.js'

const DESCRIPTION =
  'Read or write the Wayland text clipboard. "get" returns the current text (capped), "set" replaces it, and "paste" ' +
  'writes text and pastes it into the focused window (or an explicit one) with Ctrl+V, restoring the previous ' +
  'clipboard. Terminals are detected and use Ctrl+Shift+V.'

export function createClipboardTool(toolkit) {
  const { service } = toolkit
  return {
    name: 'hypr_clipboard',
    description: DESCRIPTION,
    parameters: toolParameters({
      action: { type: 'string', enum: ['get', 'set', 'paste'], required: true },
      text: { type: 'string', description: 'Text for set/paste.' },
      window: { type: 'string', description: 'Window selector for paste (default focused window).' },
      limit: { type: 'integer', description: 'Maximum characters returned by get (default 4000).' },
      method: { type: 'string', enum: ['auto', 'keys', 'clipboard'], description: 'Typing method for paste (default auto).' },
    }),
    output: { schema: OUTPUT_SCHEMA, render: renderValue },
    async execute(args, exec) {
      return guard(async () => {
        await service.init()
        const action = requireString(args.action, 'action')
        const env = waylandEnv(service.env)
        if (action === 'get') {
          const text = await readClipboard(env)
          if (text === null) return { action: 'get', empty: true, text: '' }
          const limit = Math.max(1, Math.min(100000, Number(args.limit) || 4000))
          return {
            action: 'get',
            empty: text.length === 0,
            length: text.length,
            truncated: text.length > limit,
            text: text.slice(0, limit),
          }
        }
        if (action === 'set') {
          const text = requireString(args.text, 'text')
          if (service.config.dryRun) return { dryRun: true, would: { action, length: text.length } }
          const result = await writeClipboard(text, env)
          if (!result.ok) fail(Code.HYPRLAND_ACTION_FAILED, 'wl-copy failed: ' + (result.stderr.trim() || String(result.code)))
          return { action: 'set', length: text.length }
        }
        if (action === 'paste') {
          const text = requireString(args.text, 'text')
          if (service.config.dryRun) return { dryRun: true, would: { action, length: text.length } }
          const result = await typeText(service, text, { window: args.window, method: args.method ?? 'auto' }, { signal: exec.signal })
          if (result.ok !== true) fail(Code.INPUT_FAILED, result.error ?? 'Paste failed.')
          return { action: 'paste', typed: result.typed ?? text.length, method: result.method ?? 'clipboard' }
        }
        fail(Code.INVALID_ARGUMENT, 'Unsupported action "' + action + '".')
      })
    },
  }
}
