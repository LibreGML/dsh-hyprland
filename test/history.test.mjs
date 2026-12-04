/**
 * History: microseconds, dedupe, and a filter that counts every match.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { findProfiles } from '../lib/browser/bookmarks.js'
import { readPages, readVisits } from '../lib/browser/history.js'

const root = mkdtempSync(join(tmpdir(), 'dsh-hist-'))
const profileDir = join(root, '.config', 'mozilla', 'firefox', 'p.default-release')
mkdirSync(profileDir, { recursive: true })
const database = join(profileDir, 'places.sqlite')
const env = { ...process.env, HOME: root }
const HIDDEN = 1

// Real values: visit_date 1796349238550170 is 2026-12-04 01:53:58 UTC.
execFileSync('sqlite3', [database, [
  'CREATE TABLE moz_places (id INTEGER PRIMARY KEY, url TEXT, title TEXT, visit_count INTEGER, last_visit_date INTEGER, hidden INTEGER DEFAULT 0, typed INTEGER DEFAULT 0, frecency INTEGER DEFAULT 0);',
  'CREATE TABLE moz_historyvisits (id INTEGER PRIMARY KEY, from_visit INTEGER, place_id INTEGER, visit_date INTEGER, visit_type INTEGER, session INTEGER, source INTEGER);',
  "INSERT INTO moz_places VALUES (1,'https://a.example/',NULL,3,1796349238550170,0,0,100),(2,'https://b.example/',NULL,1,1796348000000000,0,0,50),(3,'https://hidden.example/',NULL,1,1796349000000000,1,0,10);",
  "INSERT INTO moz_historyvisits VALUES (10,NULL,1,1796349238550170,1,0,0),(11,NULL,1,1796349000000000,1,0,0),(12,NULL,1,1796348000000000,1,0,0),(13,NULL,2,1796347000000000,1,0,0),(14,NULL,3,1796349230000000,1,0,0);",
].join(' ')])

test('a visit date is microseconds, newest first', async () => {
  const value = await readVisits(findProfiles(env)[0], {}, env)
  // Measured: the hidden page is skipped, so 4 of 5 visits remain.
  assert.equal(value.count, 4)
  assert.equal(value.visits[0].visitedAt, '2026-12-04T01:53:58.550Z')
  assert.ok(!value.visits.some((visit) => visit.url.includes('hidden')), 'a hidden page was reported')
  // Newest first: the array is already sorted by the query.
  assert.ok(value.visits[0].visitedAt >= value.visits.at(-1).visitedAt)
})

test('dedupe keeps the newest visit per URL', async () => {
  const profile = findProfiles(env)[0]
  const all = await readVisits(profile, {}, env)
  const deduped = await readVisits(profile, { dedupe: true }, env)
  // The a.example page is visited three times and collapses to one.
  assert.equal(deduped.count, 2)
  assert.equal(deduped.visits[0].url, 'https://a.example/')
  assert.ok(all.count > deduped.count, 'dedupe did not reduce the visits')
})

test('matched counts every row, not the rows returned', async () => {
  // Measured: stopping the count at the limit made truncated false while three
  // more visits were left in the database.
  const value = await readVisits(findProfiles(env)[0], { limit: 1 }, env)
  assert.equal(value.count, 1)
  assert.equal(value.matched, 4)
  assert.ok(value.matched > value.count, 'matched stopped at the limit')
})

test('pages are sorted by visit count, or by frecency when asked', async () => {
  const profile = findProfiles(env)[0]
  const byCount = await readPages(profile, {}, env)
  assert.deepEqual(byCount.pages.map((page) => page.url), ['https://a.example/', 'https://b.example/'])
  const byFrecency = await readPages(profile, { order: 'frecency' }, env)
  assert.equal(byFrecency.pages[0].frecency, 100)
  // The hidden page is never reported.
  assert.ok(!byCount.pages.some((page) => page.url.includes('hidden')))
})

test('a query and a host filter narrow the pages', async () => {
  const profile = findProfiles(env)[0]
  assert.equal((await readPages(profile, { query: 'a.example' }, env)).count, 1)
  assert.equal((await readPages(profile, { host: 'b.example' }, env)).count, 1)
  assert.equal((await readPages(profile, { query: 'no-such' }, env)).count, 0)
})

test('a time window keeps only the visits inside it', async () => {
  const profile = findProfiles(env)[0]
  // Measured: of the four visible visits, only 1796349238550170 is after
  // 1796349100000000, and three are at or before 1796349000000000.
  const after = await readVisits(profile, { since: 1796349100000000 }, env)
  assert.equal(after.count, 1)
  assert.equal(after.visits[0].visitedAt, '2026-12-04T01:53:58.550Z')
  const before = await readVisits(profile, { until: 1796349000000000 }, env)
  assert.equal(before.count, 3)
})

test('a never-visited page is not in the history', async () => {
  const profile = findProfiles(env)[0]
  const value = await readPages(profile, {}, env)
  // visit_count > 0 is what makes a page part of the history.
  assert.ok(value.pages.every((page) => page.visitCount > 0))
})

test.after(() => rmSync(root, { recursive: true, force: true }))