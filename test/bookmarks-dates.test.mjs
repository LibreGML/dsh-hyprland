/**
 * Bookmarks: dates in microseconds, and an empty filter means every folder.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { findProfiles, readBookmarks } from '../lib/browser/bookmarks.js'

const root = mkdtempSync(join(tmpdir(), 'dsh-bmd-'))
const profileDir = join(root, '.config', 'mozilla', 'firefox', 'p.default-release')
mkdirSync(profileDir, { recursive: true })
const database = join(profileDir, 'places.sqlite')
const env = { ...process.env, HOME: root }

// Real values from this machine: dateAdded 1715873967192000 is 2024-05-16 15:39:27,
// which reading as milliseconds would report as the year 56343.
execFileSync('sqlite3', [database, [
  'CREATE TABLE moz_places (id INTEGER PRIMARY KEY, url TEXT, title TEXT, visit_count INTEGER, last_visit_date INTEGER);',
  'CREATE TABLE moz_bookmarks (id INTEGER PRIMARY KEY, type INTEGER, fk INTEGER, parent INTEGER, position INTEGER, title TEXT, dateAdded INTEGER, lastModified INTEGER);',
  "INSERT INTO moz_bookmarks VALUES (1,2,NULL,0,0,'',0,0),(2,2,NULL,1,0,'menu',0,0),(3,2,NULL,1,1,'toolbar',0,0);",
  "INSERT INTO moz_bookmarks VALUES (12,2,NULL,2,0,'Linux文档',0,0);",
  "INSERT INTO moz_places VALUES (100,'https://wiki.hyprland.org/',NULL,7,1715873967192000);",
  "INSERT INTO moz_bookmarks VALUES (200,1,100,12,0,'Hyprland Wiki',1715873967192000,1780039073240000);",
].join(' ')])

test('dateAdded is microseconds, not milliseconds', async () => {
  const value = await readBookmarks(findProfiles(env)[0], {}, env)
  const bookmark = value.bookmarks[0]
  // Measured: dividing by 1000 twice reported year 56343 for this timestamp.
  assert.equal(bookmark.addedAt, '2024-05-16T15:39:27.192Z')
  // last_visit_date comes from moz_places (2024-05-16 here); lastModified is
  // a different column and is not what a visit means.
  assert.equal(bookmark.lastVisitAt, '2024-05-16T15:39:27.192Z')
  assert.ok(!bookmark.addedAt.startsWith('+0'), 'the date is in the far future')
})

test('an empty folder filter means every folder', async () => {
  const profile = findProfiles(env)[0]
  // Measured: folder:'' filtered by the empty string and returned 0 bookmarks.
  assert.equal((await readBookmarks(profile, { folder: '' }, env)).count, 1)
  assert.equal((await readBookmarks(profile, { folder: '   ' }, env)).count, 1)
  assert.equal((await readBookmarks(profile, { folder: undefined }, env)).count, 1)
  assert.equal((await readBookmarks(profile, { folder: 'menu' }, env)).count, 1)
  assert.equal((await readBookmarks(profile, { folder: 'no-such' }, env)).count, 0)
})

test.after(() => rmSync(root, { recursive: true, force: true }))