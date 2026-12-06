/**
 * Machine readings: battery, load, memory, temperature, disk, uptime and
 * processes.
 *
 * Every reader here is a read of /proc or /sys, so it works on a machine with
 * nothing installed: no program is spawned, no package is required, and nothing
 * has to be granted. Each reader takes the filesystem adapter it should use,
 * which is what lets a test run against a fixture tree instead of the machine
 * it runs on.
 *
 * A reading that is not available is an answer, not a failure: a desktop has no
 * battery and a container has no thermal zone, so the reader returns
 * `available: false` with the reason instead of throwing.
 * @module dsh-hyprland/system/procfs
 */
import { availableParallelism } from 'node:os'

/** One async adapter, cached so a hot read does not re-import per file. */
let cached = null

/** The default adapter over the real filesystem. */
export function nodeIo() {
  if (cached) return cached
  cached = {
    async readFile(path, encoding) {
      const { readFile } = await import('node:fs/promises')
      return readFile(path, encoding)
    },
    async readdir(path) {
      const { readdir } = await import('node:fs/promises')
      return readdir(path)
    },
    async statfs(path) {
      const { statfs } = await import('node:fs/promises')
      return statfs(path)
    },
  }
  return cached
}

/** Round one number to one decimal place (no 27.850000000000001). */
function round1(value) {
  if (!Number.isFinite(value)) return null
  return Math.round(value * 10) / 10
}

/** A finite number, or null when the text is missing or not a number. */
function parseNumber(text) {
  if (text === null || text === undefined) return null
  const value = Number(String(text).trim())
  return Number.isFinite(value) ? value : null
}

/** The core count of this machine, or null when node cannot report it. */
function safeCores() {
  try {
    return availableParallelism()
  } catch {
    return null
  }
}

/** Read one file as text, or null when it is absent or unreadable. */
async function readText(io, path) {
  try {
    const text = await io.readFile(path, 'utf8')
    if (typeof text === 'string') return text
    if (text === null || text === undefined) return null
    return String(text)
  } catch {
    return null
  }
}

/** List one directory, or null when it is absent or unreadable. */
async function listDirectory(io, path) {
  try {
    const entries = await io.readdir(path)
    if (!Array.isArray(entries)) return null
    return entries.map((entry) => (typeof entry === 'string' ? entry : String(entry?.name ?? entry)))
  } catch {
    return null
  }
}

/** A bounded integer argument. */
function bounded(value, fallback, min, max) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, Math.floor(number)))
}

/** The battery statuses, most specific first, for the aggregate. */
const STATUS_PRIORITY = ['charging', 'discharging', 'not charging', 'full', 'unknown']

/**
 * Read every battery and aggregate them.
 *
 * A machine with two batteries reads 50% while the pair holds more: the
 * aggregate is weighted by each cell's capacity, so the number is the share of
 * the whole, not the mean of two percentages.
 * @param {{ readFile: Function, readdir: Function }} io
 * @param {{ root?: string }} [options]
 */
export async function readBattery(io = nodeIo(), options = {}) {
  const root = options.root ?? '/sys/class/power_supply'
  const names = await listDirectory(io, root)
  if (names === null) {
    return { available: false, reason: 'no power supply is readable at ' + root, count: 0, percent: null, status: null, cells: [] }
  }
  const cells = []
  for (const name of [...names].sort()) {
    const dir = root + '/' + name
    const type = ((await readText(io, dir + '/type')) ?? '').trim()
    // A power supply that is not a battery (a mains adapter reports "Mains")
    // is not counted: only BAT*, CMB* and a Battery/UPS type are cells.
    if (!/^(battery|ups)$/i.test(type) && !/^(bat|cmb)/i.test(name)) continue
    const capacity = parseNumber(await readText(io, dir + '/capacity'))
    const status = ((await readText(io, dir + '/status')) ?? '').trim() || null
    const energyNow = parseNumber(await readText(io, dir + '/energy_now'))
    const energyFull = parseNumber(await readText(io, dir + '/energy_full'))
    const chargeNow = parseNumber(await readText(io, dir + '/charge_now'))
    const chargeFull = parseNumber(await readText(io, dir + '/charge_full'))
    const powerNow = parseNumber(await readText(io, dir + '/power_now'))
    let percent = null
    let source = null
    if (energyNow !== null && energyFull !== null && energyFull > 0) {
      percent = (energyNow / energyFull) * 100
      source = 'energy'
    } else if (chargeNow !== null && chargeFull !== null && chargeFull > 0) {
      percent = (chargeNow / chargeFull) * 100
      source = 'charge'
    } else if (capacity !== null && capacity >= 0) {
      // capacity is the firmware's own whole-number estimate: it is used, and
      // reported as an estimate, instead of being silently rounded twice.
      percent = capacity
      source = 'capacity'
    }
    if (percent !== null) percent = Math.min(100, Math.max(0, percent))
    const weight = energyFull !== null && energyFull > 0 ? energyFull : chargeFull !== null && chargeFull > 0 ? chargeFull : 1
    let remainingMinutes = null
    if (powerNow !== null && powerNow > 0 && energyFull !== null && energyNow !== null && energyNow < energyFull) {
      remainingMinutes = ((energyFull - energyNow) / powerNow) * 60
    }
    cells.push({
      name,
      type: type || null,
      status,
      percent: round1(percent),
      source,
      estimated: source === 'capacity',
      capacity,
      energyNow,
      energyFull,
      chargeNow,
      chargeFull,
      powerNow,
      remainingMinutes: round1(remainingMinutes),
    })
  }
  if (cells.length === 0) {
    return { available: false, reason: 'no battery is present (a desktop, or a container without /sys/class/power_supply)', count: 0, percent: null, status: null, cells: [] }
  }
  let weighted = 0
  let weight = 0
  for (const cell of cells) {
    if (cell.percent === null) continue
    const cellWeight = cell.energyFull !== null && cell.energyFull > 0 ? cell.energyFull : cell.chargeFull !== null && cell.chargeFull > 0 ? cell.chargeFull : 1
    weighted += cell.percent * cellWeight
    weight += cellWeight
  }
  const statuses = cells.map((cell) => String(cell.status ?? '').toLowerCase()).filter(Boolean)
  let status = null
  for (const wanted of STATUS_PRIORITY) {
    if (statuses.includes(wanted)) {
      status = cells.find((cell) => String(cell.status ?? '').toLowerCase() === wanted)?.status ?? null
      break
    }
  }
  const remaining = cells.map((cell) => cell.remainingMinutes).filter((value) => typeof value === 'number')
  return {
    available: true,
    count: cells.length,
    percent: weight > 0 ? round1(weighted / weight) : null,
    status: status ?? cells[0].status ?? null,
    estimated: cells.some((cell) => cell.estimated === true),
    remainingMinutes: remaining.length > 0 ? round1(Math.min(...remaining)) : null,
    cells,
  }
}

/**
 * Read the load average.
 * @param {{ readFile: Function }} io
 * @param {{ root?: string, cores?: number }} [options]
 */
export async function readLoad(io = nodeIo(), options = {}) {
  const root = options.root ?? '/proc'
  const text = await readText(io, root + '/loadavg')
  if (text === null) return { available: false, reason: 'cannot read ' + root + '/loadavg' }
  const parts = text.trim().split(/\s+/)
  const load1 = parseNumber(parts[0])
  const load5 = parseNumber(parts[1])
  const load15 = parseNumber(parts[2])
  const pair = /^(\d+)\/(\d+)$/.exec(parts[3] ?? '')
  const running = pair ? Number(pair[1]) : null
  const total = pair ? Number(pair[2]) : null
  const cores = Number.isFinite(Number(options.cores)) && Number(options.cores) > 0
    ? Math.floor(Number(options.cores))
    : safeCores()
  return {
    available: true,
    load1,
    load5,
    load15,
    running,
    total,
    cores: cores === null ? null : cores,
    loadPercent: cores !== null && load1 !== null ? round1((load1 / cores) * 100) : null,
  }
}

/**
 * Read memory from /proc/meminfo.
 * @param {{ readFile: Function }} io
 * @param {{ root?: string }} [options]
 */
export async function readMemory(io = nodeIo(), options = {}) {
  const root = options.root ?? '/proc'
  const text = await readText(io, root + '/meminfo')
  if (text === null) return { available: false, reason: 'cannot read ' + root + '/meminfo' }
  const values = new Map()
  for (const line of text.split('\n')) {
    const match = /^([A-Za-z_][A-Za-z0-9_()]*):\s+(\d+)(?:\s+(kB))?\s*$/.exec(line.trim())
    if (!match) continue
    const number = Number(match[2])
    if (!Number.isFinite(number)) continue
    // A value written without a unit (HugePages_Total: 0) is a count, not a
    // byte total: multiplying it by 1024 would invent 1024 bytes.
    values.set(match[1], match[3] === 'kB' ? number * 1024 : number)
  }
  const total = values.get('MemTotal') ?? 0
  if (!(total > 0)) return { available: false, reason: 'meminfo has no MemTotal line' }
  const free = values.get('MemFree') ?? 0
  const buffers = values.get('Buffers') ?? 0
  const cached = (values.get('Cached') ?? 0) + (values.get('SReclaimable') ?? 0)
  const reported = values.get('MemAvailable')
  // MemAvailable arrived in 3.14. An older kernel does not publish it, so the
  // free+buffers+cached sum stands in and the answer says it is an estimate
  // instead of reporting a used figure that counts the page cache as used.
  const estimated = reported === undefined
  const available = estimated ? Math.max(0, free + buffers + cached) : reported
  const used = Math.max(0, total - available)
  const swapTotal = values.get('SwapTotal') ?? 0
  const swapFree = values.get('SwapFree') ?? 0
  return {
    available: true,
    totalBytes: total,
    freeBytes: free,
    availableBytes: available,
    usedBytes: used,
    buffersBytes: buffers,
    cachedBytes: cached,
    swapTotalBytes: swapTotal,
    swapFreeBytes: swapFree,
    swapUsedBytes: Math.max(0, swapTotal - swapFree),
    usedPercent: round1((used / total) * 100),
    estimated,
  }
}

/**
 * Read every thermal zone, hottest first.
 * @param {{ readFile: Function, readdir: Function }} io
 * @param {{ root?: string }} [options]
 */
export async function readThermal(io = nodeIo(), options = {}) {
  const root = options.root ?? '/sys/class/thermal'
  const names = await listDirectory(io, root)
  if (names === null) return { available: false, reason: 'no thermal zone is readable at ' + root, count: 0, zones: [] }
  const zones = []
  for (const name of names.filter((entry) => /^thermal_zone\d+$/.test(entry)).sort()) {
    const dir = root + '/' + name
    const type = ((await readText(io, dir + '/type')) ?? '').trim() || null
    const raw = parseNumber(await readText(io, dir + '/temp'))
    if (raw === null) continue
    // Every kernel driver reports millidegrees, but an emulated sensor on this
    // machine reports whole degrees. A raw value above 1000 is millidegrees,
    // which is the one rule here, and raw is returned so a caller can check it
    // rather than trust a conversion it cannot see.
    const celsius = raw > 1000 ? raw / 1000 : raw
    zones.push({ name, type, celsius: round1(celsius), raw })
  }
  if (zones.length === 0) return { available: false, reason: 'no thermal zone reported a temperature', count: 0, zones: [] }
  zones.sort((left, right) => (right.celsius ?? -Infinity) - (left.celsius ?? -Infinity))
  return { available: true, count: zones.length, hottest: zones[0], zones }
}

/**
 * Read filesystem usage.
 * @param {{ statfs: Function }} io
 * @param {{ path?: string }} [options]
 */
export async function readDisk(io = nodeIo(), options = {}) {
  const path = options.path ?? '/'
  let stats
  try {
    stats = await io.statfs(path)
  } catch {
    return { available: false, path, reason: 'cannot statfs ' + path }
  }
  const bsize = Number(stats?.bsize) || 0
  const blocks = Number(stats?.blocks) || 0
  const bfree = Number(stats?.bfree) || 0
  const bavail = Number(stats?.bavail) || 0
  const totalBytes = blocks * bsize
  if (!(totalBytes > 0)) return { available: false, path, reason: 'statfs reported no blocks for ' + path }
  const freeBytes = bfree * bsize
  const availableBytes = bavail * bsize
  // used is what the filesystem holds, and availableBytes is what a new file
  // can take: the reserved blocks belong to neither, so the percentage is
  // taken against the space a user can actually fill.
  const usedBytes = Math.max(0, totalBytes - freeBytes)
  return {
    available: true,
    path,
    totalBytes,
    freeBytes,
    availableBytes,
    usedBytes,
    usedPercent: round1((Math.max(0, totalBytes - availableBytes) / totalBytes) * 100),
  }
}

/**
 * Read uptime and the boot time.
 * @param {{ readFile: Function }} io
 * @param {{ root?: string }} [options]
 */
export async function readUptime(io = nodeIo(), options = {}) {
  const root = options.root ?? '/proc'
  const uptimeText = await readText(io, root + '/uptime')
  if (uptimeText === null) return { available: false, reason: 'cannot read ' + root + '/uptime' }
  const parts = uptimeText.trim().split(/\s+/)
  const seconds = parseNumber(parts[0])
  const idle = parseNumber(parts[1])
  const statText = await readText(io, root + '/stat')
  let bootTime = null
  if (statText !== null) {
    const match = /^btime\s+(\d+)\s*$/m.exec(statText)
    if (match) {
      const epoch = Number(match[1])
      if (Number.isFinite(epoch) && epoch > 0) bootTime = new Date(epoch * 1000).toISOString()
    }
  }
  return {
    available: seconds !== null,
    ...(seconds === null ? { reason: 'uptime is not a number' } : {}),
    uptimeSeconds: seconds,
    uptimeMs: seconds === null ? null : seconds * 1000,
    idleSeconds: idle,
    bootTime,
  }
}

/** One chunk of entries, read in parallel. */
async function mapLimit(items, limit, worker) {
  const out = new Array(items.length)
  let index = 0
  const run = async () => {
    while (index < items.length) {
      const at = index
      index += 1
      out[at] = await worker(items[at], at)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run))
  return out
}

/**
 * Read one process's stat line.
 * @param {string} text
 */
export function parseStat(text) {
  if (typeof text !== 'string' || text === '') return null
  const open = text.indexOf('(')
  const close = text.lastIndexOf(')')
  if (open <= 0 || close <= open) return null
  // comm may hold a space or a parenthesis (a Java thread names itself
  // "main (Thread-1)"), so the name is taken between the first "(" and the
  // LAST ")"; splitting on whitespace misread every such process.
  const name = text.slice(open + 1, close)
  const fields = text.slice(close + 1).trim().split(/\s+/)
  const rssPages = Number(fields[21])
  return {
    name,
    state: fields[0] ?? null,
    rssKb: Number.isFinite(rssPages) ? Math.round((rssPages * 4096) / 1024) : null,
  }
}

/**
 * Read the running processes, heaviest resident memory first.
 * @param {{ readFile: Function, readdir: Function }} io
 * @param {{ root?: string, limit?: number, filter?: string }} [options]
 */
export async function readProcesses(io = nodeIo(), options = {}) {
  const root = options.root ?? '/proc'
  const limit = bounded(options.limit, 50, 1, 500)
  const filter = typeof options.filter === 'string' && options.filter !== '' ? options.filter.toLowerCase() : null
  const names = await listDirectory(io, root)
  if (names === null) return { available: false, reason: 'cannot read ' + root, count: 0, processes: [] }
  const pids = names.filter((entry) => /^\d+$/.test(entry))
  // Only the stat line is read for every process: reading comm and cmdline for
  // 500 processes tripled the cost of a read that most callers use to answer
  // "what is heavy right now".
  const scanned = await mapLimit(pids, 64, async (pid) => {
    const text = await readText(io, root + '/' + pid + '/stat')
    if (text === null) return null
    const parsed = parseStat(text)
    return parsed === null ? null : { pid: Number(pid), ...parsed }
  })
  const alive = scanned.filter((entry) => entry !== null && (entry.rssKb === null || entry.rssKb >= 0))
  if (filter !== null) {
    // A filter is answered against the command line too, because "which chrome"
    // has to match a browser whose comm is only "chrome" on some builds.
    const named = await mapLimit(alive, 64, async (entry) => {
      const comm = await readText(io, root + '/' + entry.pid + '/comm')
      const raw = await readText(io, root + '/' + entry.pid + '/cmdline')
      const cmd = raw === null ? null : raw.split('\u0000').filter(Boolean).join(' ')
      const haystack = (comm ?? entry.name ?? '') + ' ' + (cmd ?? '')
      return haystack.toLowerCase().includes(filter) ? { ...entry, cmd } : null
    })
    const kept = named.filter((entry) => entry !== null)
    kept.sort((left, right) => (right.rssKb ?? 0) - (left.rssKb ?? 0) || left.pid - right.pid)
    const top = kept.slice(0, limit)
    return { available: true, count: top.length, total: kept.length, limit, filter, processes: top }
  }
  alive.sort((left, right) => (right.rssKb ?? 0) - (left.rssKb ?? 0) || left.pid - right.pid)
  const top = alive.slice(0, limit)
  const detailed = await mapLimit(top, 64, async (entry) => {
    const comm = ((await readText(io, root + '/' + entry.pid + '/comm')) ?? '').trim()
    const raw = await readText(io, root + '/' + entry.pid + '/cmdline')
    const cmd = raw === null ? null : raw.split('\u0000').filter(Boolean).join(' ')
    return { ...entry, name: comm !== '' ? comm : entry.name, cmd }
  })
  return { available: true, count: detailed.length, total: alive.length, limit, filter: null, processes: detailed }
}

/**
 * Report which readings this machine can answer.
 * @param {{ readFile: Function, readdir: Function, statfs: Function }} io
 * @param {{ roots?: { powerSupply?: string, proc?: string, thermal?: string } }} [options]
 */
export async function probe(io = nodeIo(), options = {}) {
  const roots = options.roots ?? {}
  const proc = roots.proc ?? '/proc'
  const powerSupply = roots.powerSupply ?? '/sys/class/power_supply'
  const thermal = roots.thermal ?? '/sys/class/thermal'
  const battery = await readBattery(io, { root: powerSupply })
  const memory = await readMemory(io, { root: proc })
  const load = await readLoad(io, { root: proc })
  const temperature = await readThermal(io, { root: thermal })
  const uptime = await readUptime(io, { root: proc })
  const disk = await readDisk(io, { path: '/' })
  const processes = await readProcesses(io, { root: proc, limit: 1 })
  const readings = { battery, load, memory, thermal: temperature, disk, uptime, processes }
  const available = []
  const unavailable = []
  for (const [name, reading] of Object.entries(readings)) {
    if (reading.available === true) available.push(name)
    else unavailable.push({ source: name, reason: reading.reason ?? 'not available' })
  }
  return { available, unavailable, roots: { proc, powerSupply, thermal } }
}
