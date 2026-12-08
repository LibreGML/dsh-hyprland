/**
 * The UPower parser and the thermal walk.
 *
 * The fixture is the real `upower -i` output this machine answers, because the
 * keys it writes are not uniform: `charge-cycles` has a hyphen, `time to empty`
 * has spaces, and a parser that assumed one spelling lost half the fields.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { hottestZone, parseUpowerInfo, readBatteryHealth, readThermalZones } from '../lib/system/upower.js'

/** The shape `upower -i` answers, cut to the fields that matter. */
const INFO = `  native-path:          BAT0
  vendor:               SMP
  model:                L16M2PB1
  serial:               5973
  power supply:         yes
  updated:              Tue 08 Dec 2026 11:55:33 AM CST (21 seconds ago)
  has history:          yes
  has statistics:       yes
  battery
    present:             yes
    rechargeable:        yes
    state:               fully-charged
    warning-level:       none
    energy:              14.14 Wh
    energy-empty:        0 Wh
    energy-full:         14.14 Wh
    energy-full-design:  30 Wh
    voltage-min-design:  7.5 V
    capacity-level:      Full
    energy-rate:         0 W
    voltage:             8.317 V
    charge-cycles:       102
    percentage:          100%
    capacity:            47.1333%
    technology:          lithium-ion
    icon-name:          'battery-full-charged-symbolic'
`

test('a battery line is parsed with its units stripped', () => {
  const health = parseUpowerInfo(INFO)
  assert.equal(health.state, 'fully-charged')
  assert.equal(health.percentage, 100)
  // A unit is stripped: "14.14 Wh" is 14.14, "0 W" is 0, "100%" is 100.
  assert.equal(health.energyNow, 14.14)
  assert.equal(health.energyFull, 14.14)
  assert.equal(health.energyFullDesign, 30)
  assert.equal(health.energyRate, 0)
  assert.equal(health.voltage, 8.317)
  assert.equal(health.chargeCycles, 102)
  assert.equal(health.capacity, 47.1333)
  // A key with a hyphen is reached by its normalised name.
  assert.equal(health.capacityLevel, 'Full')
  assert.equal(health.warningLevel, 'none')
  assert.equal(health.vendor, 'SMP')
  assert.equal(health.model, 'L16M2PB1')
  assert.equal(health.serial, '5973')
  // A time that was not reported is null and not 0: 0 minutes means "now".
  assert.equal(health.timeToEmpty, null)
  assert.equal(health.timeToFull, null)
})

test('the health percent is the full capacity against the design', () => {
  const health = parseUpowerInfo(INFO)
  // 14.14 / 30 is 47.1 %, which is what a caller reads to know the battery is worn.
  assert.equal(health.healthPercent, 47.1)
  // A machine with no design capacity falls back to upower's own capacity.
  const fallback = parseUpowerInfo(INFO.replace('    energy-full-design:  30 Wh\n', ''))
  assert.equal(fallback.energyFullDesign, null)
  assert.equal(fallback.healthPercent, 47.1333)
})

test('an empty or unrelated answer parses to nulls, not to zeros', () => {
  const empty = parseUpowerInfo('')
  assert.equal(empty.state, null)
  assert.equal(empty.energyNow, null)
  assert.equal(empty.percentage, null)
  assert.equal(empty.healthPercent, null)
  // A line that is not key: value is skipped.
  assert.equal(parseUpowerInfo('not a battery line at all').state, null)
})

test('a time in words is read', () => {
  const health = parseUpowerInfo(INFO.replace('    charge-cycles:       102', '    charge-cycles:       102\n    time to empty:       1.5 hours'))
  assert.equal(health.timeToEmpty, 1.5)
})

test('the thermal walk reads every zone and skips one that fails', async () => {
  const files = {
    '/sys/class/thermal/thermal_zone0/temp': '47000\n',
    '/sys/class/thermal/thermal_zone0/type': 'pch_cannonlake\n',
    '/sys/class/thermal/thermal_zone1/type': 'INT3400 Thermal\n',
    '/sys/class/thermal/thermal_zone2/temp': '45050\n',
    '/sys/class/thermal/thermal_zone2/type': 'B0D4\n',
  }
  const io = {
    async list() {
      return ['thermal_zone0', 'thermal_zone1', 'thermal_zone2', 'cooling_device0']
    },
    async readFile(path) {
      if (files[path] === undefined) throw new Error('ENOENT')
      return files[path]
    },
  }
  const result = await readThermalZones(io)
  // A zone whose temp cannot be read is skipped and counted, not turned into 0 C.
  assert.equal(result.count, 2)
  assert.equal(result.skipped, 1)
  assert.equal(result.available, true)
  // Millidegrees become Celsius with two places.
  assert.equal(result.zones[0].tempC, 47)
  assert.equal(result.zones[0].type, 'pch_cannonlake')
  assert.equal(result.zones[1].tempC, 45.05)
})

test('a machine with no thermal zone answers unavailable', async () => {
  const missing = await readThermalZones({ async list() { throw new Error('ENOENT') } })
  assert.equal(missing.available, false)
  assert.equal(missing.count, 0)
  assert.deepEqual(missing.zones, [])
  const empty = await readThermalZones({ async list() { return [] } })
  assert.equal(empty.available, false)
})

test('the hottest zone is the one a caller watches', () => {
  const zones = [{ name: 'a', type: 'x', tempC: 40 }, { name: 'b', type: 'y', tempC: 61 }, { name: 'c', type: 'z', tempC: 55 }]
  assert.equal(hottestZone(zones).name, 'b')
  assert.equal(hottestZone([]), null)
  assert.equal(hottestZone(undefined), null)
})

test('a machine without upower degrades instead of failing', async () => {
  // The read is an answer about a machine: a machine that cannot answer reports
  // why and keeps the /sys numbers beside it.
  const health = await readBatteryHealth({ PATH: '/nonexistent' })
  assert.equal(health.available, false)
  assert.ok(typeof health.reason === 'string')
  assert.equal(health.source, 'none')
})

test('an impossible capacity is null, not a negative measurement', () => {
  // `energy-full: -30 Wh` passed through and produced a health of -100 %: a
  // battery cannot hold less than nothing.
  const negative = parseUpowerInfo('energy-full: -30 Wh\nenergy-full-design: 30 Wh')
  assert.equal(negative.energyFull, null)
  assert.equal(negative.healthPercent, null)
  assert.equal(parseUpowerInfo('energy: -5 Wh').energyNow, null)
  // A capacity outside 0-100 % is not a percentage either.
  assert.equal(parseUpowerInfo('capacity: 150%').capacity, null)
  assert.equal(parseUpowerInfo('capacity: -1%').capacity, null)
  // The real values still pass.
  assert.equal(parseUpowerInfo('capacity: 47.13%').capacity, 47.13)
  assert.equal(parseUpowerInfo('charge-cycles: 102').chargeCycles, 102)
})
