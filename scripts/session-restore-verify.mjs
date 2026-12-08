#!/usr/bin/env node
/**
 * Capturing the applications behind the windows, and the restore decision.
 *
 * The restore is checked WITHOUT launching anything: a script that started a
 * second Firefox on someone's desktop to prove the code works would be the wrong
 * kind of proof. What is proven here is what matters — the command line is read
 * from /proc, an application that is already running is SKIPPED, and a dry run
 * launches nothing.
 *
 * Usage: node scripts/session-restore-verify.mjs
 */
import { parseCmdline, captureApps, isRunning, requireApps, restoreApps, shouldRelaunch } from '../lib/desktop/session-restore.js'
import { createSnapshotTool } from '../lib/tools/snapshot.js'
import { HyprlandService } from '../lib/service.js'
import { normalizeConfig } from '../lib/core/config.js'

const results = []
const check = (name, ok, detail) => {
  results.push({ name, ok: ok === true, detail: String(detail ?? '').slice(0, 200) })
  console.log((ok === true ? 'ok   ' : 'FAIL ') + name + (detail === undefined ? '' : '  ' + String(detail).slice(0, 180)))
}

async function main() {
  // The pure half first, which needs no compositor.
  check('a cmdline splits on NUL', JSON.stringify(parseCmdline(Buffer.from('a\u0000b\u0000'))) === '["a","b"]', JSON.stringify(parseCmdline(Buffer.from('a\u0000b\u0000'))))
  check('a running app is skipped', shouldRelaunch({ cmdline: ['x'], available: true }, { running: true }).launch === false, '')
  check('a missing app is launched', shouldRelaunch({ cmdline: ['x'], available: true }, { running: false }).launch === true, '')
  check('an unreadable cmdline is not guessed', shouldRelaunch({ cmdline: [], available: false }, { running: false }).launch === false, '')
  check('a snapshot without apps is refused', (() => {
    try {
      requireApps({})
      return false
    } catch (error) {
      return error.code === 'INVALID_ARGUMENT'
    }
  })(), 'INVALID_ARGUMENT')

  let service
  try {
    service = new HyprlandService({ config: normalizeConfig({}), env: process.env, log: () => {} })
    await service.init()
  } catch (error) {
    console.log('skip: the compositor did not answer (' + String(error?.code ?? error) + ')')
    process.exit(0)
  }
  try {
    const windows = await service.windows({ fresh: true })
    if (windows.length === 0) {
      console.log('skip: no window is open to capture')
      process.exit(0)
    }
    const captured = captureApps(windows)
    check('an application is captured per process', captured.count >= 1, 'count=' + captured.count)
    const first = captured.apps[0]
    check('the captured app carries a cmdline', Array.isArray(first.cmdline) && first.cmdline.length > 0, first.cmdline.join(' ').slice(0, 80))
    check('the captured app carries an executable', typeof first.executable === 'string' && first.executable.length > 0, String(first.executable))
    check('the captured app says whether it is launchable', typeof first.available === 'boolean', 'available=' + first.available)
    // Every window of one process is one record: four browser windows are one
    // launch, and four records would start it four times.
    const pids = captured.apps.map((app) => app.pid)
    check('one record per process', new Set(pids).size === pids.length, pids.join(','))

    // The running application must be recognised as running, so a restore skips it.
    const running = isRunning(first, windows)
    check('the captured app is seen as running', running.running === true, running.reason)

    const dry = await restoreApps(captured.apps, { windows, dryRun: true })
    check('a dry run launches nothing', dry.launched.every((entry) => entry.dryRun === true), 'launched=' + dry.launched.length)
    check('a dry run skips the running ones', dry.skipped.length >= 1, 'skipped=' + dry.skipped.length)
    check('a skip names its reason', dry.skipped.every((entry) => typeof entry.reason === 'string' && entry.reason.length > 0), dry.skipped[0]?.reason ?? '')

    // The tool layer: capture with apps:true writes the records into the snapshot.
    const tool = createSnapshotTool({ service })
    const exec = { signal: AbortSignal.timeout(30000) }
    const snapshot = await tool.execute({ action: 'capture', apps: true, label: 'restore-verify' }, exec)
    check('a capture with apps:true records apps', snapshot.apps !== null && snapshot.apps >= 1, 'apps=' + snapshot.apps)
    const plan = await tool.execute({ action: 'restore', id: snapshot.id, apps: true, dry: true }, exec)
    check('a restore dry run answers the app plan', plan.apps !== undefined && Array.isArray(plan.apps.skipped), JSON.stringify({ launched: plan.apps?.launched?.length, skipped: plan.apps?.skipped?.length }))
    check('a restore dry run still reports the window plan', typeof plan.plan !== 'undefined' || Array.isArray(plan.matched) || Array.isArray(plan.missing) || plan.dry === true, 'dry=' + plan.dry)
  } finally {
    await service.dispose().catch(() => null)
  }

  const failed = results.filter((entry) => entry.ok !== true)
  console.log('')
  console.log(results.length + ' checks, ' + (results.length - failed.length) + ' passed, ' + failed.length + ' failed')
  if (failed.length > 0) for (const entry of failed) console.log('  failed: ' + entry.name + '  ' + entry.detail)
  process.exit(failed.length === 0 ? 0 : 1)
}

await main()
