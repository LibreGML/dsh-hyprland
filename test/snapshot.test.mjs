/**
 * The snapshot model: identity, difference and validation.
 *
 * The cases pin the decisions that are easy to get wrong and expensive to get
 * wrong: a window that survives a restart by its stable id but not its address,
 * an ambiguous match that must not fall through to a looser tier, a tiled window
 * whose pixel origin is not its own, and a closed window that must not stop the
 * others from being placed.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { captureState, diff, matchWindow, SNAPSHOT_VERSION, validateSnapshot } from '../lib/desktop/snapshot.js'

/** One normalized window, as the service reports it. */
function window(overrides = {}) {
  return {
    address: '0x1',
    stableId: 1,
    pid: 100,
    class: 'kitty',
    initialClass: 'kitty',
    title: 'shell',
    at: { x: 0, y: 0 },
    size: { w: 800, h: 600 },
    workspace: { name: '1' },
    monitor: 'eDP-1',
    floating: false,
    pinned: false,
    fullscreen: { mode: 0 },
    tags: [],
    mapped: true,
    visible: true,
    ...overrides,
  }
}

test('a capture is a complete document that survives a JSON round trip', () => {
  const snapshot = captureState([window(), window({ address: '0x2', stableId: 2, class: 'firefox' })], {
    at: '2026-12-05T12:00:00.000Z',
    monitors: [{ name: 'eDP-1', focused: true, box: { x: 0, y: 0, w: 1920, h: 1080 } }],
  })
  assert.equal(snapshot.version, SNAPSHOT_VERSION)
  assert.equal(snapshot.at, '2026-12-05T12:00:00.000Z')
  assert.equal(snapshot.windows.length, 2)
  assert.equal(snapshot.monitors.length, 1)
  const parsed = JSON.parse(JSON.stringify(snapshot))
  assert.deepEqual(parsed, snapshot)
  for (const entry of snapshot.windows) {
    for (const key of ['stableId', 'address', 'pid', 'class', 'title', 'workspace', 'monitor', 'floating', 'pinned', 'fullscreen', 'at', 'size']) {
      assert.ok(key in entry, 'the entry has no ' + key)
    }
  }
})

test('a capture is byte-identical whatever order the compositor lists the windows', () => {
  const first = captureState([window({ address: '0x1' }), window({ address: '0x2', stableId: 2 })], { at: '2026-12-05T12:00:00.000Z' })
  const second = captureState([window({ address: '0x2', stableId: 2 }), window({ address: '0x1' })], { at: '2026-12-05T12:00:00.000Z' })
  assert.equal(JSON.stringify(first), JSON.stringify(second))
  // And the diff of two captures of one desktop is empty: an order-dependent
  // file made every window look moved.
  assert.equal(diff(first, [window({ address: '0x1' }), window({ address: '0x2', stableId: 2 })]).changes.length, 0)
})

test('a window without an address is not part of a snapshot', () => {
  const snapshot = captureState([window({ address: undefined }), window({ address: '0x2', stableId: 2 })])
  assert.equal(snapshot.windows.length, 1)
  assert.equal(snapshot.windows[0].address, '0x2')
  // An unmapped window cannot be acted on either: it is skipped, not stored
  // as an entry nothing can ever match.
  const unmapped = captureState([window({ address: '0x3', mapped: false })])
  assert.equal(unmapped.windows.length, 0)
})

test('a window on a special workspace is kept', () => {
  // A window moved to special:magic is still a window: dropping it made a
  // restore close nothing and report success.
  const snapshot = captureState([window({ workspace: { name: 'special:magic' }, visible: false })])
  assert.equal(snapshot.windows.length, 1)
  assert.equal(snapshot.windows[0].workspace, 'special:magic')
})

test('a stable id matches a window whose address changed', () => {
  // A restart gives the same window a new address and the same stable id: a
  // matcher that only knew addresses reported every window as missing.
  const entry = { stableId: 7, address: '0xdead', pid: 100, class: 'kitty', title: 'shell' }
  const match = matchWindow(entry, [window({ stableId: 7, address: '0xbeef' })])
  assert.equal(match.by, 'stableId')
  assert.equal(match.window.address, '0xbeef')
})

test('an address matches when the stable id is gone', () => {
  const entry = { stableId: null, address: '0x2', pid: null, class: null, title: null }
  const match = matchWindow(entry, [window({ address: '0x2' })])
  assert.equal(match.by, 'address')
})

test('a pid and a class match a window whose address and stable id changed', () => {
  const entry = { stableId: null, address: null, pid: 100, class: 'kitty', title: null }
  const match = matchWindow(entry, [window({ pid: 100, class: 'kitty' }), window({ pid: 101, class: 'kitty', address: '0x9', stableId: 9 })])
  assert.equal(match.by, 'pid')
  assert.equal(match.window.pid, 100)
})

test('a class and a title are the last resort', () => {
  const entry = { stableId: null, address: null, pid: null, class: 'kitty', title: 'shell' }
  const match = matchWindow(entry, [window({ pid: 7, address: '0x7', stableId: 8 })])
  assert.equal(match.by, 'class')
})

test('two windows at one tier are reported, not picked by luck', () => {
  // Two terminals share a class and a title. Falling through to the looser
  // tier would have moved whichever of them came first, which is the bug this
  // reports instead.
  const entry = { stableId: null, address: null, pid: 100, class: 'kitty', title: 'shell' }
  const match = matchWindow(entry, [
    window({ pid: 100, address: '0x1', stableId: 1 }),
    window({ pid: 100, address: '0x2', stableId: 2 }),
  ])
  assert.equal(match.ambiguous, true)
  assert.equal(match.by, 'pid')
  assert.equal(match.candidates.length, 2)
  assert.deepEqual(match.candidates.map((entry) => entry.address).sort(), ['0x1', '0x2'])
})

test('no tier matching a window is reported as missing', () => {
  const match = matchWindow({ stableId: 1, address: '0x1', pid: 1, class: 'a', title: 'a' }, [window({ stableId: 5, address: '0x5', pid: 5, class: 'b', title: 'b' })])
  assert.equal(match.missing, true)
})

test('an unchanged desktop is unchanged', () => {
  const windows = [window()]
  const plan = diff(captureState(windows), windows)
  assert.equal(plan.changes.length, 0)
  assert.equal(plan.unchanged.length, 1)
  assert.equal(plan.missing.length, 0)
  assert.equal(plan.ambiguous.length, 0)
  assert.equal(plan.checked, 1)
})

test('a window on another workspace is planned as a move, not as a second move', () => {
  const snapshot = captureState([window({ workspace: { name: '1' } })])
  const plan = diff(snapshot, [window({ workspace: { name: '3' } })])
  assert.equal(plan.changes.length, 1)
  const changes = plan.changes[0].changes
  assert.deepEqual(changes.map((change) => change.action), ['workspace'])
  assert.equal(changes[0].to, '1')
  assert.equal(changes[0].from, '3')
})

test('a window on another monitor is planned as a monitor move', () => {
  const snapshot = captureState([window({ monitor: 'DP-1' })])
  const plan = diff(snapshot, [window({ monitor: 'eDP-1' })])
  assert.deepEqual(plan.changes[0].changes.map((change) => change.action), ['monitor'])
  assert.equal(plan.changes[0].changes[0].to, 'DP-1')
})

test('a floating state and a pin are planned separately', () => {
  const snapshot = captureState([window({ floating: true, pinned: true })])
  const plan = diff(snapshot, [window({ floating: false, pinned: false })])
  assert.deepEqual(plan.changes[0].changes.map((change) => change.action).sort(), ['float', 'pin'])
})

test('a fullscreen mode is planned from its number', () => {
  const snapshot = captureState([window({ fullscreen: { mode: 2 } })])
  const plan = diff(snapshot, [window({ fullscreen: { mode: 0 } })])
  assert.deepEqual(plan.changes[0].changes.map((change) => change.action), ['fullscreen'])
  assert.equal(plan.changes[0].changes[0].to, 2)
})

test('a floating window that moved is planned at its old position', () => {
  const snapshot = captureState([window({ floating: true, at: { x: 100, y: 200 } })])
  const plan = diff(snapshot, [window({ floating: true, at: { x: 400, y: 500 } })])
  const change = plan.changes[0].changes[0]
  assert.equal(change.action, 'position')
  assert.deepEqual(change.to, { x: 100, y: 200 })
})

test('a tiled window that moved is not planned by coordinate', () => {
  // A tiled window's origin belongs to the layout: moving it by coordinates
  // is refused by Hyprland, so a snapshot does not plan one.
  const snapshot = captureState([window({ floating: false, at: { x: 100, y: 200 } })])
  const plan = diff(snapshot, [window({ floating: false, at: { x: 400, y: 500 } })])
  assert.equal(plan.changes.length, 0)
  assert.equal(plan.unchanged.length, 1)
})

test('a closed window is missing and the rest are still planned', () => {
  const snapshot = captureState([
    window({ address: '0x1', stableId: 1 }),
    window({ address: '0x2', stableId: 2, class: 'firefox', floating: true }),
  ])
  const plan = diff(snapshot, [window({ address: '0x2', stableId: 2, class: 'firefox', floating: false })])
  assert.equal(plan.missing.length, 1)
  assert.equal(plan.missing[0].address, '0x1')
  assert.equal(plan.changes.length, 1)
  assert.equal(plan.changes[0].changes[0].action, 'float')
})

test('an ambiguous entry is reported with its candidates', () => {
  const snapshot = {
    version: SNAPSHOT_VERSION,
    at: '2026-12-05T12:00:00.000Z',
    windows: [{ stableId: null, address: null, pid: 100, class: 'kitty', title: 'shell', workspace: '1', monitor: null, floating: false, pinned: false, fullscreen: 0, at: { x: 0, y: 0 } }],
  }
  const plan = diff(snapshot, [window({ pid: 100, address: '0x1' }), window({ pid: 100, address: '0x2' })])
  assert.equal(plan.ambiguous.length, 1)
  assert.equal(plan.ambiguous[0].candidates.length, 2)
  assert.equal(plan.changes.length, 0)
})

test('every plan is JSON and carries no NaN', () => {
  const snapshot = captureState([window({ at: { x: Number.NaN }, size: { w: Number.POSITIVE_INFINITY } })])
  const plan = diff(snapshot, [window()])
  const text = JSON.stringify(plan)
  assert.equal(text.includes('NaN'), false)
  assert.equal(text.includes('Infinity'), false)
})

test('a snapshot of another version is refused with the reason', () => {
  const good = validateSnapshot(captureState([window()]))
  assert.equal(good.ok, true)
  const wrong = validateSnapshot({ version: 99, windows: [] })
  assert.equal(wrong.ok, false)
  assert.match(wrong.reason, /99/)
  assert.match(wrong.reason, /not supported/)
})

test('a malformed snapshot is refused, not half applied', () => {
  for (const value of [null, undefined, 'text', 42, [], {}, { version: 1 }, { version: 1, windows: {} }]) {
    const checked = validateSnapshot(value)
    assert.equal(checked.ok, false, JSON.stringify(value) + ' was accepted')
    assert.equal(typeof checked.reason, 'string')
  }
  const noAddress = validateSnapshot({ version: 1, windows: [{ at: { x: 0, y: 0 } }] })
  assert.equal(noAddress.ok, false)
  assert.match(noAddress.reason, /address/)
  const badPosition = validateSnapshot({ version: 1, windows: [{ address: '0x1', at: { x: 'left', y: 0 } }] })
  assert.equal(badPosition.ok, false)
  assert.match(badPosition.reason, /position/)
})

test('a snapshot with a note keeps the note', () => {
  const snapshot = captureState([window()])
  snapshot.label = 'before the demo'
  const checked = validateSnapshot(snapshot)
  assert.equal(checked.ok, true)
  assert.equal(checked.snapshot.label, 'before the demo')
})
