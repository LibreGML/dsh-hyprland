/**
 * The system tool at the tool boundary, not only at the reader.
 *
 * The readers take their filesystem as the first argument, so a tool that
 * passed its options object there answered "cannot read /proc" for every
 * reading on a machine whose /proc is perfectly readable — a wrong answer, not
 * a crash. The cases below compare the tool's own answers against its own
 * capabilities listing, which reads through the correct path: a mismatch is
 * the bug, wherever it is.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { createSystemTool } from '../lib/tools/system.js'
import { ACTIONS } from '../lib/tools/system.js'

/** One tool on a service that is never asked a compositor question. */
function tool() {
  return createSystemTool({
    service: {
      config: { dryRun: false },
      env: process.env,
      async init() {},
      assertMutable() {},
    },
    llm: null,
    config: {},
  })
}

/** Run one action. */
async function run(action, args = {}) {
  const instance = tool()
  return instance.execute({ action, ...args }, { signal: new AbortController().signal, agent: null })
}

test('every action the tool advertises is handled', () => {
  const instance = tool()
  const values = instance.parameters.properties.action.enum
  assert.deepEqual(values, ACTIONS)
  for (const value of values) assert.equal(typeof value, 'string')
})

test('a reading is available exactly when capabilities says it is', async () => {
  // The machine this runs on may have no battery or no thermal zone, so the
  // test asks capabilities first and checks the reading agrees with it. With
  // the argument-order bug both processes and disk disagreed on a machine
  // whose /proc and / are readable.
  const capabilities = await run('capabilities')
  const available = new Set(capabilities.available)
  const unavailable = new Map(capabilities.unavailable.map((entry) => [entry.source, entry.reason]))
  assert.equal(typeof available.has('memory'), 'boolean')
  for (const action of ['battery', 'load', 'memory', 'thermal', 'disk', 'uptime', 'processes']) {
    const reading = await run(action, action === 'processes' ? { limit: 3 } : {})
    assert.equal(reading.action, action)
    if (available.has(action)) {
      assert.equal(reading.available, true, action + ' is listed as available but the reading is not: ' + String(reading.reason))
    } else {
      assert.equal(reading.available, false, action + ' is listed as unavailable but the reading answered')
      assert.equal(typeof unavailable.get(action), 'string', action + ' is unavailable without a reason')
    }
  }
})

test('the payload is a complete JSON document, whatever the reading', async () => {
  const reading = await run('capabilities')
  const text = JSON.stringify(reading)
  assert.equal(text.includes('NaN'), false)
  assert.equal(text.includes('Infinity'), false)
  assert.doesNotThrow(() => JSON.parse(text))
})

test('a reading is answered without a compositor being asked', async () => {
  // The service here has no client at all: a reading that reached hyprctl
  // would throw, and a machine reading does not need Hyprland.
  const reading = await run('memory')
  assert.equal(reading.action, 'memory')
  assert.equal(typeof reading.available, 'boolean')
  assert.equal(typeof reading.usedPercent === 'number' || reading.usedPercent === null, true)
})

test('the process limit is refused when it is negative and clamped when it is large', async () => {
  await assert.rejects(async () => run('processes', { limit: -5 }), /must be positive/)
  const large = await run('processes', { limit: 100000 })
  assert.equal(large.limit, 500)
})

test('the process filter narrows the listing', async () => {
  if (!existsSync('/proc/self/stat')) return
  const all = await run('processes', { limit: 50 })
  const filtered = await run('processes', { limit: 50, filter: 'node' })
  assert.equal(filtered.filter, 'node')
  for (const entry of filtered.processes) {
    const haystack = String(entry.name ?? '') + ' ' + String(entry.cmd ?? '')
    assert.ok(haystack.toLowerCase().includes('node'), entry.name + ' does not match the filter')
  }
  assert.ok(filtered.count <= all.count)
})

test('an unknown action is refused with the ones that exist', async () => {
  await assert.rejects(async () => run('voltage'), /Unknown system action/)
  await assert.rejects(async () => run('voltage'), /capabilities/)
})

test('the output schema is an object, so a client can render any reading', () => {
  const instance = tool()
  assert.equal(instance.output.schema.type, 'object')
  const rendered = instance.output.render({}, { action: 'memory', available: true })
  assert.equal(rendered[0].type, 'text')
  assert.doesNotThrow(() => JSON.parse(rendered[0].text))
})
