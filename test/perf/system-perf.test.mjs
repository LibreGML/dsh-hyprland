/**
 * The machine readers stay cheap and stay program-free.
 *
 * A reading that spawned a program (upower, sensors, free, nvidia-smi) would
 * fail on a machine where that program is missing, which is exactly the
 * dependency this reader exists to avoid. The check is made on the source:
 * an ESM namespace is frozen, so replacing the spawner at run time cannot be
 * made to work and would test the replacement instead of the module.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readBattery, readDisk, readLoad, readMemory, readProcesses, readThermal, readUptime } from '../../lib/system/procfs.js'

const root = new URL('../fixtures/procfs/', import.meta.url).pathname
const fixture = (name) => join(root, name)

/** A counting adapter over the fixtures, so reads per call are countable. */
function counting() {
  const counts = { readFile: 0, readdir: 0 }
  return {
    counts,
    async readFile(path, encoding) {
      counts.readFile += 1
      const { readFile } = await import('node:fs/promises')
      return readFile(path, encoding)
    },
    async readdir(path) {
      counts.readdir += 1
      const { readdir } = await import('node:fs/promises')
      return readdir(path)
    },
    async statfs() {
      return { bsize: 4096, blocks: 100, bfree: 40, bavail: 35 }
    },
  }
}

/** Strip the comments, so a sentence is not read as a call. */
function withoutComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((line) => (line.trim().startsWith('//') ? '' : line))
    .join('\n')
}

test('the reader never spawns a program', () => {
  const source = withoutComments(readFileSync(new URL('../../lib/system/procfs.js', import.meta.url), 'utf8'))
  // A spawn, an exec or a known helper program would make a reading depend on
  // something installed, so the module is checked for every one of them. The
  // comments are stripped first: "nothing is spawned" is prose, not a call.
  for (const forbidden of ['child_process', 'spawn(', 'spawn ', 'execFile', 'execSync', 'upower', 'nvidia-smi', 'rocm-smi', 'brightnessctl', 'pactl']) {
    assert.equal(source.includes(forbidden), false, 'procfs.js mentions ' + forbidden)
  }
  // The three filesystem calls it is allowed to use are the only ones it needs.
  for (const allowed of ['readFile', 'readdir', 'statfs']) assert.ok(source.includes(allowed), 'procfs.js lost ' + allowed)
})

test('a missing fixture is answered without touching the machine', async () => {
  const broken = {
    readFile: async () => {
      throw new Error('touched a file it was not given')
    },
    readdir: async () => {
      throw new Error('listed a directory it was not given')
    },
    statfs: async () => {
      throw new Error('statfs-ed a path it was not given')
    },
  }
  const battery = await readBattery(broken, { root: fixture('nothing-here') })
  assert.equal(battery.available, false)
  const memory = await readMemory(broken, { root: fixture('nothing-here') })
  assert.equal(memory.available, false)
  const load = await readLoad(broken, { root: fixture('nothing-here'), cores: 4 })
  assert.equal(load.available, false)
  const thermal = await readThermal(broken, { root: fixture('nothing-here') })
  assert.equal(thermal.available, false)
  const uptime = await readUptime(broken, { root: fixture('nothing-here') })
  assert.equal(uptime.available, false)
})

test('one memory read is a single file read', async () => {
  const adapter = counting()
  const reading = await readMemory(adapter, { root: fixture('mem-full') })
  assert.equal(reading.available, true)
  // meminfo carries every field, so a reader that walked /proc for the rest
  // would cost more than the whole reading.
  assert.equal(adapter.counts.readFile, 1)
})

test('one battery read is one listing plus its fields', async () => {
  const adapter = counting()
  await readBattery(adapter, { root: fixture('bat-normal') })
  assert.equal(adapter.counts.readdir, 1)
  assert.ok(adapter.counts.readFile <= 12, 'read ' + adapter.counts.readFile + ' files for one battery')
})

test('a process listing reads one stat line per process and details only for the returned ones', async () => {
  const adapter = counting()
  const reading = await readProcesses(adapter, { root: fixture('proc-normal'), limit: 2 })
  assert.equal(reading.count, 2)
  // Three process directories: three stat lines, then comm and cmdline for the
  // two returned. Reading both for every process tripled the cost.
  assert.ok(adapter.counts.readFile >= 3, 'the stat line of every process must be read')
  assert.ok(adapter.counts.readFile <= 3 + 4, 'read ' + adapter.counts.readFile + ' files for three processes')
})

test('the whole set of readings stays under the bar on a real machine', async () => {
  const started = Date.now()
  for (let index = 0; index < 20; index += 1) {
    await readBattery()
    await readMemory()
    await readLoad()
    await readThermal()
    await readUptime()
  }
  const elapsed = Date.now() - started
  // Twenty rounds of five readings: a reader that walked every process on each
  // round would take seconds here.
  assert.ok(elapsed < 3000, 'twenty rounds of five readings took ' + elapsed + 'ms')
})
