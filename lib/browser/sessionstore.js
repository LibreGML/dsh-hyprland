/**
 * The tab list Firefox keeps on disk.
 *
 * When the plugin relaunches Firefox with a debugging port, the user must not
 * lose their tabs. Firefox writes the session to sessionstore-backups as mozLz4
 * (an LZ4 block with a small header), so reading it is the difference between
 * "the tabs are back" and "sorry". The LZ4 decoder here is the block format
 * only, which is what mozLz4 uses; it is pure and unit-tested.
 * @module dsh-hyprland/browser/sessionstore
 */
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

/** The mozLz4 magic: "mozLz40\0". */
const MAGIC = Buffer.from([0x6d, 0x6f, 0x7a, 0x4c, 0x7a, 0x34, 0x30, 0x00])

/**
 * Decode one LZ4 block.
 *
 * The block is a sequence of (literal run, match) pairs; the last sequence is
 * literals only. Offsets are relative to the already-decoded output.
 * @param {Buffer} input
 * @param {number} [expectedSize]
 */
export function decodeLz4Block(input, expectedSize) {
  const out = Buffer.alloc(expectedSize ?? Math.max(1024, input.length * 8))
  let at = 0
  let ip = 0
  while (ip < input.length) {
    const token = input[ip]
    ip += 1
    let literals = token >> 4
    if (literals === 15) {
      let next = 255
      while (next === 255) {
        next = input[ip]
        ip += 1
        literals += next
      }
    }
    if (ip + literals > input.length) throw new Error('the LZ4 block ends inside a literal run')
    input.copy(out, at, ip, ip + literals)
    ip += literals
    at += literals
    if (ip >= input.length) break
    const offset = input[ip] | (input[ip + 1] << 8)
    ip += 2
    let length = token & 0x0f
    if (length === 15) {
      let next = 255
      while (next === 255) {
        next = input[ip]
        ip += 1
        length += next
      }
    }
    length += 4
    if (offset === 0 || offset > at) throw new Error('the LZ4 block has an invalid match offset')
    for (let index = 0; index < length; index += 1) {
      out[at] = out[at - offset]
      at += 1
    }
  }
  return out.subarray(0, at)
}

/**
 * Decode one mozLz4 file: magic, a uint32 length, then an LZ4 block.
 * @param {Buffer} buffer
 */
export function decodeMozLz4(buffer) {
  if (buffer.length < 12 || !buffer.subarray(0, 8).equals(MAGIC)) {
    throw new Error('this file is not mozLz4 (the magic does not match)')
  }
  const size = buffer.readUInt32LE(8)
  const body = decodeLz4Block(buffer.subarray(12), size)
  return body.subarray(0, size).toString('utf8')
}

/** Where a profile keeps its session backups, newest first. */
export async function sessionFiles(profilePath) {
  const directory = join(profilePath, 'sessionstore-backups')
  const names = await readdir(directory).catch(() => [])
  const order = ['recovery.jsonlz4', 'recovery.baklz4', 'previous.jsonlz4', 'upgrade.jsonlz4']
  const files = []
  for (const name of order) if (names.includes(name)) files.push(join(directory, name))
  for (const name of names.sort()) {
    if (!name.endsWith('.jsonlz4')) continue
    const path = join(directory, name)
    if (!files.includes(path)) files.push(path)
  }
  return files
}

/**
 * Tabs from one decoded session document.
 *
 * `entries[index]` is the tab's history and `index` the entry it is showing, so
 * the visible URL is the current entry, not the first one in the list.
 * @param {string} text
 */
export function readTabs(text) {
  let document
  try {
    document = JSON.parse(text)
  } catch {
    return []
  }
  const windows = Array.isArray(document.windows) ? document.windows : []
  const tabs = []
  for (const window of windows) {
    for (const tab of window.tabs ?? []) {
      const entries = tab.entries ?? []
      const index = Number.isInteger(tab.index) && tab.index >= 0 && tab.index < entries.length ? tab.index : entries.length - 1
      const entry = entries[index] ?? null
      if (!entry) continue
      tabs.push({
        url: String(entry.url ?? ''),
        title: String(entry.title ?? ''),
        index: tabs.length,
        pinned: tab.pinned === true,
        hidden: tab.hidden === true,
      })
    }
  }
  return tabs
}

/** The tab list of one profile: the newest readable session backup wins. */
export async function profileTabs(profilePath) {
  const files = await sessionFiles(profilePath)
  for (const path of files) {
    try {
      const buffer = await readFile(path)
      const tabs = readTabs(decodeMozLz4(buffer))
      if (tabs.length > 0) return { tabs, path }
    } catch {
      continue
    }
  }
  return { tabs: [], path: null }
}

/** The default profile directory of Firefox for one home, newest profile first. */
export async function findProfile(home) {
  const root = join(home, '.config', 'mozilla', 'firefox')
  const names = await readdir(root).catch(() => [])
  const profiles = names.filter((name) => name.endsWith('.default-release') || name.endsWith('.default'))
  for (const name of profiles) {
    const path = join(root, name)
    const { tabs } = await profileTabs(path)
    if (tabs.length > 0) return { path, tabs }
  }
  if (profiles.length > 0) return { path: join(root, profiles[0]), tabs: [] }
  return { path: null, tabs: [] }
}
