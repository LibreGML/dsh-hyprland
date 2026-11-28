/**
 * hypr_lock: inspect and control the session lock.
 * @module dsh-hyprland/tools/lock
 */
import { clearCrashedLock, lockSession, lockStatus } from '../desktop/shell.js'
import { Code, fail } from '../core/errors.js'
import { OUTPUT_SCHEMA, guard, renderValue, requireString, toolParameters } from './helpers.js'

const DESCRIPTION =
  'Inspect and control the session lock. "status" reports whether the session is locked, which lock clients run and ' +
  'which layers are mapped; "lock" launches the lock client (optionally with --grace seconds); "clear" clears a CRASHED ' +
  'lockscreen only, which Hyprland refuses while a live lock client holds the seat. Clearing a live lock requires the ' +
  'safety.allowUnlock option and is never an authentication bypass.'

export function createLockTool(toolkit) {
  const { service } = toolkit
  return {
    name: 'hypr_lock',
    description: DESCRIPTION,
    parameters: toolParameters({
      action: { type: 'string', enum: ['status', 'lock', 'clear'], required: true },
      grace: { type: 'integer', description: 'lock: seconds before authentication is required (hyprlock --grace).' },
      command: { type: 'string', description: 'lock: explicit lock command (default "hyprlock").' },
    }),
    output: { schema: OUTPUT_SCHEMA, render: renderValue },
    async execute(args, exec) {
      return guard(async () => {
        await service.init()
        const action = requireString(args.action, 'action')
        if (action === 'status') return { action, ...(await lockStatus(service, { signal: exec.signal })) }
        if (service.config.dryRun) return { dryRun: true, would: { action, grace: args.grace, command: args.command } }
        if (action === 'lock') {
          const result = await lockSession(service, { grace: args.grace, command: args.command }, { signal: exec.signal })
          await new Promise((resolve) => setTimeout(resolve, 400))
          return { action, ...result, ...(await lockStatus(service, { signal: exec.signal })) }
        }
        if (action === 'clear') {
          if (service.config.safety.allowUnlock !== true) {
            fail(
              Code.BLOCKED,
              'Refusing to clear the lockscreen: set safety.allowUnlock to permit it. Hyprland itself still refuses while a live lock client holds the seat.',
            )
          }
          return { action, ...(await clearCrashedLock(service, { signal: exec.signal })) }
        }
        fail(Code.INVALID_ARGUMENT, 'Unknown lock action "' + action + '".')
      })
    },
  }
}
