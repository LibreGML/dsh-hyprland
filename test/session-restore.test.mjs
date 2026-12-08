/**
 * The session-restore guards: the command line, the relaunch decision and the
 * window match.
 *
 * `shouldRelaunch` is the one that matters most: an application that is already
 * running must be SKIPPED, because a restore that started a second browser is not
 * the desktop the snapshot recorded.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { isRunning, parseCmdline, requireApps, restoreApps, shouldRelaunch, waitForWindows } from '../lib/desktop/session-restore.js'

test('a command line is split on its NUL bytes', () => {
  assert.deepEqual(parseCmdline(Buffer.from('firefox\u0000-profile\u0000/run/x\u0000')), ['firefox', '-profile', '/run/x'])
  // A trailing NUL is the terminator and not an argument.
  assert.deepEqual(parseCmdline(Buffer.from('/usr/bin/foo\u0000')), ['/usr/bin/foo'])
  // An empty argument in the MIDDLE is real: a process that rewrote its argv can
  // leave one, and dropping it would join two arguments into one.
  assert.deepEqual(parseCmdline(Buffer.from('a\u0000\u0000b\u0000')), ['a', '', 'b'])
  assert.deepEqual(parseCmdline(Buffer.alloc(0)), [])
  assert.deepEqual(parseCmdline(''), [])
  assert.deepEqual(parseCmdline('one\u0000two'), ['one', 'two'])
})

test('a running application is skipped, never started twice', () => {
  const record = { cmdline: ['firefox'], executable: 'firefox', available: true }
  assert.deepEqual(shouldRelaunch(record, { running: true }), { launch: false, reason: 'it is already running' })
  assert.equal(shouldRelaunch(record, { running: false }).launch, true)
})

test('a record that cannot be launched says why', () => {
  // A cmdline that was unreadable at capture time is not a command to guess at.
  assert.equal(shouldRelaunch({ cmdline: [], available: false }, { running: false }).launch, false)
  assert.match(shouldRelaunch({ cmdline: [], available: false }, { running: false }).reason, /unreadable/)
  // An executable gone from PATH is reported instead of spawned and failed.
  const gone = shouldRelaunch({ cmdline: ['/no/such/prog'], executable: '/no/such/prog', available: false }, { running: false })
  assert.equal(gone.launch, false)
  assert.match(gone.reason, /not on PATH/)
  assert.equal(shouldRelaunch(null, { running: false }).launch, false)
})

test('a restore launches only the missing ones', async () => {
  const windows = [{ pid: 100, class: 'firefox' }]
  const records = [
    { pid: 100, cmdline: ['firefox'], executable: 'firefox', available: true, cwd: null },
    { pid: 200, cmdline: ['/no/such/prog'], executable: '/no/such/prog', available: false, cwd: null },
    { pid: 300, cmdline: ['kitty'], executable: 'kitty', available: true, cwd: null },
  ]
  // A dry run must launch nothing and still name the plan.
  const dry = await restoreApps(records, { windows, dryRun: true })
  assert.equal(dry.dryRun, true)
  assert.equal(dry.skipped.length, 2)
  assert.equal(dry.launched.length, 1)
  assert.equal(dry.launched[0].executable, 'kitty')
  assert.deepEqual(dry.failed, [])
})

test('a window of the same process means it is running', () => {
  const windows = [{ pid: 100, class: 'firefox' }]
  assert.equal(isRunning({ pid: 100, executable: 'firefox' }, windows).running, true)
  // A pid that is gone but the same executable on screen is the same application.
  assert.equal(isRunning({ pid: 999, executable: '/usr/lib/firefox/firefox' }, windows).running, true)
  assert.equal(isRunning({ pid: 999, executable: 'kitty' }, windows).running, false)
})

test('waiting for a window settles at the deadline', async () => {
  let calls = 0
  const result = await waitForWindows(async () => {
    calls += 1
    return [{}, {}]
  }, { expected: 5, timeoutMs: 250, intervalMs: 60 })
  assert.equal(result.reached, false)
  assert.ok(calls >= 2)

  const reached = await waitForWindows(async () => [{}, {}, {}], { expected: 3, timeoutMs: 500 })
  assert.equal(reached.reached, true)
  assert.equal(reached.count, 3)
})

test('a snapshot without applications is refused with what to do', () => {
  assert.throws(() => requireApps({}), (error) => error.code === 'INVALID_ARGUMENT' && /apps:true/.test(error.message))
  assert.throws(() => requireApps(null), (error) => error.code === 'INVALID_ARGUMENT')
  assert.deepEqual(requireApps({ apps: [{ pid: 1 }] }), [{ pid: 1 }])
})
