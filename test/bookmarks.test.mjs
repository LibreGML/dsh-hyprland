/**
 * Bookmarks: the profile lookup, the tree walk and the folder matching.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { chooseProfile, findProfiles, readBookmarks } from '../lib/browser/bookmarks.js'

const root = mkdtempSync(join(tmpdir(), 'dsh-bm-'))
const profileDir = join(root, '.config', 'mozilla', 'firefox', 'abc123.default-release')
mkdirSync(profileDir, { recursive: true })
const database = join(profileDir, 'places.sqlite')
const env = { ...process.env, HOME: root }

// The real schema: a hidden root (id 1, parent 0) above menu, toolbar, tags,
// unfiled and mobile, and one nested folder with bookmarks under menu.
execFileSync('sqlite3', [database, [
  'CREATE TABLE moz_places (id INTEGER PRIMARY KEY, url TEXT, title TEXT, visit_count INTEGER, last_visit_date INTEGER);',
  'CREATE TABLE moz_bookmarks (id INTEGER PRIMARY KEY, type INTEGER, fk INTEGER, parent INTEGER, position INTEGER, title TEXT, dateAdded INTEGER, lastModified INTEGER);',
  "INSERT INTO moz_bookmarks VALUES (1,2,NULL,0,0,'',0,0),(2,2,NULL,1,0,'menu',0,0),(3,2,NULL,1,1,'toolbar',0,0),(4,2,NULL,1,2,'tags',0,0),(5,2,NULL,1,3,'unfiled',0,0),(6,2,NULL,1,4,'mobile',0,0);",
  "INSERT INTO moz_bookmarks VALUES (12,2,NULL,2,0,'Linux文档',0,0),(28,2,NULL,12,0,'Git',0,0);",
  "INSERT INTO moz_places VALUES (100,'https://wiki.hyprland.org/',NULL,7,1700000000000000),(101,'https://learngitbranching.js.org/',NULL,0,NULL),(102,'https://example.com/git',NULL,0,NULL);",
  "INSERT INTO moz_bookmarks VALUES (200,1,100,12,0,'Hyprland Wiki',1700000000000000,1700000000000000),(201,1,101,28,0,'Learn Git Branching',1700000000000000,1700000000000000),(202,1,102,28,1,'Git Reference',1700000000000000,1700000000000000);",
].join(' ')])

test('every profile with a places.sqlite is found', () => {
  const profiles = findProfiles(env)
  assert.equal(profiles.length, 1)
  assert.equal(profiles[0].name, 'abc123.default-release')
  assert.equal(profiles[0].database, database)
})

test('the newest profile is chosen when none is named', () => {
  assert.equal(chooseProfile(findProfiles(env)).name, 'abc123.default-release')
  assert.equal(chooseProfile(findProfiles(env), 'abc123.default-release').name, 'abc123.default-release')
  assert.equal(chooseProfile(findProfiles(env), 'default-release').name, 'abc123.default-release')
})

test('an unknown profile is an error with the available ones', () => {
  assert.throws(() => chooseProfile(findProfiles(env), 'no-such-profile'), (error) => {
    assert.equal(error.code, 'INVALID_ARGUMENT')
    assert.match(error.message, /abc123\.default-release/)
    return true
  })
})

test('no profile at all is NOT_SUPPORTED, not an empty list', () => {
  const empty = mkdtempSync(join(tmpdir(), 'dsh-nobm-'))
  assert.throws(() => chooseProfile(findProfiles({ ...process.env, HOME: empty })), (error) => {
    assert.equal(error.code, 'NOT_SUPPORTED')
    assert.match(error.message, /places\.sqlite/)
    return true
  })
  rmSync(empty, { recursive: true, force: true })
})

test('the tree carries folders, URLs and the folder path', async () => {
  const value = await readBookmarks(findProfiles(env)[0], {}, env)
  assert.equal(value.count, 3)
  // The hidden root is not reported as a folder.
  assert.deepEqual(value.folders.map((folder) => folder.title), ['menu', 'toolbar', 'tags', 'unfiled', 'mobile'])
  const hyprland = value.bookmarks.find((bookmark) => bookmark.title === 'Hyprland Wiki')
  assert.equal(hyprland.url, 'https://wiki.hyprland.org/')
  assert.equal(hyprland.folder, 'Linux文档')
  assert.equal(hyprland.folderPath, 'menu/Linux文档')
  assert.equal(hyprland.visitCount, 7)
  assert.ok(hyprland.lastVisitAt, 'the last visit is not reported')
  const git = value.bookmarks.find((bookmark) => bookmark.title === 'Git Reference')
  // A title with no moz_places title falls back to the bookmark title.
  assert.equal(git.title, 'Git Reference')
  // Never visited: visitCount 0 and no last visit, not a 1970 date.
  assert.equal(git.visitCount, 0)
  assert.equal(git.lastVisitAt, null)
})

test('a folder filter matches any ancestor, not just the parent', async () => {
  const profile = findProfiles(env)[0]
  // Measured: every bookmark lives under menu > Linux文档 > Git, so comparing
  // only the immediate parent made folder:'menu' return nothing.
  assert.equal((await readBookmarks(profile, { folder: 'menu' }, env)).count, 3)
  // Linux文档 holds the Git folder too, so its subtree has all three.
  assert.equal((await readBookmarks(profile, { folder: 'Linux文档' }, env)).count, 3)
  assert.equal((await readBookmarks(profile, { folder: 'Git' }, env)).count, 2)
  assert.equal((await readBookmarks(profile, { folder: 'toolbar' }, env)).count, 0)
  assert.equal((await readBookmarks(profile, { folder: 'MENU' }, env)).count, 3, 'the match is case-insensitive')
  assert.equal((await readBookmarks(profile, { folder: 'no-such' }, env)).count, 0)
})

test.after(() => rmSync(root, { recursive: true, force: true }))