#!/usr/bin/env node
/**
 * The physical input devices on this machine.
 *
 * A capture cannot be fed a real keypress without a person at the keyboard, so the
 * real-device check covers the paths a script can prove: the device list, the
 * capabilities, a capture that answers zero events (nobody touched it), and every
 * refusal. The matching path is proven by the unit tests with synthetic buffers,
 * because a script that could press a key would be pressing a key on someone's
 * desktop.
 *
 * Usage: node scripts/evdev-verify.mjs
 */
import { listInputDevices, captureEvents, deviceDir, readDeviceCaps, MAX_DURATION_MS } from '../lib/input/evdev.js'
import { keyCode, keyName } from '../lib/input/keymap.js'

const results = []
const check = (name, ok, detail) => {
  results.push({ name, ok: ok === true, detail: String(detail ?? '').slice(0, 200) })
  console.log((ok === true ? 'ok   ' : 'FAIL ') + name + (detail === undefined ? '' : '  ' + String(detail).slice(0, 180)))
}

async function refuses(name, body, wanted) {
  try {
    const value = await body()
    check(name, false, 'did not refuse: ' + JSON.stringify(value).slice(0, 120))
  } catch (error) {
    check(name, String(error?.code ?? error?.message ?? '').includes(wanted), String(error?.code ?? error?.message ?? ''))
  }
}

async function main() {
  const found = listInputDevices()
  if (found.available !== true) {
    console.log('skip: this machine reports no input device')
    process.exit(0)
  }
  check('the devices are listed', found.count >= 1, 'count=' + found.count)
  const names = found.devices.map((device) => String(device.name ?? ''))
  check('the keyboard is among them', names.some((name) => /keyboard/i.test(name)), names.find((name) => /keyboard/i.test(name)) ?? '(none)')
  check('a pointing device is among them', found.devices.some((device) => device.kind === 'mouse' || device.kind === 'touchpad'), found.devices.filter((d) => d.kind === 'mouse' || d.kind === 'touchpad').map((d) => d.kind).join(','))
  // A lid and an audio jack are both "a switch" at the kernel level and are not
  // the same device: the lid is its own kind and the jacks are another.
  check('the lid is its own kind', found.devices.some((device) => device.kind === 'lid'), found.devices.filter((d) => d.kind === 'lid').map((d) => d.name).join(','))
  check('the audio jacks are not lids', found.devices.every((device) => device.kind !== 'lid' || /lid/i.test(String(device.name))), found.devices.filter((d) => d.kind === 'jack').length + ' jack(s)')
  check('every device carries a node path', found.devices.every((device) => /^\/dev\/input\/event\d+$/.test(device.node)), '')
  check('every device names its kind', found.devices.every((device) => ['keyboard', 'mouse', 'touchpad', 'lid', 'tablet-mode', 'jack', 'switch', 'pointer', 'other'].includes(device.kind)), '')

  // The keyboard's capabilities are the proof the bitmap is expanded right: a
  // real keyboard reports the letter row, and reading the words the wrong way
  // named none of it.
  const keyboard = found.devices.find((device) => device.kind === 'keyboard')
  if (keyboard !== undefined) {
    const caps = readDeviceCaps(deviceDir(keyboard.node))
    check('the keyboard reports its key count', caps.keys.length > 60, 'keys=' + caps.keys.length)
    check('the letter A is in the bitmap', caps.keys.includes(30), 'has-A=' + caps.keys.includes(30))
    check('the letter Z is in the bitmap', caps.keys.includes(44), 'has-Z=' + caps.keys.includes(44))
    check('the key names are resolved', caps.keyNames.includes('KEY_A'), caps.keyNames.slice(0, 4).join(','))
  }
  const touchpad = found.devices.find((device) => device.kind === 'touchpad')
  if (touchpad !== undefined) {
    const caps = readDeviceCaps(deviceDir(touchpad.node))
    check('the touchpad reports absolute axes', caps.abs.length >= 2, 'abs=' + caps.abs.slice(0, 4).join(','))
  }

  // A capture RETURNS at its bound. The count is whatever the device really
  // published, and a person at the keyboard is a legal answer: asserting zero
  // failed the moment anything real happened (measured twice on this machine).
  const captured = await captureEvents({ node: keyboard?.node ?? 'event3', durationMs: 400 })
  check('a capture answers instead of hanging', captured.stopped === 'duration', 'stopped=' + captured.stopped)
  check('a capture reports a whole number of events', Number.isFinite(captured.count) && captured.count >= 0, 'count=' + captured.count)
  check(
    'every captured event is readable',
    captured.events.every((event) => typeof event.type === 'string' && event.type.length > 0 && Number.isFinite(event.code)),
    captured.count === 0 ? 'nothing was published while it ran' : JSON.stringify(captured.events[0]).slice(0, 120),
  )

  // A key filter only narrows KEY events, and a filter for a key nobody pressed
  // returns at its bound with no match.
  const filtered = await captureEvents({ node: keyboard?.node ?? 'event3', keys: ['KEY_F24'], durationMs: 300 })
  check('a key filter still returns at its bound', filtered.stopped === 'duration', 'stopped=' + filtered.stopped)
  check(
    'a filtered read keeps only the named key',
    filtered.events.every((event) => event.type !== 'key' || event.code === 0x51),
    'F24 is code 0x51; kept ' + filtered.events.length + ' event(s)',
  )

  await refuses('an unknown key name refuses', () => captureEvents({ node: 'event3', keys: ['KEY_NOPE'], durationMs: 100 }), 'INVALID_ARGUMENT')
  await refuses('a device that does not exist refuses', () => captureEvents({ node: 'event999', durationMs: 100 }), 'EVDEV_UNAVAILABLE')
  check('the duration ceiling is a real bound', MAX_DURATION_MS === 300000, String(MAX_DURATION_MS))
  check('a key name round trips', keyName(keyCode('KEY_F12')) === 'KEY_F12', keyName(keyCode('KEY_F12')))

  const failed = results.filter((entry) => entry.ok !== true)
  console.log('')
  console.log(results.length + ' checks, ' + (results.length - failed.length) + ' passed, ' + failed.length + ' failed')
  if (failed.length > 0) for (const entry of failed) console.log('  failed: ' + entry.name + '  ' + entry.detail)
  process.exit(failed.length === 0 ? 0 : 1)
}

await main()
