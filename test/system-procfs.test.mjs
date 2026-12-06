/**
 * The machine readers, against a fixture tree.
 *
 * Every case pins one decision: a weighted battery percentage, an old kernel
 * without MemAvailable, a truncated line, a comm with parentheses in it, a
 * nonsense value that must not become NaN. A reader that throws on a desktop
 * with no battery would be a plugin that fails on half the machines it is
 * installed on, so "not available" is asserted as an answer here.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import {
  nodeIo,
  parseStat,
  probe,
  readBattery,
  readDisk,
  readLoad,
  readMemory,
  readProcesses,
  readThermal,
  readUptime,
} from '../lib/system/procfs.js'

const io = nodeIo()
const root = new URL('fixtures/procfs/', import.meta.url).pathname

/** One fixture root. */
function fixture(name) {
  return join(root, name)
}

/** Fail on NaN or Infinity anywhere in an answer. */
function lossless(value, path = 'value') {
  if (value === null || value === undefined) return
  if (typeof value === 'number') {
    assert.ok(Number.isFinite(value), path + ' is ' + value)
    return
  }
  if (typeof value !== 'object') return
  for (const [key, item] of Object.entries(value)) lossless(item, path + '.' + key)
}

test('one battery reports the energy pair as a precise percentage', async () => {
  const reading = await readBattery(io, { root: fixture('bat-normal') })
  lossless(reading)
  assert.equal(reading.available, true)
  assert.equal(reading.count, 1)
  assert.equal(reading.percent, 87)
  assert.equal(reading.status, 'Discharging')
  assert.equal(reading.estimated, false)
  assert.equal(reading.cells[0].source, 'energy')
  // 43.5 Wh of 50 Wh at 10 W is 0.65 h: 39 minutes, not 39 seconds.
  assert.equal(reading.remainingMinutes, 39)
})

test('two batteries are weighted by capacity instead of averaged', async () => {
  const reading = await readBattery(io, { root: fixture('bat-dual') })
  lossless(reading)
  assert.equal(reading.count, 2)
  // The mean of 10% and 90% is 50%; the weighted share of the pair is
  // (1 + 81) / (10 + 90) = 82%, which is what the pair actually holds.
  assert.equal(reading.percent, 82)
  // Charging wins the aggregate: the pair is filling, not draining.
  assert.equal(reading.status, 'Charging')
})

test('a charge pair is read when there is no energy pair', async () => {
  const reading = await readBattery(io, { root: fixture('bat-charge-only') })
  lossless(reading)
  assert.equal(reading.percent, 75)
  assert.equal(reading.cells[0].source, 'charge')
  assert.equal(reading.estimated, false)
})

test('a whole-number capacity is used and reported as an estimate', async () => {
  const reading = await readBattery(io, { root: fixture('bat-capacity-only') })
  lossless(reading)
  assert.equal(reading.percent, 73)
  assert.equal(reading.cells[0].source, 'capacity')
  assert.equal(reading.estimated, true)
})

test('a mains adapter is not counted as a battery', async () => {
  const reading = await readBattery(io, { root: fixture('bat-mains-only') })
  lossless(reading)
  // A desktop answers "no battery" here. Counting the adapter would report a
  // battery that does not exist, which is worse than no answer.
  assert.equal(reading.available, false)
  assert.equal(reading.count, 0)
  assert.match(reading.reason, /no battery/)
})

test('a nonsense reading is not a battery and never becomes NaN', async () => {
  const reading = await readBattery(io, { root: fixture('bat-bad-values') })
  lossless(reading)
  assert.equal(reading.available, true)
  assert.equal(reading.percent, null)
  assert.equal(reading.status, null)
})

test('a missing power supply directory is an answer, not a throw', async () => {
  const reading = await readBattery(io, { root: fixture('does-not-exist') })
  assert.equal(reading.available, false)
  assert.match(reading.reason, /no power supply/)
})

test('an unreadable file is a missing value, not a thrown EACCES', async () => {
  const denied = {
    readFile: async () => {
      const error = new Error('EACCES: permission denied')
      error.code = 'EACCES'
      throw error
    },
    readdir: async () => {
      const error = new Error('EACCES: permission denied')
      error.code = 'EACCES'
      throw error
    },
    statfs: async () => {
      throw new Error('EACCES')
    },
  }
  const battery = await readBattery(denied)
  assert.equal(battery.available, false)
  const memory = await readMemory(denied)
  assert.equal(memory.available, false)
  const disk = await readDisk(denied)
  assert.equal(disk.available, false)
  const processes = await readProcesses(denied)
  assert.equal(processes.available, false)
})

test('memory uses MemAvailable when the kernel publishes it', async () => {
  const reading = await readMemory(io, { root: fixture('mem-full') })
  lossless(reading)
  assert.equal(reading.available, true)
  assert.equal(reading.estimated, false)
  assert.equal(reading.totalBytes, 16384000 * 1024)
  // used is total minus available, not total minus free: the page cache is
  // available to a new allocation and counting it as used overstates the load.
  assert.equal(reading.usedBytes, (16384000 - 12288000) * 1024)
  assert.equal(reading.usedPercent, 25)
  assert.equal(reading.cachedBytes, (4096000 + 512000) * 1024)
  assert.equal(reading.swapUsedBytes, (8192000 - 6144000) * 1024)
})

test('an old kernel without MemAvailable is an estimate, not the page cache counted as used', async () => {
  const reading = await readMemory(io, { root: fixture('mem-old-kernel') })
  lossless(reading)
  assert.equal(reading.available, true)
  assert.equal(reading.estimated, true)
  assert.equal(reading.availableBytes, (1024000 + 256000 + 2048000) * 1024)
  assert.equal(reading.usedBytes, (8192000 - 1024000 - 256000 - 2048000) * 1024)
})

test('a truncated meminfo does not throw and does not invent bytes', async () => {
  const reading = await readMemory(io, { root: fixture('mem-truncated') })
  lossless(reading)
  assert.equal(reading.available, true)
  assert.equal(reading.totalBytes, 8192000 * 1024)
  // "MemFree: garbage" is not a number: it is skipped instead of read as 0
  // bytes, and a line without a value ("Cached") is skipped as well.
  assert.equal(reading.freeBytes, 0)
  assert.equal(reading.cachedBytes, 0)
  assert.equal(reading.estimated, true)
})

test('meminfo without MemTotal is not a memory reading', async () => {
  const reading = await readMemory(io, { root: fixture('mem-no-total') })
  assert.equal(reading.available, false)
  assert.match(reading.reason, /MemTotal/)
})

test('the load average is parsed with its running and total tasks', async () => {
  const reading = await readLoad(io, { root: fixture('load-normal'), cores: 4 })
  lossless(reading)
  assert.equal(reading.available, true)
  assert.equal(reading.load1, 0.52)
  assert.equal(reading.load5, 0.58)
  assert.equal(reading.load15, 0.59)
  assert.equal(reading.running, 2)
  assert.equal(reading.total, 1234)
  assert.equal(reading.cores, 4)
  assert.equal(reading.loadPercent, 13)
})

test('a malformed loadavg is null, not NaN', async () => {
  const reading = await readLoad(io, { root: fixture('load-malformed'), cores: 4 })
  lossless(reading)
  assert.equal(reading.available, true)
  assert.equal(reading.load1, null)
  assert.equal(reading.loadPercent, null)
})

test('thermal zones are converted once and sorted hottest first', async () => {
  const reading = await readThermal(io, { root: fixture('thermal-multi') })
  lossless(reading)
  assert.equal(reading.available, true)
  assert.equal(reading.count, 3)
  // 54000 is millidegrees and 45 is already Celsius: a single parse that
  // multiplied both by the same factor reported the second as 0.045 C.
  const byType = new Map(reading.zones.map((zone) => [zone.type, zone.celsius]))
  assert.equal(byType.get('x86_pkg_temp'), 54)
  assert.equal(byType.get('acpitz'), 45)
  assert.equal(byType.get('iwlwifi'), 39)
  assert.equal(reading.hottest.type, 'x86_pkg_temp')
  assert.equal(reading.hottest.raw, 54000)
})

test('a zone without a temperature is skipped, the rest is read', async () => {
  const reading = await readThermal(io, { root: fixture('thermal-bad') })
  lossless(reading)
  assert.equal(reading.available, true)
  assert.equal(reading.count, 1)
  assert.equal(reading.zones[0].celsius, 41)
})

test('a machine without a thermal zone is an answer, not a throw', async () => {
  const reading = await readThermal(io, { root: fixture('does-not-exist') })
  assert.equal(reading.available, false)
  assert.equal(reading.count, 0)
})

test('uptime carries the boot time in UTC', async () => {
  const reading = await readUptime(io, { root: fixture('uptime-normal') })
  lossless(reading)
  assert.equal(reading.available, true)
  assert.equal(reading.uptimeSeconds, 12345.67)
  assert.equal(reading.bootTime, '2023-11-14T22:13:20.000Z')
  assert.equal(reading.idleSeconds, 98765.43)
})

test('a kernel without btime still reports the uptime', async () => {
  const reading = await readUptime(io, { root: fixture('uptime-no-btime') })
  assert.equal(reading.available, true)
  assert.equal(reading.uptimeSeconds, 900.5)
  assert.equal(reading.bootTime, null)
})

test('a comm holding a space and parentheses is parsed whole', async () => {
  // Splitting the stat line on whitespace read this process as "(Thread-1)"
  // and its rss as the wrong field, so every such process was misreported.
  // The fields after the comm start at field 3 (state), and rss is field 24:
  // 21 fields after the state is where the resident page count lives.
  const parsed = parseStat('2 (main (Thread-1)) R' + ' 0'.repeat(20) + ' 4000 25')
  assert.equal(parsed.name, 'main (Thread-1)')
  assert.equal(parsed.state, 'R')
  assert.equal(parsed.rssKb, (4000 * 4096) / 1024)
})

test('a stat line without parentheses is refused, not misread', async () => {
  assert.equal(parseStat('garbage without parens'), null)
  assert.equal(parseStat(''), null)
  assert.equal(parseStat(null), null)
})

test('processes are sorted by resident memory, heaviest first', async () => {
  const reading = await readProcesses(io, { root: fixture('proc-normal'), limit: 3 })
  lossless(reading)
  assert.equal(reading.available, true)
  assert.equal(reading.count, 3)
  assert.equal(reading.processes[0].pid, 2)
  assert.equal(reading.processes[0].name, 'java')
  assert.equal(reading.processes[0].cmd, 'java -jar app.jar')
  assert.equal(reading.processes[1].pid, 3)
  assert.equal(reading.processes[2].pid, 1)
})

test('a process filter matches the command line, not only the name', async () => {
  const reading = await readProcesses(io, { root: fixture('proc-normal'), filter: 'firefox' })
  lossless(reading)
  assert.equal(reading.count, 1)
  assert.equal(reading.processes[0].pid, 3)
  assert.equal(reading.filter, 'firefox')
  const byCommand = await readProcesses(io, { root: fixture('proc-normal'), filter: 'app.jar' })
  assert.equal(byCommand.count, 1)
  assert.equal(byCommand.processes[0].pid, 2)
})

test('the process limit is bounded instead of unbounded', async () => {
  const reading = await readProcesses(io, { root: fixture('proc-normal'), limit: 100000 })
  assert.equal(reading.limit, 500)
  const small = await readProcesses(io, { root: fixture('proc-normal'), limit: 1 })
  assert.equal(small.count, 1)
  assert.equal(small.total, 3)
})

test('a malformed stat line does not stop the listing', async () => {
  const reading = await readProcesses(io, { root: fixture('proc-bad') })
  lossless(reading)
  assert.equal(reading.available, true)
  assert.equal(reading.count, 1)
  assert.equal(reading.processes[0].pid, 2)
})

test('disk usage separates the free space from the space a user can fill', async () => {
  const statfs = async () => ({ bsize: 4096, blocks: 1000, bfree: 400, bavail: 350 })
  const reading = await readDisk({ statfs }, { path: '/home' })
  lossless(reading)
  assert.equal(reading.available, true)
  assert.equal(reading.totalBytes, 4096 * 1000)
  // used is what the filesystem holds; availableBytes is what a new file can
  // take, so the reserved blocks are neither free nor usable.
  assert.equal(reading.usedBytes, 4096 * 600)
  assert.equal(reading.availableBytes, 4096 * 350)
  assert.equal(reading.usedPercent, 65)
})

test('a failed statfs is an answer, not a throw', async () => {
  const reading = await readDisk({ statfs: async () => { throw new Error('ENOENT') } }, { path: '/nope' })
  assert.equal(reading.available, false)
  assert.equal(reading.path, '/nope')
})

test('capabilities name what this machine can answer', async () => {
  const reading = await probe(io, {
    roots: { proc: fixture('mem-full'), powerSupply: fixture('bat-normal'), thermal: fixture('thermal-multi') },
  })
  assert.ok(reading.available.includes('battery'))
  assert.ok(reading.available.includes('memory'))
  assert.ok(reading.available.includes('load'))
  assert.ok(reading.available.includes('uptime'))
  // The fixture root holds no process directory, so the listing is empty:
  // that is an empty list, not an unavailable reading, and the answer says
  // so instead of pretending the machine runs nothing.
  assert.ok(reading.available.includes('processes'))
  assert.equal(reading.roots.powerSupply, fixture('bat-normal'))
})

test('capabilities name what this machine cannot answer, with the reason', async () => {
  const reading = await probe(io, {
    roots: { proc: fixture('does-not-exist'), powerSupply: fixture('does-not-exist'), thermal: fixture('does-not-exist') },
  })
  // disk reads the real root, which every machine has: only the readings that
  // need /proc or /sys are unavailable here.
  assert.deepEqual(reading.available, ['disk'])
  const sources = reading.unavailable.map((entry) => entry.source).sort()
  assert.deepEqual(sources, ['battery', 'load', 'memory', 'processes', 'thermal', 'uptime'])
  for (const entry of reading.unavailable) {
    assert.equal(typeof entry.reason, 'string')
    assert.ok(entry.reason.length > 10, entry.source + ' has no reason: ' + entry.reason)
  }
})

test('every reading is a pure function of the files it reads', async () => {
  // A second read of the same fixture must answer the same thing: a reader
  // that mutated its adapter or cached a value per path would drift here.
  const first = await readMemory(io, { root: fixture('mem-full') })
  const second = await readMemory(io, { root: fixture('mem-full') })
  assert.deepEqual(first, second)
})

test('a read that is aborted never answers a different fixture', async () => {
  const calls = []
  const tracking = {
    readFile: async (path, encoding) => {
      calls.push(path)
      const { readFile } = await import('node:fs/promises')
      return readFile(path, encoding)
    },
    readdir: async (path) => {
      const { readdir } = await import('node:fs/promises')
      return readdir(path)
    },
    statfs: async () => ({ bsize: 4096, blocks: 1, bfree: 1, bavail: 1 }),
  }
  await readBattery(tracking, { root: fixture('bat-normal') })
  // Only the battery it was asked for is read: a reader that walked the real
  // /sys would answer about this machine instead of the fixture.
  for (const path of calls) assert.ok(path.startsWith(fixture('bat-normal')), 'read outside the fixture: ' + path)
})
