/**
 * The restore dispatches on the address, never on whatever has focus.
 *
 * A Hyprland dispatcher whose selector matches nothing acts on the ACTIVE
 * window: a restore that passed a bare address (or a name that no longer
 * exists) moved whichever window had focus instead, and reported success. The
 * cases below pin the selector the dispatcher receives, the refusal when the
 * window is gone, and the per-window report that a partial restore keeps.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createSnapshotTool } from '../lib/tools/snapshot.js'
import { captureState } from '../lib/desktop/snapshot.js'
import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'

const dir = new URL('tmp/snapshot-tool/', import.meta.url).pathname

/** One window, as the service normalizes it. */
function window(overrides = {}) {
  return {
    address: '0x1',
    stableId: 1,
    pid: 100,
    class: 'kitty',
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

/**
 * A service that records every dispatch and lets a test choose the windows.
 *
 * The selector resolution is strict, like the real one: an address that is
 * not in the list throws WINDOW_NOT_FOUND instead of answering.
 */
function service({ windows = [], resolve = null } = {}) {
  const dispatched = []
  const state = { windows, dispatched, failResolve: resolve }
  return {
    state,
    config: { dryRun: false, snapshot: { max: 5 } },
    env: {},
    async init() {},
    assertMutable() {
      if (this.config?.dryRun === true) {
        const error = new Error('The plugin runs with dryRun: true, so this change was not applied.')
        error.code = 'DRY_RUN'
        throw error
      }
    },
    async windows() {
      return state.windows
    },
    async monitors() {
      return { monitors: [{ name: 'eDP-1', focused: true, box: { x: 0, y: 0, w: 1920, h: 1080 } }] }
    },
    async windowSelector(selector) {
      if (state.failResolve) throw new Error(state.failResolve)
      const found = state.windows.find((entry) => entry.address === selector)
      if (!found) {
        const error = new Error('No window matched "' + String(selector) + '".')
        error.code = 'WINDOW_NOT_FOUND'
        throw error
      }
      return 'address:' + found.address
    },
    async dispatchExpression(expression) {
      dispatched.push(expression)
      return { ok: true }
    },
    async dispose() {},
  }
}

/** One tool on a scripted service and a private snapshot directory. */
async function tool(options = {}) {
  const instance = service(options)
  await rm(dir, { recursive: true, force: true })
  await mkdir(dir, { recursive: true })
  const created = createSnapshotTool({
    service: { ...instance, config: { ...instance.config, snapshot: { dir, max: 5 } } },
    llm: null,
    config: {},
  })
  return { tool: created, service: instance, cwd: dir }
}

/** Run one action. */
async function run(created, args) {
  return created.execute(args, { signal: new AbortController().signal, agent: null })
}

test('a restore moves the window by its address selector', async () => {
  const { tool: created, service: instance } = await tool({ windows: [window({ workspace: { name: '1' } })] })
  const captured = await run(created, { action: 'capture' })
  assert.equal(captured.windows, 1)
  // The window moved since the capture: the restore has to move it back.
  instance.state.windows = [window({ workspace: { name: '3' } })]
  const restored = await run(created, { action: 'restore', id: captured.id })
  assert.equal(restored.restored, 1)
  assert.equal(restored.failed, 0)
  assert.equal(instance.state.dispatched.length, 1)
  // A bare address is not a selector: Hyprland would have acted on the
  // active window, which is the bug this pins.
  assert.match(instance.state.dispatched[0], /address:0x1/)
  assert.match(instance.state.dispatched[0], /"workspace"\] = "1"/)
  assert.match(instance.state.dispatched[0], /"follow"\] = false/)
})

test('a closed window is refused instead of moving the focused one', async () => {
  const { tool: created, service: instance } = await tool({ windows: [window({ workspace: { name: '1' } })] })
  const captured = await run(created, { action: 'capture' })
  // The window is still there for the diff (it moved to workspace 4), and gone
  // by the time the dispatcher is asked for its selector: the refusal has to
  // be reported instead of moving whatever has focus.
  instance.state.windows = [window({ workspace: { name: '4' } })]
  instance.state.failResolve = 'No window matched "0x1".'
  const restored = await run(created, { action: 'restore', id: captured.id })
  assert.equal(instance.state.dispatched.length, 0)
  assert.equal(restored.restored, 0)
  assert.equal(restored.failed, 1)
  assert.match(restored.applied[0].reason, /No window matched/)
})

test('a restore reports every change it made, one window at a time', async () => {
  const { tool: created, service: instance } = await tool({
    windows: [
      window({ address: '0x1', stableId: 1, floating: true, pinned: false }),
      window({ address: '0x2', stableId: 2, class: 'firefox', pinned: true }),
    ],
  })
  const captured = await run(created, { action: 'capture' })
  instance.state.windows = [
    window({ address: '0x1', stableId: 1, floating: false, pinned: true }),
    window({ address: '0x2', stableId: 2, class: 'firefox', pinned: false }),
  ]
  const restored = await run(created, { action: 'restore', id: captured.id })
  assert.equal(restored.failed, 0)
  assert.ok(restored.restored >= 3, 'expected at least three changes, got ' + restored.restored)
  assert.equal(instance.state.dispatched.length, restored.restored)
  for (const entry of restored.applied) assert.equal(entry.applied, true)
  // Every dispatch names the window it acts on.
  for (const expression of instance.state.dispatched) assert.match(expression, /address:0x[12]/)
})

test('a dry restore plans without dispatching', async () => {
  const { tool: created, service: instance } = await tool({ windows: [window({ workspace: { name: '2' } })] })
  const captured = await run(created, { action: 'capture' })
  instance.state.windows = [window({ workspace: { name: '1' } })]
  const planned = await run(created, { action: 'restore', id: captured.id, dry: true })
  assert.equal(planned.dry, true)
  assert.equal(planned.changes.length, 1)
  assert.equal(instance.state.dispatched.length, 0)
})

test('a capture in dry-run mode is refused', async () => {
  const { tool: created, service: instance } = await tool({ windows: [window()] })
  instance.config.dryRun = true
  const guarded = {
    ...instance,
    config: { ...instance.config, dryRun: true, snapshot: { dir, max: 5 } },
  }
  const refused = createSnapshotTool({ service: guarded, llm: null, config: {} })
  await assert.rejects(async () => run(refused, { action: 'capture' }), /dryRun/)
})

test('a snapshot limit is validated, not clamped into the default', async () => {
  const { tool: created } = await tool({ windows: [window()] })
  const captured = await run(created, { action: 'capture' })
  // "max": -1 used to prune down to the configured ceiling as if the request
  // had said nothing, which is the silent clamp this plugin already refuses
  // for maxResults and timeoutMs. Zero keeps the documented default.
  await assert.rejects(async () => run(created, { action: 'list', max: -1 }), /must be positive/)
  await assert.rejects(async () => run(created, { action: 'list', max: 'abc' }), /must be a number/)
  const zero = await run(created, { action: 'list', max: 0 })
  assert.equal(zero.count, 1)
  const one = await run(created, { action: 'list', max: 1 })
  assert.equal(one.count, 1)
  void captured
})

test('a restore without a snapshot names the action that captures one', async () => {
  const { tool: created } = await tool({ windows: [window()] })
  await assert.rejects(async () => run(created, { action: 'restore' }), /action:"capture"/)
})

test('an unknown action is refused with the ones that exist', async () => {
  const { tool: created } = await tool({ windows: [window()] })
  await assert.rejects(async () => run(created, { action: 'clone' }), /Unknown snapshot action/)
})

test('a snapshot never reports a window it could not match as restored', async () => {
  const { tool: created, service: instance } = await tool({ windows: [window()] })
  const captured = await run(created, { action: 'capture' })
  instance.state.windows = []
  const restored = await run(created, { action: 'restore', id: captured.id })
  assert.equal(restored.restored, 0)
  assert.equal(restored.failed, 0)
  assert.equal(restored.missing.length, 1)
  assert.equal(instance.state.dispatched.length, 0)
})

test('the snapshot document is complete and JSON', async () => {
  const { tool: created } = await tool({ windows: [window()] })
  const captured = await run(created, { action: 'capture' })
  assert.match(captured.id, /^snapshot-.*\.json$/)
  assert.equal(typeof captured.bytes, 'number')
  assert.equal(typeof captured.at, 'string')
  const list = await run(created, { action: 'list' })
  assert.equal(list.count, 1)
  assert.deepEqual(list.pruned, [])
  assert.doesNotThrow(() => JSON.parse(JSON.stringify(list)))
})

test('the capture is what the snapshot model writes', async () => {
  // The tool and the model have to agree on the document: a field the model
  // writes and the tool drops makes a restore plan nothing.
  const windows = [window({ floating: true, pinned: true, fullscreen: { mode: 1 } })]
  const { tool: created } = await tool({ windows })
  const captured = await run(created, { action: 'capture' })
  const expected = captureState(windows, { monitors: [{ name: 'eDP-1', focused: true, box: { x: 0, y: 0, w: 1920, h: 1080 } }] })
  assert.equal(captured.windows, expected.windows.length)
  assert.equal(captured.monitors, 1)
  void join(dir)
})
