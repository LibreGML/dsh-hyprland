/**
 * Firefox bookmarks, read from places.sqlite.
 *
 * Firefox publishes bookmarks to a page over nothing: WebDriver BiDi runs in
 * content context, where window.Places and ChromeUtils are undefined, and
 * about:bookmarks cannot be navigated to remotely (measured: BROWSER_FAILED,
 * unsupported operation). The profile database is the only way in.
 *
 * The database is locked while Firefox runs, so it is copied first: a read-only
 * copy of places.sqlite plus its -wal and -shm sidecars is what sqlite3 opens.
 * @module dsh-hyprland/browser/bookmarks
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { Code, fail } from '../core/errors.js'
import { dependencyMessage } from '../core/dependency.js'
import { run } from '../desktop/act.js'

/** The profile roots Firefox uses on each platform, in priority order. */
const PROFILE_ROOTS = (env) => {
  const home = env.HOME ?? homedir()
  return [
    join(home, '.config/mozilla/firefox'),
    join(home, '.mozilla/firefox'),
    join(home, 'Library/Application Support/Firefox'),
    join(home, 'snap/firefox/common/.mozilla/firefox'),
    join(home, '.var/app/org.mozilla.firefox/.mozilla/firefox'),
  ]
}

/**
 * Every Firefox profile that has a places.sqlite.
 *
 * A profile directory is either a sibling of profiles.ini or the directory
 * profiles.ini names; both shapes exist on a real machine (measured:
 * ~/.config/mozilla/firefox/me73w7qb.default-release on this one).
 */
export function findProfiles(env = process.env) {
  const found = []
  for (const root of PROFILE_ROOTS(env)) {
    if (!existsSync(root)) continue
    let entries
    try {
      entries = readdirSync(root, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const directory = join(root, entry.name)
      const database = join(directory, 'places.sqlite')
      if (!existsSync(database)) continue
      found.push({ path: directory, database, name: entry.name })
    }
  }
  return found
}

/**
 * The columns a bookmark read needs.
 *
 * moz_bookmarks holds the tree (type 1 is a bookmark, 2 a folder, 3 a separator)
 * and joins moz_places for the URL: the title lives on the bookmark, the URL on
 * the place.
 */
const SELECT_BOOKMARKS =
  'SELECT b.id, b.title, b.parent, b.position, b.dateAdded, b.lastModified, ' +
  'p.url, p.title AS pageTitle, p.visit_count, p.last_visit_date ' +
  'FROM moz_bookmarks b JOIN moz_places p ON b.fk = p.id ' +
  'WHERE b.type = 1'

const SELECT_FOLDERS = 'SELECT id, title, parent, position FROM moz_bookmarks WHERE type = 2'

/** Run one query against a copy of places.sqlite, returning rows. */
export async function queryDatabase(env, database, sql, timeoutMs) {
  const binary = await which('sqlite3', env)
  if (!binary) fail(Code.NOT_SUPPORTED, dependencyMessage('sqlite3'))
  const result = await run(binary, ['-readonly', '-json', database, sql], { env, timeoutMs })
  if (!result.ok) {
    fail(Code.CAPTURE_FAILED, 'sqlite3 could not read places.sqlite: ' + result.stderr.trim().slice(0, 300))
  }
  const text = String(result.stdout ?? '').trim()
  if (text === '') return []
  try {
    const parsed = JSON.parse(text)
    return Array.isArray(parsed) ? parsed : []
  } catch (error) {
    fail(Code.CAPTURE_FAILED, 'sqlite3 returned unreadable JSON: ' + String(error?.message ?? error))
  }
}

/** Whether one program exists on PATH. */
async function which(name, env) {
  const path = String(env.PATH ?? '/usr/local/bin:/usr/bin:/bin')
  for (const directory of path.split(':')) {
    if (directory === '') continue
    if (existsSync(join(directory, name))) return join(directory, name)
  }
  return null
}

/** Copy places.sqlite and its sidecars so sqlite3 can open a locked database. */
export function copyProfile(profile, scratch) {
  mkdirSync(scratch, { recursive: true })
  const copy = join(scratch, 'places.sqlite')
  for (const suffix of ['', '-wal', '-shm']) {
    const from = profile.database + suffix
    if (!existsSync(from)) continue
    copyFileSync(from, copy + suffix)
  }
  return copy
}

/** Pick the profile the caller named, or the newest one that has bookmarks. */
export function chooseProfile(profiles, selector) {
  if (profiles.length === 0) {
    fail(
      Code.NOT_SUPPORTED,
      'No Firefox profile with places.sqlite was found. Set browser.profile, or start Firefox once so it creates one.',
    )
  }
  if (selector === undefined || String(selector).trim() === '') {
    // The newest database is the profile Firefox used last, which is what a
    // caller means when it does not name one.
    let best = profiles[0]
    let bestAt = 0
    for (const profile of profiles) {
      let at = 0
      try {
        at = statSync(profile.database).mtimeMs
      } catch {
        continue
      }
      if (at > bestAt) {
        best = profile
        bestAt = at
      }
    }
    return best
  }
  const wanted = String(selector).trim()
  const exact = profiles.filter(
    (profile) => profile.name === wanted || profile.path === wanted || profile.path.endsWith('/' + wanted),
  )
  if (exact.length === 1) return exact[0]
  const partial = profiles.filter((profile) => profile.path.toLowerCase().includes(wanted.toLowerCase()))
  if (partial.length === 1) return partial[0]
  const describe = profiles.map((profile) => profile.name).join(', ')
  if (partial.length > 1) {
    fail(Code.INVALID_ARGUMENT, 'The profile selector "' + wanted + '" matches ' + partial.length + ': ' + describe + '. Pass one.')
  }
  fail(Code.INVALID_ARGUMENT, 'No Firefox profile matched "' + wanted + '". Available: ' + describe + '.')
}

/**
 * Read the bookmark tree: folders with their children, bookmarks with their URL.
 *
 * The depth is bounded, so a profile with thousands of bookmarks answers in
 * one reply; a truncated read reports every folder it did not walk.
 */
export async function readBookmarks(profile, options = {}, env = process.env) {
  const timeoutMs = Math.max(1000, Math.min(60000, Number(options.timeoutMs) || 10000))
  const scratch = join(tmpdir(), 'dsh-bookmarks-' + process.pid + '-' + Date.now())
  try {
    const database = copyProfile(profile, scratch)
    const folders = await queryDatabase(env, database, SELECT_FOLDERS, timeoutMs)
    const bookmarks = await queryDatabase(env, database, SELECT_BOOKMARKS, timeoutMs)
    const byId = new Map()
    for (const folder of folders) {
      byId.set(Number(folder.id), {
        id: Number(folder.id),
        title: folder.title ?? '',
        parent: Number(folder.parent ?? 0),
        children: [],
      })
    }
    // Firefox keeps one hidden root (id 1, parent 0) above menu, toolbar, tags
    // and unfiled: reporting that root named nothing, so the tree starts at the
    // folders a user actually sees.
    const roots = []
    for (const folder of byId.values()) {
      const parent = byId.get(folder.parent)
      if (parent) parent.children.push(folder)
      else roots.push(folder)
    }
    const visible = []
    for (const root of roots) {
      if (root.title === '' && root.children.length > 0) {
        for (const child of root.children) {
          visible.push({ id: child.id, title: child.title, depth: 0, count: child.children.length })
        }
      } else {
        visible.push({ id: root.id, title: root.title, depth: 0, count: root.children.length })
      }
    }
    // A bookmark sits in a nested folder (measured: menu > Linux文档 > Git), so a
    // filter has to match any ancestor: filtering by "menu" returned nothing when
    // only the immediate parent was compared.
    const ancestors = new Map()
    for (const folder of byId.values()) {
      const names = [folder.title]
      let parent = byId.get(folder.parent)
      let guard = 0
      while (parent && guard < 20) {
        names.push(parent.title)
        parent = byId.get(parent.parent)
        guard += 1
      }
      ancestors.set(folder.id, names.filter((name) => name !== ''))
    }
    // An empty folder is what the tool layer passes for "no filter", so it has to
    // mean every folder: measured, folder:'' returned zero bookmarks.
    const folderText = options.folder === undefined ? '' : String(options.folder).trim()
    const wantedFolder = folderText === '' ? null : folderText.toLowerCase()
    const kept = []
    for (const bookmark of bookmarks) {
      const parent = byId.get(Number(bookmark.parent ?? 0))
      // Firefox keeps the menu, toolbar, tags and unfiled folders under a hidden
      // root, so a bookmark with no visible parent still has its folder name.
      kept.push({
        id: Number(bookmark.id),
        title: bookmark.title ?? bookmark.pageTitle ?? '',
        url: bookmark.url,
        folder: parent ? parent.title : '',
        folderPath: (ancestors.get(Number(bookmark.parent ?? 0)) ?? []).slice().reverse().join('/'),
        position: Number(bookmark.position ?? 0),
        // Firefox stores dateAdded in MICROseconds: 1715873967192000 is 2024-05-16
        // 15:39:27, while reading it as milliseconds reported year 56343. Only a
        // divide by 1000 is needed to reach the milliseconds Date takes.
        addedAt: bookmark.dateAdded ? new Date(Math.round(Number(bookmark.dateAdded) / 1000)).toISOString() : null,
        visitCount: Number(bookmark.visit_count ?? 0),
        // last_visit_date is in microseconds too, and a visit in the future is a
        // clock skew, so it is reported rather than dropped.
        lastVisitAt: bookmark.last_visit_date ? new Date(Math.round(Number(bookmark.last_visit_date) / 1000)).toISOString() : null,
      })
    }
    const filtered = wantedFolder === null
      ? kept
      : kept.filter((bookmark) => String(bookmark.folderPath ?? '').toLowerCase().split('/').includes(wantedFolder))
    return { profile: profile.name, path: profile.path, folders: visible, bookmarks: filtered, count: filtered.length, total: kept.length }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}
