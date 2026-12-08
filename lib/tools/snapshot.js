/**
 * hypr_snapshot: save where the desktop's windows are, and put them back.
 * @module dsh-hyprland/tools/snapshot
 */
import { join } from 'node:path'
import { cacheDir } from '../core/config.js'
import { Code, fail } from '../core/errors.js'
import { listSnapshots, loadSnapshot, latestSnapshot, pruneSnapshots, removeSnapshot, saveSnapshot } from '../core/snapshot-store.js'
import { captureState, diff } from '../desktop/snapshot.js'
import { captureApps, requireApps, restoreApps, waitForWindows } from '../desktop/session-restore.js'
import { luaValue } from '../hypr/lua.js'
import { guard, optionalInteger, OUTPUT_SCHEMA, renderValue, toolParameters } from './helpers.js'

export const ACTIONS = ['capture', 'list', 'diff', 'restore', 'delete']

export const DESCRIPTION =
  'Save where the windows are and put them back later: "capture" writes the workspace, monitor, floating state, ' +
  'pin, fullscreen and position of every window that exists; "diff" reports what differs from a snapshot; "restore" ' +
  'applies that difference one window at a time and reports each result; "list" and "delete" manage the files. A ' +
  'snapshot only rearranges windows that still exist: it never reopens a closed window and never restores what an ' +
  'application holds inside itself, because the compositor cannot reach either. A window that is gone is reported as ' +
  'missing and the rest are still placed.'

/** The snapshot directory: the plugin cache, like the ledger and the captures. */
export function snapshotDirectory(config, env = process.env) {
  return config?.snapshot?.dir || join(cacheDir(env), 'snapshots')
}

/** One dispatcher call per change, through the persistent Lua state. */
function dispatchFor(service, window, change, exec) {
  if (change.action === 'workspace') {
    return service.dispatchExpression('hl.dsp.window.move(' + luaValue({ window, workspace: String(change.to), follow: false }) + ')', { signal: exec.signal })
  }
  if (change.action === 'monitor') {
    return service.dispatchExpression('hl.dsp.window.move(' + luaValue({ window, monitor: String(change.to), follow: false }) + ')', { signal: exec.signal })
  }
  if (change.action === 'float') {
    return service.dispatchExpression('hl.dsp.window.float(' + luaValue({ window, action: change.to === true ? 'enable' : 'disable' }) + ')', { signal: exec.signal })
  }
  if (change.action === 'pin') {
    return service.dispatchExpression('hl.dsp.window.pin(' + luaValue({ window, action: change.to === true ? 'enable' : 'disable' }) + ')', { signal: exec.signal })
  }
  if (change.action === 'fullscreen') {
    return service.dispatchExpression(
      'hl.dsp.window.fullscreen(' + luaValue({ window, action: Number(change.to) === 0 ? 'unset' : 'set', mode: Number(change.to) === 2 ? 'maximized' : 'fullscreen' }) + ')',
      { signal: exec.signal },
    )
  }
  if (change.action === 'position') {
    return service.dispatchExpression('hl.dsp.window.move(' + luaValue({ window, x: Number(change.to.x), y: Number(change.to.y) }) + ')', { signal: exec.signal })
  }
  if (change.action === 'focus') {
    return service.dispatchExpression('hl.dsp.focus(' + luaValue({ window }) + ')', { signal: exec.signal })
  }
  fail(Code.INTERNAL, 'Unknown snapshot change "' + String(change.action) + '".')
}

/**
 * Apply one snapshot's difference to the live desktop.
 *
 * Every change is dispatched on its own and its result is reported: a window
 * that refused one change does not stop the next window, because a snapshot
 * that stopped half way would leave the desktop in neither state.
 */
/**
 * Start the applications a snapshot recorded that this session does not have.
 *
 * The launch is verified by waiting for a window: a spawn returns a pid before the
 * application has drawn anything, and a restore that reported the spawn alone
 * would report windows that are not mapped.
 * @param {any} service
 * @param {any} snapshot
 * @param {boolean} dryRun
 * @param {{ signal?: AbortSignal }} exec
 */
async function startMissingApps(service, snapshot, dryRun, exec) {
  const records = requireApps(snapshot)
  const windows = await service.windows({ fresh: true, signal: exec.signal })
  const plan = await restoreApps(records, { windows, env: service.env ?? process.env, dryRun })
  if (dryRun === true || plan.launched.length === 0) return plan
  const waited = await waitForWindows(() => service.windows({ fresh: true, signal: exec.signal }), {
    expected: windows.length + plan.launched.length,
    timeoutMs: 5000,
  })
  return { ...plan, wait: waited }
}

async function restoreSnapshot(service, snapshot, exec) {
  const plan = diff(snapshot, await service.windows({ fresh: true, signal: exec.signal }))
  const applied = []
  for (const entry of plan.changes) {
    for (const change of entry.changes) {
      try {
        // The selector is resolved first and strictly: a dispatcher whose
        // selector matches nothing acts on the ACTIVE window, so a window that
        // closed between the diff and the dispatch would have moved whichever
        // window had focus instead of reporting it gone.
        const selector = await service.windowSelector(entry.address, { signal: exec.signal })
        await dispatchFor(service, selector, change, exec)
        applied.push({ address: entry.address, class: entry.class, action: change.action, applied: true })
      } catch (error) {
        applied.push({
          address: entry.address,
          class: entry.class,
          action: change.action,
          applied: false,
          reason: String(error?.message ?? error),
        })
      }
    }
  }
  const failed = applied.filter((entry) => entry.applied !== true)
  return {
    applied,
    restored: applied.length - failed.length,
    failed: failed.length,
    unchanged: plan.unchanged.length,
    missing: plan.missing,
    ambiguous: plan.ambiguous,
  }
}

export function createSnapshotTool(toolkit) {
  const { service } = toolkit
  return {
    name: 'hypr_snapshot',
    description: DESCRIPTION,
    parameters: toolParameters({
      action: { type: 'string', enum: ACTIONS, required: true, description: 'The snapshot operation.' },
      id: { type: 'string', description: 'The snapshot id from action "list"; omitted uses the newest one.' },
      max: { type: 'integer', description: 'list: keep at most this many files, deleting the oldest (default 20).' },
      dry: { type: 'boolean', description: 'restore: report the plan without moving any window.' },
      label: { type: 'string', description: 'capture: a note stored with the snapshot.' },
      apps: { type: 'boolean', description: 'capture: also record the command line and working directory of each window process, so restore can relaunch them. restore: start the applications that are gone before placing the windows.' },
    }),
    output: { schema: OUTPUT_SCHEMA, render: renderValue },
    async execute(args, exec) {
      return guard(async () => {
        await service.init()
        const action = args.action
        // The action is checked before anything else: an unknown one used to
        // be answered with "there is no snapshot to use", which names a
        // missing file instead of the action that does not exist.
        if (!ACTIONS.includes(action)) {
          fail(Code.INVALID_ARGUMENT, 'Unknown snapshot action "' + String(action) + '". Use ' + ACTIONS.join(', ') + '.')
        }
        const dir = snapshotDirectory(service.config, service.env)
        if (action === 'capture') {
          service.assertMutable()
          const windows = await service.windows({ fresh: true, signal: exec.signal })
          const { monitors } = await service.monitors({ signal: exec.signal })
          const snapshot = captureState(windows, { monitors })
          // The applications are what a restore needs to bring back: a window's
          // geometry is worth nothing when the process behind it is gone.
          if (args.apps === true) snapshot.apps = captureApps(windows, service.env ?? process.env).apps
          if (typeof args.label === 'string' && args.label !== '') snapshot.label = args.label
          const saved = await saveSnapshot(dir, snapshot)
          await pruneSnapshots(dir, service.config.snapshot?.max ?? 20)
          return { action, id: saved.id, path: saved.path, bytes: saved.bytes, at: snapshot.at, windows: snapshot.windows.length, monitors: snapshot.monitors.length, apps: Array.isArray(snapshot.apps) ? snapshot.apps.length : null }
        }
        if (action === 'list') {
          // A ceiling the caller gave is validated rather than clamped into the
          // default: "max": -1 used to delete down to the configured ceiling
          // as if the request had said nothing, which is the same silent clamp
          // this plugin already refuses for maxResults and timeoutMs. Zero keeps
          // the documented meaning ("the default"), so only a negative value or
          // a non-number is refused.
          const asked = optionalInteger(args.max, 0, 'max', 200)
          const ceiling = asked === 0 ? service.config.snapshot?.max ?? 20 : asked
          // Pruning before the listing is what makes the reported count the
          // count that is kept, instead of a list longer than the ceiling.
          const pruned = await pruneSnapshots(dir, ceiling)
          const found = await listSnapshots(dir)
          return { action, dir, count: found.length, pruned: pruned.removed, snapshots: found }
        }
        if (action === 'delete') {
          service.assertMutable()
          const wanted = typeof args.id === 'string' && args.id !== '' ? args.id : null
          if (wanted === null) fail(Code.INVALID_ARGUMENT, 'delete requires the id of the snapshot to remove.')
          return { action, ...(await removeSnapshot(dir, wanted)) }
        }
        const wanted = typeof args.id === 'string' && args.id !== '' ? args.id : await latestSnapshot(dir)
        if (wanted === null) fail(Code.INVALID_ARGUMENT, 'there is no snapshot to use in ' + dir + '. Run action:"capture" first.')
        const loaded = await loadSnapshot(dir, wanted)
        if (action === 'diff') {
          const plan = diff(loaded.snapshot, await service.windows({ fresh: true, signal: exec.signal }))
          return { action, id: wanted, path: loaded.path, ...plan }
        }
        if (action === 'restore') {
          // A restore that only moved windows answered "restored" for a desktop
          // whose applications were closed, which is the half a session needs
          // most. With apps:true the missing applications are started FIRST,
          // because a window cannot be placed before its process exists.
          const apps = args.apps === true ? await startMissingApps(service, loaded.snapshot, args.dry === true, exec) : null
          if (args.dry === true) {
            const plan = diff(loaded.snapshot, await service.windows({ fresh: true, signal: exec.signal }))
            return { action, id: wanted, dry: true, path: loaded.path, ...plan, ...(apps === null ? {} : { apps }) }
          }
          service.assertMutable()
          const result = await restoreSnapshot(service, loaded.snapshot, exec)
          return { action, id: wanted, path: loaded.path, ...result, ...(apps === null ? {} : { apps }) }
        }
        fail(Code.INVALID_ARGUMENT, 'Unknown snapshot action "' + String(action) + '". Use ' + ACTIONS.join(', ') + '.')
      })
    },
  }
}
