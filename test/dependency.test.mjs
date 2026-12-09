/**
 * Missing dependencies: every tool that spawns one has to answer "what now".
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEPENDENCIES } from '../lib/core/dependency.js'
import { normalizeConfig } from '../lib/core/config.js'
import { HyprlandService } from '../lib/service.js'
import { createTools } from '../lib/tools/registry.js'

// A PATH with nothing on it: every program is missing, which is the case this
// has to report clearly instead of pretending the desktop is empty.
const empty = mkdtempSync(join(tmpdir(), 'dsh-nodeps-'))
const disposers = []
const original = process.env.PATH
process.env.PATH = empty
// The tools are built from the FACTORY TABLE, not through apply(): apply refuses
// to mount where no Hyprland instance is reachable, and reporting a missing
// program does not need a session — it reads PATH. A checkout in CI is exactly
// the machine this has to work on.
const service = new HyprlandService({ config: normalizeConfig({}), log: () => {} })
disposers.push(() => service.dispose())
const tools = new Map(createTools({ service, llm: null, config: normalizeConfig({}) }).map((tool) => [tool.name, tool]))

test.after(async () => {
  // The plugin registers the service through effect so it can be disposed: a
  // test that never runs those leaves the event socket open. The runner also
  // holds its own stdout/stderr pipes, so package.json runs the suite with
  // `--test-force-exit`.
  // The plugin registers the service through effect so it can be disposed: a
  // test that never runs those leaves the event stream open and the process
  // never exits.
  for (const dispose of disposers) await dispose()
  process.env.PATH = original
  rmSync(empty, { recursive: true, force: true })
  await new Promise((resolve) => setTimeout(resolve, 300))
  const counts = {}
  for (const handle of process._getActiveHandles()) {
    const name = handle.constructor?.name ?? 'unknown'
    counts[name] = (counts[name] ?? 0) + 1
  }
  console.log('句柄:', JSON.stringify(counts))
})

test('a missing program reports NOT_SUPPORTED with the install command', async () => {
  // Measured: grim missing was reported as CAPTURE_FAILED, and wl-paste
  // missing as an empty clipboard, so the caller read "the screen could not
  // be read" and "the clipboard is empty" when nothing had been read at all.
  for (const [name, args] of [
    ['hypr_capture', { target: 'monitor' }],
    ['hypr_record', { action: 'start' }],
    ['hypr_clipboard', { action: 'get' }],
  ]) {
    await assert.rejects(() => tools.get(name).execute(args, {}), (error) => {
      assert.equal(error.code, 'NOT_SUPPORTED', name + ' reported ' + error.code)
      assert.match(error.message, /is not installed/, name + ' does not say what is wrong')
      assert.match(error.message, /sudo pacman -S \S+/, name + ' does not carry the install command')
      return true
    })
  }
})

test('capabilities lists every missing program with its install command', async () => {
  const value = await tools.get('hypr_act').execute({ action: 'capabilities' }, {})
  assert.ok(Array.isArray(value.missing), 'capabilities has no missing list')
  assert.equal(value.missing.length, Object.keys(DEPENDENCIES).length, 'not every program is reported missing')
  assert.match(value.installHint, /sudo pacman -S/, 'installHint carries no install command')
  for (const entry of value.missing) {
    assert.ok(entry.what.length > 0, entry.name + ' has no "what"')
    assert.ok(entry.alternative.length > 0, entry.name + ' has no alternative')
  }
})