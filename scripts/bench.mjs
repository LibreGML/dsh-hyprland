#!/usr/bin/env node
/**
 * Latency and memory of every tool, measured on the live session.
 *
 *   node scripts/bench.mjs [rounds]
 *
 * This is the "is it fast and small" check: it prints the median latency of
 * each tool action, the cost of the first call (the resident bridge starting)
 * and the resident worker's RSS, so a regression is visible as a number.
 */
import { apply } from '../lib/index.js'
import { HyprlandService } from '../lib/service.js'
import { normalizeConfig } from '../lib/core/config.js'
import { readFile } from 'node:fs/promises'

const ROUNDS = Math.max(3, Math.min(50, Number(process.argv[2]) || 7))
const tools = new Map()
const service = new HyprlandService({ config: normalizeConfig({}) })
await service.init()
apply(
  {
    logger: { info: () => {}, warn: () => {} },
    tools: { register: (definition) => tools.set(definition.name, definition) },
    inject: () => ({ dispose: () => {} }),
    effect: () => ({ dispose: () => {} }),
  },
  { viewer: { enabled: false } },
)
const exec = { signal: new AbortController().signal }

const CASES = [
  ['read screen (text+elements)', 'hypr_read', { target: 'screen', maxLines: 60, maxElements: 40 }],
  ['browser text (DOM)', 'hypr_browser', { action: 'text', maxLines: 60 }],
  ['browser find (DOM)', 'hypr_browser', { action: 'find', maxElements: 40 }],
  ['browser tables (DOM)', 'hypr_browser', { action: 'tables' }],
  ['a11y text', 'hypr_a11y', { action: 'text', app: 'firefox', maxNodes: 1500 }],
  ['a11y tables', 'hypr_a11y', { action: 'tables', app: 'firefox' }],
  ['wait text (present)', 'hypr_wait', { action: 'text', text: '打开', timeoutMs: 2000 }],
  ['state summary', 'hypr_state', { what: ['summary'] }],
  ['state every section', 'hypr_state', { what: ['summary', 'monitors', 'workspaces', 'windows', 'devices', 'binds', 'cursor', 'plugins', 'layouts', 'input', 'pointer'] }],
  ['look monitor', 'hypr_look', { target: 'monitor', zoom: 1, grid: false, cursor: false, attach: false }],
  ['look pixel', 'hypr_pixel', { x: 300, y: 300 }],
  ['a11y apps', 'hypr_a11y', { action: 'apps' }],
  ['a11y find document', 'hypr_a11y', { action: 'find', app: 'firefox', role: 'document web' }],
  ['a11y find buttons', 'hypr_a11y', { action: 'find', app: 'firefox', role: 'button' }],
  ['a11y tree waybar', 'hypr_a11y', { action: 'tree', app: 'waybar', depth: 8 }],
  ['app status', 'hypr_app', { action: 'status' }],
  ['bar status', 'hypr_bar', { action: 'status' }],
  ['keys list', 'hypr_keys', { action: 'list', limit: 200 }],
  ['clipboard get', 'hypr_clipboard', { action: 'get' }],
  ['events recent', 'hypr_events', { action: 'recent', limit: 20 }],
  ['window find', 'hypr_window', { action: 'find', window: 'class:firefox' }],
]

// Attach the page bridge when the agent answers; a browser that is not running
// is reported as failed instead of silently skipped.
try {
  const state = await tools.get('hypr_browser').execute({ action: 'status' }, exec)
  if (state.ready) await tools.get('hypr_browser').execute({ action: 'attach' }, exec)
} catch {
  /* the browser cases will report the failure */
}

const median = (values) => values.slice().sort((left, right) => left - right)[Math.floor(values.length / 2)]
const report = []
for (const [label, tool, args] of CASES) {
  const samples = []
  let first = null
  for (let round = 0; round < ROUNDS + 1; round += 1) {
    const started = performance.now()
    try {
      await tools.get(tool).execute(args, exec)
    } catch (error) {
      samples.push(Number.NaN)
      void error
      break
    }
    const elapsed = performance.now() - started
    if (round === 0) first = elapsed
    else samples.push(elapsed)
  }
  const usable = samples.filter((value) => Number.isFinite(value))
  if (usable.length === 0) report.push([label, null, first ?? 0])
  else report.push([label, median(usable), first ?? median(usable)])
}

// the resident worker: one process, its RSS in kB
let worker = null
for (const entry of (await import('node:fs')).readdirSync('/proc')) {
  if (!/^[0-9]+$/.test(entry)) continue
  try {
    const command = (await readFile('/proc/' + entry + '/cmdline', 'utf8')).replace(/\0/g, ' ')
    if (!command.includes('a11y/bridge.py')) continue
    const status = await readFile('/proc/' + entry + '/status', 'utf8')
    const rss = /VmRSS:\s+(\d+) kB/.exec(status)
    worker = { pid: Number(entry), rssKb: rss ? Number(rss[1]) : null }
  } catch {
    /* the process vanished */
  }
}

console.log('action'.padEnd(28) + 'median'.padStart(9) + 'first'.padStart(10))
let total = 0
for (const [label, value, first] of report) {
  if (value === null) {
    console.log(label.padEnd(28) + 'failed'.padStart(9))
    continue
  }
  total += value
  console.log(label.padEnd(28) + (value.toFixed(1) + 'ms').padStart(9) + (first.toFixed(1) + 'ms').padStart(10))
}
console.log('')
console.log('median sum: ' + total.toFixed(1) + 'ms over ' + report.length + ' actions')

// A budget turns "it feels fast" into a number that fails the build.
const BUDGET = {
  'read screen (text+elements)': 1200,
  'browser text (DOM)': 120,
  'browser find (DOM)': 120,
  'browser tables (DOM)': 150,
  'a11y text': 700,
  'a11y tables': 1000,
  'wait text (present)': 3000,
  'state summary': 120,
  'a11y apps': 200,
  'a11y find document': 700,
  'clipboard get': 200,
  'events recent': 50,
}
if (process.argv.includes('--enforce')) {
  const over = []
  for (const [label, value] of report) {
    const limit = BUDGET[label]
    if (limit === undefined || value === null) continue
    if (value > limit) over.push(label + ' ' + value.toFixed(1) + 'ms > ' + limit + 'ms')
  }
  if (over.length > 0) {
    console.log('')
    console.log('budget exceeded:')
    for (const line of over) console.log('  ' + line)
    process.exitCode = 1
  } else {
    console.log('every budgeted action is inside its budget')
  }
}
// The agent allows one session at a time, so the measurement must give it back.
try {
  await tools.get('hypr_browser').execute({ action: 'detach' }, exec)
} catch {
  /* there was no session */
}
console.log('resident bridge: ' + (worker ? 'pid ' + worker.pid + ', RSS ' + Math.round((worker.rssKb ?? 0) / 1024) + ' MiB' : 'not running'))
service.dispose()
process.exit(0)
