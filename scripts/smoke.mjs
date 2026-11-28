#!/usr/bin/env node
/**
 * Read-only live smoke test: no desktop state is changed.
 *
 *   node scripts/smoke.mjs
 */
import { normalizeConfig } from '../lib/core/config.js'
import { HyprlandService } from '../lib/service.js'

const config = normalizeConfig({})
const service = new HyprlandService({ config })
let failures = 0

async function check(name, body) {
  const started = performance.now()
  try {
    const value = await body()
    const text = typeof value === 'string' ? value : JSON.stringify(value)
    const summary = text.length > 90 ? text.slice(0, 90) + '...' : text
    console.log('ok   ' + name.padEnd(26) + String(Math.round(performance.now() - started)).padStart(5) + 'ms  ' + summary)
  } catch (error) {
    failures += 1
    console.log('FAIL ' + name.padEnd(26) + '        ' + String(error?.message ?? error))
  }
}

await service.init()
await check('version', async () => (await service.version()).tag)
await check('monitors', async () => (await service.monitors()).monitors.map((m) => m.name + ' ' + m.box.w + 'x' + m.box.h))
await check('layout box', () => service.layoutBox())
await check('workspaces', async () => (await service.workspaces()).map((w) => w.id + ':' + w.tiledLayout))
await check('windows', async () => (await service.windows()).map((w) => w.class))
await check('active window', async () => (await service.activeWindow())?.class ?? 'none')
await check('cursor', () => service.cursorPos())
await check('input', () => service.inputStatus())
await check('events buffered', async () => service.events.recent({ limit: 5 }).length)
await check('lua read', async () => (await service.lua('return #hl.get_windows()')).value)
await check('capture monitor', async () => {
  const shot = await service.capture({ target: 'monitor', save: false })
  return shot.format + ' ' + shot.width + 'x' + shot.height + ' ' + shot.bytes + 'B'
})
await check('act history (read-only)', async () => {
  const { act } = await import('../lib/desktop/act.js')
  const history = await act(service, 'history', {})
  if (!Array.isArray(history.entries)) throw new Error('history returned no entries array')
  return history.total + ' record(s), undoable ' + history.undoable
})

await check('config options', async () => (await service.descriptions()).length + ' options')
await check('config errors', async () => (await service.configErrors()).length)

service.dispose()
console.log(failures === 0 ? '\nall checks passed' : '\n' + failures + ' check(s) failed')
process.exit(failures === 0 ? 0 : 1)
