/**
 * The snapshot files: atomic writes, safe ids, corrupt files and pruning.
 *
 * Every case runs against a real directory under the workspace, so the atomic
 * write and the exclusive create are exercised as they run in production: a
 * fake filesystem would pass a test the real one fails.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  isSnapshotId,
  latestSnapshot,
  listSnapshots,
  loadSnapshot,
  pruneSnapshots,
  removeSnapshot,
  saveSnapshot,
  snapshotPath,
} from '../lib/core/snapshot-store.js'
import { captureState } from '../lib/desktop/snapshot.js'

const base = new URL('tmp/snapshot-store/', import.meta.url).pathname

/** A fresh directory per test, so one test cannot see another's files. */
let counter = 0
async function directory() {
  counter += 1
  const dir = join(base, String(counter))
  await rm(dir, { recursive: true, force: true })
  await mkdir(dir, { recursive: true })
  return dir
}

/** One window, as the service reports it. */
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

test('a snapshot is written, listed and read back', async () => {
  const dir = await directory()
  const snapshot = captureState([window()], { at: '2026-12-05T12:00:00.000Z' })
  const saved = await saveSnapshot(dir, snapshot)
  assert.match(saved.id, /^snapshot-20261205-120000-000-[0-9a-f]{4}\.json$/)
  const found = await listSnapshots(dir)
  assert.equal(found.length, 1)
  assert.equal(found[0].id, saved.id)
  assert.equal(found[0].corrupt, false)
  assert.equal(found[0].windows, 1)
  assert.equal(found[0].at, '2026-12-05T12:00:00.000Z')
  const loaded = await loadSnapshot(dir, saved.id)
  assert.deepEqual(loaded.snapshot, snapshot)
})

test('two captures in one millisecond are two files', async () => {
  const dir = await directory()
  const snapshot = captureState([window()], { at: '2026-12-05T12:00:00.000Z' })
  const ids = new Set()
  for (let index = 0; index < 10; index += 1) {
    const saved = await saveSnapshot(dir, snapshot)
    ids.add(saved.id)
  }
  // Ten captures of one desktop at one timestamp: an overwrite would have
  // left one file, which is how an earlier capture silently disappeared.
  assert.equal(ids.size, 10)
  assert.equal((await listSnapshots(dir)).length, 10)
})

test('a snapshot id cannot name a file outside the directory', async () => {
  for (const id of ['../etc/passwd', 'snapshot-../x.json', '/etc/passwd', 'snapshot-x.json/../../y', '', 'x.json']) {
    assert.equal(isSnapshotId(id), false, JSON.stringify(id) + ' was accepted as an id')
  }
  assert.equal(isSnapshotId('snapshot-20261205-120000-000-ab12.json'), true)
  // The store refuses the same ids the helper refuses, and it refuses them
  // before it touches the filesystem.
  await assert.rejects(async () => snapshotPath('/tmp', '../x.json'), /is not a snapshot id/)
  await assert.rejects(async () => loadSnapshot('/tmp', '../../etc/passwd'), /is not a snapshot id/)
  await assert.rejects(async () => removeSnapshot('/tmp', '../x'), /is not a snapshot id/)
})

test('a missing snapshot is an error that names the action that lists them', async () => {
  const dir = await directory()
  await assert.rejects(async () => loadSnapshot(dir, 'snapshot-20261205-120000-000-ab12.json'), /action:"list"/)
})

test('a corrupt snapshot is listed with its reason and never used as the newest', async () => {
  const dir = await directory()
  const good = await saveSnapshot(dir, captureState([window()], { at: '2026-12-05T12:00:00.000Z' }))
  await writeFile(join(dir, 'snapshot-20261205-130000-000-ab13.json'), '{"version":1,', 'utf8')
  const found = await listSnapshots(dir)
  assert.equal(found.length, 2)
  const corrupt = found.find((entry) => entry.id === 'snapshot-20261205-130000-000-ab13.json')
  assert.equal(corrupt.corrupt, true)
  assert.match(corrupt.reason, /JSON/)
  // The newest file is corrupt, so the newest usable one is the good one: a
  // latest that returned the corrupt id made restore fail on a file the user
  // never chose.
  assert.equal(await latestSnapshot(dir), good.id)
})

test('a snapshot of another version is refused, not half applied', async () => {
  const dir = await directory()
  const id = 'snapshot-20261205-120000-000-ab14.json'
  await writeFile(join(dir, id), JSON.stringify({ version: 99, windows: [] }), 'utf8')
  await assert.rejects(async () => loadSnapshot(dir, id), /99.*not supported/)
  // And it cannot be written either: the writer validates before it writes.
  await assert.rejects(async () => saveSnapshot(dir, { version: 99, windows: [] }), /not supported/)
})

test('pruning keeps the newest and deletes the oldest', async () => {
  const dir = await directory()
  const ids = []
  for (let hour = 0; hour < 6; hour += 1) {
    const at = '2026-12-05T0' + hour + ':00:00.000Z'
    const saved = await saveSnapshot(dir, captureState([window()], { at }))
    ids.push(saved.id)
  }
  const pruned = await pruneSnapshots(dir, 3)
  assert.equal(pruned.removed.length, 3)
  const left = (await listSnapshots(dir)).map((entry) => entry.id)
  assert.deepEqual(left, ids.slice(3).reverse())
  // Pruning below the ceiling removes nothing, because a list action must not
  // delete a snapshot the user asked to keep by hand.
  assert.deepEqual((await pruneSnapshots(dir, 3)).removed, [])
})

test('pruning deletes a corrupt file before a usable one', async () => {
  const dir = await directory()
  const ids = []
  for (let hour = 0; hour < 3; hour += 1) {
    ids.push((await saveSnapshot(dir, captureState([window()], { at: '2026-12-05T0' + hour + ':00:00.000Z' }))).id)
  }
  await writeFile(join(dir, 'snapshot-20261205-090000-000-ab15.json'), 'not json', 'utf8')
  const pruned = await pruneSnapshots(dir, 3)
  assert.equal(pruned.removed.length, 1)
  assert.deepEqual(pruned.removed, ['snapshot-20261205-090000-000-ab15.json'])
  // The three usable snapshots are all still there.
  const left = (await listSnapshots(dir)).map((entry) => entry.id)
  assert.deepEqual(left.sort(), [...ids].sort())
})

test('deleting a snapshot removes its file and a second delete fails', async () => {
  const dir = await directory()
  const saved = await saveSnapshot(dir, captureState([window()]))
  const removed = await removeSnapshot(dir, saved.id)
  assert.equal(removed.removed, true)
  assert.deepEqual(await readdir(dir), [])
  await assert.rejects(async () => removeSnapshot(dir, saved.id), /cannot delete snapshot/)
})

test('an empty directory lists nothing and has no newest snapshot', async () => {
  const dir = await directory()
  assert.deepEqual(await listSnapshots(dir), [])
  assert.equal(await latestSnapshot(dir), null)
  // A directory that does not exist is an empty list, not a throw: listing
  // before the first capture is a normal question.
  assert.deepEqual(await listSnapshots(join(dir, 'nothing-here')), [])
})

test('a snapshot is written atomically, so no temporary file is left behind', async () => {
  const dir = await directory()
  await saveSnapshot(dir, captureState([window()]))
  const names = await readdir(dir)
  assert.equal(names.length, 1)
  assert.match(names[0], /^snapshot-.*\.json$/)
  assert.equal(names.some((name) => name.includes('tmp')), false)
  // The file is a complete document: reading it back parses on the first try.
  const text = await readFile(join(dir, names[0]), 'utf8')
  assert.deepEqual(JSON.parse(text).version, 1)
})

test('a snapshot above the byte ceiling is refused instead of written', async () => {
  const dir = await directory()
  const windows = []
  for (let index = 0; index < 6000; index += 1) {
    windows.push(window({ address: '0x' + index.toString(16), stableId: index, title: 'x'.repeat(400) }))
  }
  const snapshot = captureState(windows)
  await assert.rejects(async () => saveSnapshot(dir, snapshot), /byte ceiling/)
  assert.deepEqual(await readdir(dir), [])
})
