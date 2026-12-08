/**
 * The event decoder, the bitmap expansion and the key table.
 *
 * The fixtures are built byte by byte against `struct input_event` on this ABI
 * (a 64-bit timeval then three 16-bit fields), and the bitmap fixture is the
 * real output this machine answers: the words are read right to left, and
 * reading them left to right named every key wrong.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import {
  captureEvents,
  classify,
  describeEvent,
  deviceDir,
  deviceNode,
  EV_ABS,
  EV_KEY,
  EV_REL,
  EV_SYN,
  EVENT_SIZE,
  filterEvents,
  listInputDevices,
  matchKeys,
  parseBitmap,
  parseEvents,
  MAX_DURATION_MS,
  typeName,
} from '../lib/input/evdev.js'
import { keyCode, keyName, keyNames, KEY_NAMES } from '../lib/input/keymap.js'

/** One `input_event` as this ABI lays it out. */
function event(sec, usec, type, code, value) {
  const buffer = Buffer.alloc(EVENT_SIZE)
  buffer.writeBigUInt64LE(BigInt(sec), 0)
  buffer.writeBigUInt64LE(BigInt(usec), 8)
  buffer.writeUInt16LE(type, 16)
  buffer.writeUInt16LE(code, 18)
  buffer.writeInt32LE(value, 20)
  return buffer
}

test('an event buffer is decoded with its timestamp and value', () => {
  const chunk = Buffer.concat([
    event(1700000000, 123456, EV_KEY, 30, 1),
    event(1700000000, 124000, EV_KEY, 30, 0),
    event(1700000000, 124500, EV_SYN, 0, 0),
  ])
  const { events, rest } = parseEvents(chunk)
  assert.equal(events.length, 3)
  assert.equal(rest.length, 0)
  assert.deepEqual(events[0], { sec: 1700000000, usec: 123456, type: EV_KEY, code: 30, value: 1 })
  // The release is value 0, which is a different fact from the press.
  assert.equal(events[1].value, 0)
  assert.equal(events[2].type, EV_SYN)
})

test('a chunk that ends mid event keeps the tail', () => {
  const one = event(1, 2, EV_KEY, 30, 1)
  const two = event(1, 3, EV_KEY, 31, 1)
  const chunk = Buffer.concat([one, two])
  // Cut two bytes into the second event: the first decodes and the rest is kept.
  const cut = chunk.subarray(0, EVENT_SIZE + 2)
  const first = parseEvents(cut)
  assert.equal(first.events.length, 1)
  assert.equal(first.rest.length, 2)
  // The next chunk finishes it, and the event decodes whole.
  const second = parseEvents(chunk.subarray(EVENT_SIZE + 2), first.rest)
  assert.equal(second.events.length, 1)
  assert.equal(second.events[0].code, 31)
  assert.equal(second.rest.length, 0)
})

test('an empty or short buffer answers no events and no loss', () => {
  assert.deepEqual(parseEvents(Buffer.alloc(0)).events, [])
  const short = parseEvents(Buffer.alloc(10))
  assert.deepEqual(short.events, [])
  // Ten bytes are kept, not dropped: a chunk that arrives split must not lose the
  // event it was in the middle of.
  assert.equal(short.rest.length, 10)
})

test('a bitmap is read right to left', () => {
  // The real output of this machine's mouse: REL_X, REL_Y, REL_WHEEL, REL_HWHEEL.
  assert.deepEqual(parseBitmap('903'), [0, 1, 8, 11])
  // Two words: the LAST one is bits 0-63, so a bit in the FIRST word is code 64.
  assert.deepEqual(parseBitmap('1 0'), [64])
  assert.deepEqual(parseBitmap('0 1'), [0])
  assert.deepEqual(parseBitmap('1 1'), [0, 64])
  assert.deepEqual(parseBitmap(''), [])
  assert.deepEqual(parseBitmap(undefined), [])
})

test('the event types are named', () => {
  assert.equal(typeName(EV_SYN), 'syn')
  assert.equal(typeName(EV_KEY), 'key')
  assert.equal(typeName(EV_REL), 'rel')
  assert.equal(typeName(EV_ABS), 'abs')
  assert.equal(typeName(99), 'type-99')
})

test('a key event says press, repeat or release', () => {
  const pressed = describeEvent({ type: EV_KEY, code: 30, value: 1, sec: 1, usec: 2 })
  assert.equal(pressed.type, 'key')
  assert.equal(pressed.key, 'KEY_A')
  assert.equal(pressed.action, 'press')
  assert.equal(describeEvent({ type: EV_KEY, code: 30, value: 0, sec: 1, usec: 3 }).action, 'release')
  assert.equal(describeEvent({ type: EV_KEY, code: 30, value: 2, sec: 1, usec: 4 }).action, 'repeat')
  // A relative event names its axis, which is what a caller reads to know which
  // way the mouse moved.
  assert.equal(describeEvent({ type: EV_REL, code: 0, value: 5, sec: 1, usec: 5 }).axis, 'x')
  assert.equal(describeEvent({ type: EV_REL, code: 8, value: -1, sec: 1, usec: 6 }).axis, 'wheel')
})

test('a key name and its code round trip', () => {
  for (const name of ['KEY_A', 'KEY_Z', 'KEY_F1', 'KEY_F12', 'KEY_ENTER', 'KEY_SPACE', 'KEY_LEFTCTRL', 'KEY_UP', 'KEY_ESC']) {
    const code = keyCode(name)
    assert.equal(keyName(code), name, name + ' did not round trip')
  }
  assert.equal(keyCode('KEY_A'), 30)
  assert.equal(keyCode(30), 30)
  assert.equal(keyCode('30'), 30)
  // A code the table does not carry is still named by its number, because the key
  // still happened.
  assert.equal(keyName(250), 'KEY_250')
  assert.equal(keyCode('KEY_250'), 250)
  // A typo answers null so the caller sees it instead of a silent miss.
  assert.equal(keyCode('KEY_NOPE'), null)
  assert.equal(keyCode(''), null)
  assert.equal(keyCode(null), null)
  assert.ok(keyNames().length > 50)
  assert.equal(typeof KEY_NAMES, 'object')
})

test('events are filtered by kind and key', () => {
  const events = [
    { type: EV_KEY, code: 30, value: 1 },
    { type: EV_KEY, code: 31, value: 1 },
    { type: EV_REL, code: 0, value: 5 },
    { type: EV_SYN, code: 0, value: 0 },
  ]
  // A SYN packet is noise unless it was asked for.
  assert.equal(filterEvents(events).length, 3)
  assert.equal(filterEvents(events, { includeSyn: true }).length, 4)
  assert.equal(filterEvents(events, { kinds: ['key'] }).length, 2)
  assert.equal(filterEvents(events, { kinds: ['rel'] }).length, 1)
  // A key filter narrows the KEY events only: a relative event carries no key, so
  // dropping it would make a mouse capture answer nothing at all.
  assert.equal(filterEvents(events, { keys: [30] }).length, 2)
  assert.equal(filterEvents(events, { keys: [30], kinds: ['key'] }).length, 1)
  assert.equal(filterEvents(events, { kinds: ['all'] }).length, 3)
})

test('a hotkey matches on press and never on release', () => {
  const events = [
    { type: EV_KEY, code: 59, value: 0 },
    { type: EV_KEY, code: 59, value: 1 },
  ]
  // The release comes first here, and matching it would report the key after the
  // person let go.
  assert.deepEqual(matchKeys(events, [59]), { type: EV_KEY, code: 59, value: 1 })
  assert.equal(matchKeys(events, [60]), null)
  assert.equal(matchKeys([], [59]), null)
})

test('a device is classified from its capabilities', () => {
  // A touchpad reports absolute coordinates and a touch button.
  assert.equal(classify({ keys: [0x14a], abs: [0, 1], rel: [], sw: [] }), 'touchpad')
  assert.equal(classify({ keys: [0x110], abs: [], rel: [0, 1], sw: [] }), 'mouse')
  assert.equal(classify({ keys: [30, 31, 16], abs: [], rel: [], sw: [] }), 'keyboard')
  // A lid and an audio jack both report switches and no keys, and they are not
  // the same device: the lid is 0, the tablet-mode sensor is 1, and a jack is one
  // of the insert switches.
  assert.equal(classify({ keys: [], abs: [], rel: [], sw: [0] }), 'lid')
  assert.equal(classify({ keys: [], abs: [], rel: [], sw: [1] }), 'tablet-mode')
  assert.equal(classify({ keys: [], abs: [], rel: [], sw: [2] }), 'jack')
  assert.equal(classify({ keys: [], abs: [], rel: [], sw: [4] }), 'jack')
  assert.equal(classify({ keys: [], abs: [], rel: [], sw: [15] }), 'switch')
  assert.equal(classify({ keys: [], abs: [], rel: [0], sw: [] }), 'pointer')
  assert.equal(classify({ keys: [], abs: [], rel: [], sw: [] }), 'other')
  assert.equal(classify(null), 'other')
})

test('a device is named by index or node', () => {
  assert.equal(deviceNode(3), '/dev/input/event3')
  assert.equal(deviceNode('3'), '/dev/input/event3')
  assert.equal(deviceNode('event3'), '/dev/input/event3')
  assert.equal(deviceNode('/dev/input/event3'), '/dev/input/event3')
  assert.equal(deviceNode(''), null)
  assert.equal(deviceNode(undefined), null)
  assert.equal(deviceDir('/dev/input/event3'), '/sys/class/input/event3/device')
})

test('this machine lists its devices', () => {
  const found = listInputDevices()
  if (found.available !== true) {
    // A container has no input devices, which is an answer and not a failure.
    assert.equal(found.count, 0)
    return
  }
  assert.ok(found.count >= 1)
  for (const device of found.devices) {
    assert.match(device.node, /^\/dev\/input\/event\d+$/)
    assert.ok(['keyboard', 'mouse', 'touchpad', 'lid', 'tablet-mode', 'jack', 'switch', 'pointer', 'other'].includes(device.kind), device.kind)
  }
})

test('a capture returns at its bound whatever the device published', async () => {
  const found = listInputDevices()
  if (found.available !== true || existsSync('/dev/input/event3') === false) return
  // A capture RETURNS at its bound. The count is whatever the device published,
  // and a real key is a legal answer: asserting zero failed this test the moment
  // anything happened (measured count=2 on this machine while the suite ran). A
  // machine with nothing to read from is covered by the refusal test below.
  const captured = await captureEvents({ node: 'event3', durationMs: 200 })
  assert.equal(captured.stopped, 'duration')
  assert.ok(Number.isFinite(captured.count) && captured.count >= 0, 'count=' + captured.count)
  assert.equal(captured.events.length, captured.count)
  // Every event it reported is a shape a caller can use.
  for (const event of captured.events) {
    assert.equal(typeof event.type, 'string')
    assert.ok(event.type.length > 0)
    assert.ok(Number.isFinite(event.code))
    assert.ok(Number.isFinite(event.value))
    assert.ok(Number.isFinite(event.sec))
  }
  // No key was asked for, so there is no match to report.
  assert.equal(captured.matched, null)
})

test('a capture of a device that does not exist refuses', async () => {
  await assert.rejects(() => captureEvents({ node: 'event999', durationMs: 100 }), (error) => error.code === 'EVDEV_UNAVAILABLE')
  await assert.rejects(() => captureEvents({ node: 'event3', keys: ['KEY_NOPE'], durationMs: 100 }), (error) => error.code === 'INVALID_ARGUMENT')
  assert.equal(MAX_DURATION_MS, 300000)
})

test('an empty device name is refused, not turned into the keyboard', async () => {
  // "" is a caller that MEANT to name a device: falling back to event3 read the
  // keyboard when it asked for something else, and the answer looked right.
  await assert.rejects(() => captureEvents({ node: '', durationMs: 100 }), (error) => error.code === 'INVALID_ARGUMENT')
  // Omitting the node is the documented default, which still works.
  const found = listInputDevices()
  if (found.available !== true || existsSync('/dev/input/event3') === false) return
  const captured = await captureEvents({ durationMs: 100 })
  assert.equal(captured.node, '/dev/input/event3')
})

test('a negative duration or limit is refused, not clamped to one', async () => {
  // `-1` became 1 while `0` became the default 2000 (measured): two invalid
  // values were treated in two different ways.
  await assert.rejects(() => captureEvents({ node: 'event3', durationMs: -1 }), (error) => error.code === 'INVALID_ARGUMENT')
  await assert.rejects(() => captureEvents({ node: 'event3', durationMs: -1000 }), (error) => error.code === 'INVALID_ARGUMENT')
  await assert.rejects(() => captureEvents({ node: 'event3', durationMs: 100, limit: -1 }), (error) => error.code === 'INVALID_ARGUMENT')
  // Zero is the documented "unset", which takes the default.
  const found = listInputDevices()
  if (found.available !== true || existsSync('/dev/input/event3') === false) return
  const zero = await captureEvents({ node: 'event3', durationMs: 0 })
  assert.equal(zero.durationMs, 2000)
})
