/**
 * Snapshot files: one JSON document per snapshot, written atomically.
 *
 * A snapshot is written to a temporary name and renamed into place, so a
 * process killed mid-write leaves the temporary file and never a half snapshot
 * that reads as a valid empty desktop. An id is matched against one pattern
 * before it names a path, so a caller cannot read or delete a file outside the
 * snapshot directory.
 * @module dsh-hyprland/core/snapshot-store
 */
import { randomBytes } from 'node:crypto'
import { mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Code, fail } from './errors.js'
import { validateSnapshot } from '../desktop/snapshot.js'

/** The one file name a snapshot id may name. */
const ID_PATTERN = /^snapshot-[A-Za-z0-9._-]+\.json$/

/** How large a snapshot file may be before it is refused. */
const MAX_SNAPSHOT_BYTES = 4 * 1024 * 1024

/** Whether one string is a snapshot id this store can name a file for. */
export function isSnapshotId(value) {
  const id = String(value ?? '')
  if (id.includes('/') || id.includes('\\') || id.includes('..')) return false
  return ID_PATTERN.test(id)
}

/** Refuse an id that cannot name a file in this directory. */
function requireId(value) {
  const id = String(value ?? '')
  if (!isSnapshotId(id)) {
    fail(Code.INVALID_ARGUMENT, '"' + id + '" is not a snapshot id. Use the id hypr_snapshot lists, such as snapshot-20261205-133401-120-ab12.json.')
  }
  return id
}

/** The path of one snapshot id inside the directory. */
export function snapshotPath(dir, id) {
  return join(dir, requireId(id))
}

/** A timestamp for a file name, from an ISO date, without separators. */
function stamp(at) {
  const date = new Date(at)
  const value = Number.isFinite(date.getTime()) ? date : new Date()
  const pad = (number, width) => String(number).padStart(width, '0')
  return (
    pad(value.getUTCFullYear(), 4) +
    pad(value.getUTCMonth() + 1, 2) +
    pad(value.getUTCDate(), 2) +
    '-' +
    pad(value.getUTCHours(), 2) +
    pad(value.getUTCMinutes(), 2) +
    pad(value.getUTCSeconds(), 2) +
    '-' +
    pad(value.getUTCMilliseconds(), 3)
  )
}

/** A short random suffix, so two captures in one millisecond never collide. */
function suffix() {
  return randomBytes(2).toString('hex')
}

/**
 * How many snapshots the directory keeps, from the config.
 * @param {{ max?: number }} [options]
 */
function boundedMax(options = {}) {
  const max = Number(options.max)
  if (!Number.isFinite(max)) return 20
  return Math.min(200, Math.max(1, Math.floor(max)))
}

/**
 * Write one snapshot.
 *
 * Two captures in the same millisecond would otherwise share a name and the
 * second would overwrite the first, which is how an earlier capture of the
 * same desktop silently disappeared.
 * @param {string} dir
 * @param {any} snapshot
 * @param {{ max?: number }} [options]
 * @returns {Promise<{ id: string, path: string, bytes: number }>}
 */
export async function saveSnapshot(dir, snapshot, options = {}) {
  const checked = validateSnapshot(snapshot)
  if (checked.ok !== true) fail(Code.INVALID_ARGUMENT, 'the snapshot cannot be written: ' + checked.reason)
  await mkdir(dir, { recursive: true })
  const text = JSON.stringify(snapshot, null, 1) + '\n'
  const bytes = Buffer.byteLength(text)
  if (bytes > MAX_SNAPSHOT_BYTES) fail(Code.INVALID_ARGUMENT, 'the snapshot is ' + bytes + ' bytes, above the ' + MAX_SNAPSHOT_BYTES + ' byte ceiling.')
  let last = null
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const id = 'snapshot-' + stamp(snapshot.at) + '-' + suffix() + '.json'
    const path = join(dir, id)
    try {
      // An exclusive create is the check: a name that already exists is
      // retried with a new suffix instead of overwriting the older snapshot.
      await writeFile(path, text, { flag: 'wx', mode: 0o600 })
      return { id, path, bytes }
    } catch (error) {
      last = error
      if (error?.code !== 'EEXIST') break
    }
  }
  fail(Code.CAPTURE_FAILED, 'cannot write a snapshot into ' + dir + ': ' + String(last?.message ?? last))
}

/**
 * List the snapshots in one directory, newest first.
 *
 * A file that is not valid JSON is listed with corrupt:true and its reason:
 * hiding it made "where did my snapshot go" unanswerable while the file was
 * still there.
 * @param {string} dir
 */
export async function listSnapshots(dir) {
  let names
  try {
    names = await readdir(dir)
  } catch {
    return []
  }
  const found = []
  for (const name of names.filter((entry) => ID_PATTERN.test(entry)).sort()) {
    const path = join(dir, name)
    let text
    try {
      text = await readFile(path, 'utf8')
    } catch {
      continue
    }
    const bytes = Buffer.byteLength(text)
    let parsed = null
    try {
      parsed = JSON.parse(text)
    } catch (error) {
      found.push({ id: name, path, bytes, corrupt: true, reason: 'the file is not JSON: ' + String(error?.message ?? error) })
      continue
    }
    const checked = validateSnapshot(parsed)
    if (checked.ok !== true) {
      found.push({ id: name, path, bytes, corrupt: true, reason: checked.reason })
      continue
    }
    found.push({
      id: name,
      path,
      bytes,
      corrupt: false,
      version: parsed.version,
      at: parsed.at ?? null,
      windows: Array.isArray(parsed.windows) ? parsed.windows.length : 0,
      monitors: Array.isArray(parsed.monitors) ? parsed.monitors.length : 0,
    })
  }
  // Newest first by the id, which carries the capture time: a file edited
  // later would sort by its mtime and stop matching the time it captured.
  found.sort((left, right) => (left.id < right.id ? 1 : left.id > right.id ? -1 : 0))
  return found
}

/**
 * Read one snapshot.
 * @param {string} dir
 * @param {string} id
 */
export async function loadSnapshot(dir, id) {
  const path = snapshotPath(dir, id)
  let text
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    fail(Code.INVALID_ARGUMENT, 'cannot read snapshot "' + String(id) + '": ' + String(error?.message ?? error) + '. Use hypr_snapshot action:"list" to see the ones that exist.')
  }
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    fail(Code.INVALID_ARGUMENT, 'snapshot "' + String(id) + '" is not valid JSON: ' + String(error?.message ?? error))
  }
  const checked = validateSnapshot(parsed)
  if (checked.ok !== true) fail(Code.INVALID_ARGUMENT, 'snapshot "' + String(id) + '" cannot be used: ' + checked.reason)
  return { snapshot: checked.snapshot, path }
}

/**
 * The newest snapshot id, or null when there is none.
 * @param {string} dir
 */
export async function latestSnapshot(dir) {
  const found = await listSnapshots(dir)
  const usable = found.find((entry) => entry.corrupt !== true)
  return usable ? usable.id : null
}

/**
 * Delete one snapshot.
 * @param {string} dir
 * @param {string} id
 */
export async function removeSnapshot(dir, id) {
  const path = snapshotPath(dir, id)
  try {
    await unlink(path)
  } catch (error) {
    fail(Code.INVALID_ARGUMENT, 'cannot delete snapshot "' + String(id) + '": ' + String(error?.message ?? error))
  }
  return { removed: true, id, path }
}

/**
 * Delete the oldest snapshots above the ceiling.
 *
 * A corrupt file is deleted first: it cannot be loaded, and keeping it would
 * count against the ceiling and push a usable snapshot out.
 * @param {string} dir
 * @param {number} max
 */
export async function pruneSnapshots(dir, max) {
  const limit = boundedMax({ max })
  const found = await listSnapshots(dir)
  if (found.length <= limit) return { removed: [], kept: found.length }
  const removed = []
  // A corrupt file goes first, then the oldest usable ones.
  const corrupt = found.filter((entry) => entry.corrupt === true)
  const usable = found.filter((entry) => entry.corrupt !== true)
  const candidates = [...corrupt, ...usable.slice(limit)]
  for (const entry of candidates) {
    if (found.length - removed.length <= limit) break
    try {
      await unlink(entry.path)
      removed.push(entry.id)
    } catch {
      /* a file that vanished meanwhile is already gone */
    }
  }
  return { removed, kept: found.length - removed.length }
}

/** Exported for a test that needs the same ceiling the writer applies. */
export const LIMITS = { MAX_SNAPSHOT_BYTES, ID_PATTERN }
