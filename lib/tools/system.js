/**
 * hypr_system: machine readings without a program.
 * @module dsh-hyprland/tools/system
 */
import { Code, fail } from '../core/errors.js'
import { hottestZone, readBatteryHealth, readThermalZones } from '../system/upower.js'
import { guard, optionalInteger, OUTPUT_SCHEMA, renderValue, toolParameters } from './helpers.js'
import { nodeIo, probe, readBattery, readDisk, readLoad, readMemory, readProcesses, readThermal, readUptime } from '../system/procfs.js'

export const ACTIONS = ['capabilities', 'battery', 'load', 'memory', 'thermal', 'disk', 'uptime', 'processes']

export const DESCRIPTION =
  'Read the machine itself: battery percentage and remaining time, load average, memory and swap, thermal zones, ' +
  'disk usage, uptime and the boot time, and the heaviest processes. Every reading is a read of /proc or /sys, so ' +
  'nothing has to be installed and nothing has to be granted; a reading this machine cannot answer (no battery, no ' +
  'thermal zone, a container without /sys) returns available:false with the reason instead of failing. "capabilities" ' +
  'reports which readings this machine has.'

export function createSystemTool() {
  return {
    name: 'hypr_system',
    description: DESCRIPTION,
    parameters: toolParameters({
      action: { type: 'string', enum: ACTIONS, required: true, description: 'The reading to take.' },
      path: { type: 'string', description: 'disk: the mount point to measure (default "/").' },
      limit: { type: 'integer', description: 'processes: how many to return, 1-500 (default 50).' },
      filter: { type: 'string', description: 'processes: keep only processes whose command or name contains this text.' },
    }),
    output: { schema: OUTPUT_SCHEMA, render: renderValue },
    async execute(args, exec) {
      return guard(async () => {
        const action = args.action
        const limit = optionalInteger(args.limit, 50, 'limit', 500)
        if (action === 'capabilities') return { action, ...(await probe()) }
        if (action === 'battery') {
          // The /sys reading is what the machine publishes; the health is UPower's
          // and is added beside it, never in place of it. A machine without UPower
          // keeps its numbers and gets health:{available:false, reason}.
          const reading = await readBattery()
          const health = await readBatteryHealth(process.env, { timeoutMs: 3000 })
          return { action, ...reading, health }
        }
        if (action === 'load') return { action, ...(await readLoad()) }
        if (action === 'memory') return { action, ...(await readMemory()) }
        if (action === 'thermal') {
          // Every zone, not only the first: a machine reports a package sensor, a
          // chipset sensor and a virtual one, and the hottest is what matters.
          const reading = await readThermal()
          const zones = await readThermalZones()
          return { action, ...reading, zones: zones.zones, zoneCount: zones.count, skipped: zones.skipped, hottest: hottestZone(zones.zones) }
        }
        // The adapter is passed explicitly: a reader takes its filesystem as
        // its first argument, so handing it the options object made every
        // reading answer "cannot read /proc" instead of the reading.
        if (action === 'disk') {
          return { action, ...(await readDisk(nodeIo(), { path: typeof args.path === 'string' && args.path !== '' ? args.path : '/' })) }
        }
        if (action === 'uptime') return { action, ...(await readUptime()) }
        if (action === 'processes') {
          return {
            action,
            ...(await readProcesses(nodeIo(), {
              limit,
              filter: typeof args.filter === 'string' && args.filter !== '' ? args.filter : undefined,
            })),
          }
        }
        // A stray action is refused with the list of the ones that exist,
        // instead of returning a reading the caller did not ask for.
        fail(Code.INVALID_ARGUMENT, 'Unknown system action "' + String(action) + '". Use ' + ACTIONS.join(', ') + '.')
      })
    },
  }
}
