#!/usr/bin/env node
/**
 * Live verification of the 0.6.0 additions: no desktop state is left changed.
 *
 *   node scripts/system-snapshot-verify.mjs
 *
 * Every check reads a real machine and a real desktop. The snapshot round trip
 * moves one window and puts it back; the other checks only read.
 */
import { normalizeConfig } from '../lib/core/config.js'
import { HyprlandService } from '../lib/service.js'
import { createTools } from '../lib/tools/registry.js'
import { createMcpServer } from '../lib/mcp/server.js'

let failures = 0

/** Run one check, print its outcome, and remember a failure. */
async function check(name, body) {
  const started = performance.now()
  try {
    const value = await body()
    const text = typeof value === 'string' ? value : JSON.stringify(value)
    const summary = text.length > 110 ? text.slice(0, 110) + '...' : text
    console.log('ok   ' + name.padEnd(34) + String(Math.round(performance.now() - started)).padStart(5) + 'ms  ' + summary)
  } catch (error) {
    failures += 1
    console.log('FAIL ' + name.padEnd(34) + '        ' + String(error?.message ?? error).slice(0, 140))
  }
}

const config = normalizeConfig({ snapshot: { max: 5 } })
const service = new HyprlandService({ config, env: process.env, log: () => {} })
const tools = new Map(createTools({ service, llm: null, config }).map((tool) => [tool.name, tool]))
const exec = { signal: new AbortController().signal, agent: null }
const call = async (name, args) => {
  const tool = tools.get(name)
  if (!tool) throw new Error('no tool named ' + name)
  return tool.execute(args, exec)
}

await service.init()

await check('system capabilities', async () => {
  const value = await call('hypr_system', { action: 'capabilities' })
  return { available: value.available.length, unavailable: value.unavailable.length }
})

await check('system battery', async () => {
  const value = await call('hypr_system', { action: 'battery' })
  if (value.available !== true) return { available: false, reason: value.reason }
  if (typeof value.percent !== 'number') throw new Error('a battery without a percentage')
  return { percent: value.percent, status: value.status, cells: value.count }
})

await check('system memory', async () => {
  const value = await call('hypr_system', { action: 'memory' })
  if (value.available !== true) return { available: false, reason: value.reason }
  if (!(value.totalBytes > 0)) throw new Error('no total memory')
  if (!(value.usedPercent >= 0 && value.usedPercent <= 100)) throw new Error('usedPercent out of range: ' + value.usedPercent)
  return { usedPercent: value.usedPercent, estimated: value.estimated }
})

await check('system thermal', async () => {
  const value = await call('hypr_system', { action: 'thermal' })
  if (value.available !== true) return { available: false, reason: value.reason }
  // A temperature below -40 or above 150 is a conversion that went wrong, not
  // a hot machine: this is the check that catches a millidegree rule applied
  // to a whole-degree sensor.
  for (const zone of value.zones) {
    if (!(zone.celsius > -40 && zone.celsius < 150)) throw new Error(zone.type + ' is ' + zone.celsius + ' C')
  }
  return { hottest: value.hottest?.type, celsius: value.hottest?.celsius }
})

await check('system disk and uptime', async () => {
  const disk = await call('hypr_system', { action: 'disk' })
  const uptime = await call('hypr_system', { action: 'uptime' })
  if (!(disk.usedPercent >= 0 && disk.usedPercent <= 100)) throw new Error('disk usedPercent out of range')
  if (!(uptime.uptimeSeconds > 0)) throw new Error('no uptime')
  return { diskUsed: disk.usedPercent, uptimeHours: Math.round(uptime.uptimeSeconds / 3600) }
})

await check('system processes', async () => {
  const value = await call('hypr_system', { action: 'processes', limit: 5 })
  if (value.available !== true) throw new Error('processes unavailable: ' + value.reason)
  if (value.count === 0) throw new Error('no process was listed')
  for (const entry of value.processes) {
    if (!(entry.rssKb >= 0)) throw new Error(entry.name + ' has rssKb ' + entry.rssKb)
  }
  return { count: value.count, top: value.processes[0]?.name }
})

await check('element wait by id', async () => {
  const read = await call('hypr_read', { maxLines: 5, maxElements: 3 })
  const example = read.elements[0]
  if (!example) return { skipped: 'no element on screen' }
  const value = await call('hypr_wait', { action: 'element', target: example.id, which: 'appear', timeoutMs: 2000 })
  if (value.matched !== true) throw new Error('an element that was just read did not appear')
  return { role: value.element?.role, rounds: value.rounds }
})

await check('element wait times out', async () => {
  const value = await call('hypr_wait', { action: 'element', role: 'zzz-not-a-role', which: 'appear', timeoutMs: 300 })
  if (value.matched !== false) throw new Error('a role that cannot exist matched')
  return { rounds: value.rounds, elapsedMs: value.elapsedMs }
})

await check('snapshot capture and diff', async () => {
  const captured = await call('hypr_snapshot', { action: 'capture', label: 'verify' })
  if (!(captured.windows > 0)) throw new Error('a desktop with windows captured none')
  const plan = await call('hypr_snapshot', { action: 'diff', id: captured.id })
  if (plan.checked !== captured.windows) throw new Error('the diff checked ' + plan.checked + ' of ' + captured.windows + ' windows')
  return { windows: captured.windows, changes: plan.changes.length, missing: plan.missing.length }
})

await check('snapshot round trip', async () => {
  const captured = await call('hypr_snapshot', { action: 'capture' })
  const windows = await service.windows({ fresh: true })
  const target = windows.find((window) => window.mapped === true && window.address && window.workspace?.name && !String(window.workspace.name).startsWith('special'))
  if (!target) {
    await call('hypr_snapshot', { action: 'delete', id: captured.id })
    return { skipped: 'no window on a normal workspace' }
  }
  const from = target.workspace.name
  const to = from === '1' ? '2' : '1'
  // The call is built through the same encoder the snapshot tool uses, so a
  // difference between this check and the tool cannot hide a broken dispatch.
  const selector = await service.windowSelector(target.address)
  const { luaValue } = await import('../lib/hypr/lua.js')
  await service.dispatchExpression('hl.dsp.window.move(' + luaValue({ window: selector, workspace: to, follow: false }) + ')')
  const moved = (await service.windows({ fresh: true })).find((window) => window.address === target.address)
  const restored = await call('hypr_snapshot', { action: 'restore', id: captured.id })
  const back = (await service.windows({ fresh: true })).find((window) => window.address === target.address)
  await call('hypr_snapshot', { action: 'delete', id: captured.id })
  if (restored.failed > 0) throw new Error(restored.failed + ' change(s) failed')
  if (back?.workspace?.name !== from) throw new Error('the window is on ' + back?.workspace?.name + ', expected ' + from)
  return { from, movedTo: moved?.workspace?.name, restored: restored.restored }
})

await check('mcp tools list', async () => {
  const server = createMcpServer({ service, tools: [...tools.values()], config })
  const reply = await server.handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
  if (reply.result.tools.length !== tools.size) throw new Error('mcp lists ' + reply.result.tools.length + ' of ' + tools.size + ' tools')
  const call1 = await server.handle({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'hypr_system', arguments: { action: 'load' } } })
  if (call1.result.isError) throw new Error('mcp call failed: ' + call1.result.content[0].text)
  return { tools: reply.result.tools.length }
})

await check('mcp refuses a kill without safety', async () => {
  const server = createMcpServer({ service, tools: [...tools.values()], config })
  const reply = await server.handle({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'hypr_window', arguments: { action: 'kill', window: 'activewindow' } } })
  if (reply.result.isError !== true) throw new Error('a kill was accepted without safety.allowKill')
  if (!String(reply.result.content[0].text).startsWith('BLOCKED:')) throw new Error('the refusal lost its code: ' + reply.result.content[0].text)
  return reply.result.content[0].text.slice(0, 60)
})

await service.dispose()
console.log('')
console.log(failures === 0 ? 'all checks passed' : failures + ' check(s) failed')
process.exit(failures === 0 ? 0 : 1)
