/**
 * The battery's health, which `/sys` cannot answer.
 *
 * `/sys/class/power_supply` carries the present charge and nothing about wear:
 * the design capacity, how many cycles the cells have taken and how fast they are
 * charging are UPower's to report. Measured on this machine: `energy-full-design`
 * 30 Wh against `energy-full` 14.14 Wh after 102 cycles, which is the 47 %
 * capacity a bare `/sys` read hides.
 *
 * Every read here is a DEGRADE: a machine without UPower, or one where it does
 * not answer in time, reports `available:false` with the reason and does not
 * throw. A battery reading is an answer about a machine, and a machine that
 * cannot answer is not a failure.
 * @module dsh-hyprland/system/upower
 */
import { spawn } from 'node:child_process'
import { Code, fail } from '../core/errors.js'
import { hasProgram } from '../core/dependency.js'

/** How long UPower gets to answer, in milliseconds. */
export const UPOwer_TIMEOUT_MS = 3000

/**
 * The fields one UPower battery line carries, as plain values.
 *
 * A value is a number with its unit stripped: `14.14 Wh`, `102`, `0 W` and
 * `47.1333 %` all become numbers, because a caller compares them.
 * @typedef {{ state: string|null, percentage: number|null, energyNow: number|null, energyFull: number|null, energyFullDesign: number|null, energyRate: number|null, chargeCycles: number|null, capacity: number|null, voltage: number|null, timeToEmpty: number|null, timeToFull: number|null, warningLevel: string|null, capacityLevel: string|null, vendor: string|null, model: string|null, serial: string|null }} BatteryHealth
 */

/** One numeric value out of a UPower line, unit stripped. */
function numeric(text) {
  if (text === undefined) return null
  const match = /-?\d+(?:\.\d+)?/.exec(String(text))
  if (match === null) return null
  const value = Number(match[0])
  return Number.isFinite(value) ? value : null
}

/** One string value out of a UPower line. */
function text(value) {
  if (value === undefined) return null
  const trimmed = String(value).trim()
  return trimmed === '' ? null : trimmed
}

/** One energy in Wh, or null when it cannot be one. */
function wh(text) {
  const value = numeric(text)
  if (value === null) return null
  return value < 0 ? null : value
}

/** One percentage, or null when it is outside 0-100. */
function percent(text) {
  const value = numeric(text)
  if (value === null) return null
  return value < 0 || value > 100 ? null : value
}

/**
 * Parse `upower -i <device>` into the fields a caller reads.
 *
 * The real output is `key: value` lines indented under a `battery` header, with
 * `time to empty` and `capacity` spelled out in words rather than one identifier.
 * @param {string} source
 * @returns {BatteryHealth}
 */
export function parseUpowerInfo(source) {
  const fields = {}
  for (const line of String(source ?? '').split('\n')) {
    const entry = /^\s*([a-z][a-z0-9 _-]*?):\s*(.*?)\s*$/i.exec(line)
    if (entry === null) continue
    // The key is normalised so "time to empty" and "charge-cycles" reach the same
    // lookup: UPower spells some keys with spaces and some with hyphens.
    const key = entry[1].toLowerCase().replace(/[\s-]+/g, '')
    if (fields[key] === undefined) fields[key] = entry[2]
  }
  const health = {
    state: text(fields.state),
    percentage: numeric(fields.percentage),
    energyNow: wh(fields.energy),
    energyFull: wh(fields.energyfull),
    // A negative capacity passed through and answered `energy-full: -30 Wh` as
    // -30, and the health it produced was -100 %: a battery cannot hold less
    // than nothing, so an impossible value is null and not a measurement.
    energyFullDesign: wh(fields.energyfulldesign),
    energyRate: numeric(fields.energyrate),
    chargeCycles: numeric(fields.chargecycles),
    // A capacity outside 0-100 % is not a percentage either.
    capacity: percent(fields.capacity),
    voltage: numeric(fields.voltage),
    timeToEmpty: numeric(fields.timetoempty),
    timeToFull: numeric(fields.timetofull),
    warningLevel: text(fields.warninglevel),
    capacityLevel: text(fields.capacitylevel),
    vendor: text(fields.vendor),
    model: text(fields.model),
    serial: text(fields.serial),
  }
  // The percentage of the ORIGINAL capacity, which is the number a caller reads to
  // know how worn the battery is: 14.14 / 30 is 47 %, and upower's own `capacity`
  // field says the same thing on this machine.
  health.healthPercent = health.energyFullDesign !== null && health.energyFullDesign > 0 && health.energyFull !== null ? Math.round((health.energyFull / health.energyFullDesign) * 1000) / 10 : health.capacity
  return health
}

/** Run one program with a hard deadline. */
function run(command, args, timeoutMs) {
  return new Promise((resolve) => {
    let child
    try {
      child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (error) {
      resolve({ ok: false, stdout: '', stderr: String(error?.message ?? error) })
      return
    }
    const out = []
    const err = []
    let settled = false
    const finish = (result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      finish({ ok: false, stdout: '', stderr: 'timeout' })
    }, timeoutMs)
    child.stdout.on('data', (chunk) => out.push(chunk))
    child.stderr.on('data', (chunk) => err.push(chunk))
    child.on('error', (error) => finish({ ok: false, stdout: '', stderr: String(error?.message ?? error) }))
    child.on('close', (code) => finish({ ok: code === 0, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') }))
  })
}

/**
 * The power devices UPower knows about.
 * @param {Record<string, string|undefined>} [env]
 * @param {{ timeoutMs?: number }} [options]
 */
export async function listPowerDevices(env = process.env, options = {}) {
  if (!(await hasProgram('upower', env))) {
    return { available: false, reason: 'upower is not installed', devices: [] }
  }
  const reply = await run('upower', ['-e'], Math.max(500, Number(options.timeoutMs) || UPOwer_TIMEOUT_MS))
  if (reply.ok !== true) {
    return { available: false, reason: 'upower did not answer: ' + String(reply.stderr ?? '').trim().slice(0, 200), devices: [] }
  }
  const devices = reply.stdout.split('\n').map((line) => line.trim()).filter(Boolean).map((path) => ({
    path,
    kind: /battery/i.test(path) ? 'battery' : /line_power|ac/i.test(path) ? 'mains' : 'other',
  }))
  return { available: devices.length > 0, devices }
}

/**
 * The health of the first battery.
 *
 * A machine without UPower, without a battery, or with a UPower that hangs
 * answers `available:false` and a reason. The caller keeps its `/sys` numbers and
 * adds this beside them.
 * @param {Record<string, string|undefined>} [env]
 * @param {{ timeoutMs?: number, device?: string }} [options]
 */
export async function readBatteryHealth(env = process.env, options = {}) {
  if (!(await hasProgram('upower', env))) {
    return { available: false, reason: 'upower is not installed', source: 'none' }
  }
  const timeoutMs = Math.max(500, Number(options.timeoutMs) || UPOwer_TIMEOUT_MS)
  let device = typeof options.device === 'string' && options.device !== '' ? options.device : null
  if (device === null) {
    const listed = await listPowerDevices(env, { timeoutMs })
    if (listed.available !== true) return { available: false, reason: listed.reason ?? 'upower listed no device', source: 'upower' }
    const battery = listed.devices.find((entry) => entry.kind === 'battery')
    if (battery === undefined) return { available: false, reason: 'this machine reports no battery', source: 'upower' }
    device = battery.path
  }
  const reply = await run('upower', ['-i', device], timeoutMs)
  if (reply.ok !== true) {
    return { available: false, reason: 'upower -i ' + device + ' did not answer: ' + String(reply.stderr ?? '').trim().slice(0, 200), source: 'upower', device }
  }
  const parsed = parseUpowerInfo(reply.stdout)
  // A battery line with no state and no energy is not a battery: an answer of
  // nulls is worse than a reason.
  if (parsed.state === null && parsed.energyNow === null && parsed.energyFull === null) {
    return { available: false, reason: 'upower answered no battery fields for ' + device, source: 'upower', device }
  }
  return { available: true, source: 'upower', device, ...parsed }
}

/**
 * Every thermal zone, with its temperature in Celsius.
 *
 * The kernel reports millidegrees, and a zone whose `temp` cannot be read is
 * SKIPPED and counted: a machine with one broken sensor still has the others.
 * @param {{ readFile?: (path: string) => Promise<string>, root?: string, list?: () => Promise<string[]> }} [io]
 * @param {{ root?: string }} [options]
 */
export async function readThermalZones(io = {}, options = {}) {
  const root = options.root ?? '/sys/class/thermal'
  const readFile = io.readFile ?? (async (path) => {
    const { readFile: fsReadFile } = await import('node:fs/promises')
    return fsReadFile(path, 'utf8')
  })
  const list = io.list ?? (async () => {
    const { readdir } = await import('node:fs/promises')
    return readdir(root)
  })
  let names = []
  try {
    names = await list()
  } catch {
    return { available: false, count: 0, zones: [], skipped: 0, reason: 'no ' + root + ' is readable' }
  }
  const targets = names.filter((name) => /^thermal_zone\d+$/.test(name)).sort((a, b) => Number(a.replace('thermal_zone', '')) - Number(b.replace('thermal_zone', '')))
  const zones = []
  let skipped = 0
  for (const name of targets) {
    let raw = null
    let type = null
    try {
      raw = (await readFile(root + '/' + name + '/temp')).trim()
    } catch {
      skipped += 1
      continue
    }
    try {
      type = (await readFile(root + '/' + name + '/type')).trim()
    } catch {
      type = null
    }
    const milli = Number(raw)
    if (!Number.isFinite(milli)) {
      skipped += 1
      continue
    }
    zones.push({ name, type, tempC: Math.round((milli / 1000) * 100) / 100, tempMilli: milli })
  }
  return { available: zones.length > 0, count: zones.length, zones, skipped }
}

/** The hottest zone, which is the one a caller watches. */
export function hottestZone(zones) {
  const list = Array.isArray(zones) ? zones : []
  if (list.length === 0) return null
  return list.reduce((hot, zone) => (zone.tempC > hot.tempC ? zone : hot), list[0])
}

/** Fail with a stable code, kept for a caller that adds its own checks. */
export function upowerUnavailable(reason) {
  fail(Code.NOT_SUPPORTED, 'upower is required for a battery health read: ' + String(reason ?? 'not available'))
}
