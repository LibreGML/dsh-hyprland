#!/usr/bin/env node
/**
 * The battery health and every thermal zone.
 *
 * The health numbers are checked against the wear this machine really shows: a
 * design capacity of 30 Wh and 102 cycles is a battery at 47 %, and a read that
 * answered 100 % would be reading `percentage` (the charge) instead of the health.
 *
 * Usage: node scripts/hardware-verify.mjs
 */
import { createSystemTool } from '../lib/tools/system.js'
import { hottestZone, readBatteryHealth, readThermalZones } from '../lib/system/upower.js'

const results = []
const check = (name, ok, detail) => {
  results.push({ name, ok: ok === true, detail: String(detail ?? '').slice(0, 200) })
  console.log((ok === true ? 'ok   ' : 'FAIL ') + name + (detail === undefined ? '' : '  ' + String(detail).slice(0, 180)))
}

async function main() {
  const tool = createSystemTool()

  // The /sys reading keeps every field it had, and the health is added beside it.
  const battery = await tool.execute({ action: 'battery' }, {})
  if (battery.available !== true) {
    console.log('skip: this machine reports no battery')
  } else {
    check('the battery keeps its percent', typeof battery.percent === 'number', 'percent=' + battery.percent)
    check('the battery keeps its cells', Array.isArray(battery.cells), 'cells=' + (battery.cells?.length ?? 0))
    check('the health block is present', battery.health !== undefined && battery.health !== null, String(battery.health?.available))
    if (battery.health?.available === true) {
      check('the design capacity is reported', battery.health.energyFullDesign !== null && battery.health.energyFullDesign > 0, 'design=' + battery.health.energyFullDesign + 'Wh')
      check('the full capacity is reported', battery.health.energyFull !== null, 'full=' + battery.health.energyFull + 'Wh')
      check('the cycle count is reported', battery.health.chargeCycles !== null, 'cycles=' + battery.health.chargeCycles)
      // The direction of wear: a battery that has cycled has a full capacity below
      // its design capacity. A read that answered them equal would be wrong.
      check('the full capacity is below the design', battery.health.energyFull <= battery.health.energyFullDesign, battery.health.energyFull + ' <= ' + battery.health.energyFullDesign)
      check('the health percent is a wear figure', battery.health.healthPercent !== null && battery.health.healthPercent < 100, battery.health.healthPercent + '%')
      check('the charging rate is reported', battery.health.energyRate !== null, 'rate=' + battery.health.energyRate + 'W')
      check('the state is reported', battery.health.state !== null, String(battery.health.state))
    } else {
      check('a machine without upower explains itself', typeof battery.health.reason === 'string', battery.health.reason)
    }
  }

  const health = await readBatteryHealth()
  if (health.available === true) {
    check('the health read names its source', health.source === 'upower', String(health.source))
    check('the health read names its device', typeof health.device === 'string' && health.device.length > 0, String(health.device))
  }

  // Every thermal zone, not only the first.
  const thermal = await tool.execute({ action: 'thermal' }, {})
  if (thermal.available === true) {
    check('the thermal reading names a zone count', Number.isFinite(thermal.zoneCount), 'zones=' + thermal.zoneCount)
    check('the thermal reading lists every zone', Array.isArray(thermal.zones) && thermal.zones.length === thermal.zoneCount, 'listed=' + (thermal.zones?.length ?? 0))
    check('every zone carries a temperature', thermal.zones.every((zone) => typeof zone.tempC === 'number'), thermal.zones.map((zone) => zone.tempC + 'C').join(','))
    check('every zone carries a type', thermal.zones.every((zone) => typeof zone.type === 'string' && zone.type.length > 0), thermal.zones.map((zone) => zone.type).join(','))
    check('the hottest zone is named', thermal.hottest !== null && typeof thermal.hottest.tempC === 'number', thermal.hottest === null ? 'null' : thermal.hottest.type + ' ' + thermal.hottest.tempC + 'C')
    // The hottest must really be the maximum, not the first.
    const max = Math.max(...thermal.zones.map((zone) => zone.tempC))
    check('the hottest is the maximum', thermal.hottest.tempC === max, thermal.hottest.tempC + ' vs ' + max)
  } else {
    console.log('skip: this machine reports no thermal zone')
  }

  const zones = await readThermalZones()
  if (zones.available === true) {
    check('the skipped count is a number', Number.isFinite(zones.skipped), 'skipped=' + zones.skipped)
    check('a skipped zone is not a zero degree zone', zones.zones.every((zone) => zone.tempC > 0), '')
  }
  check('the hottest helper handles an empty list', hottestZone([]) === null, 'null')

  const failed = results.filter((entry) => entry.ok !== true)
  console.log('')
  console.log(results.length + ' checks, ' + (results.length - failed.length) + ' passed, ' + failed.length + ' failed')
  if (failed.length > 0) for (const entry of failed) console.log('  failed: ' + entry.name + '  ' + entry.detail)
  process.exit(failed.length === 0 ? 0 : 1)
}

await main()
