/**
 * hypr_bookmarks / hypr_history open: the final URL after a redirect.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createBookmarksTool } from '../lib/tools/bookmarks.js'
import { createHistoryTool } from '../lib/tools/history.js'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'

const root = mkdtempSync(join(tmpdir(), 'dsh-opent-'))
const profileDir = join(root, '.config', 'mozilla', 'firefox', 'p.default-release')
mkdirSync(profileDir, { recursive: true })
const env = { ...process.env, HOME: root }
const database = join(profileDir, 'places.sqlite')

// The real tree: a bookmark and a page, both on the URL that redirects.
execFileSync('sqlite3', [database, [
  'CREATE TABLE moz_places (id INTEGER PRIMARY KEY, url TEXT, title TEXT, visit_count INTEGER, last_visit_date INTEGER, hidden INTEGER DEFAULT 0, typed INTEGER DEFAULT 0, frecency INTEGER DEFAULT 0);',
  'CREATE TABLE moz_bookmarks (id INTEGER PRIMARY KEY, type INTEGER, fk INTEGER, parent INTEGER, position INTEGER, title TEXT, dateAdded INTEGER, lastModified INTEGER);',
  'CREATE TABLE moz_historyvisits (id INTEGER PRIMARY KEY, from_visit INTEGER, place_id INTEGER, visit_date INTEGER, visit_type INTEGER, session INTEGER, source INTEGER);',
  "INSERT INTO moz_bookmarks VALUES (1,2,NULL,0,0,'',0,0),(2,2,NULL,1,0,'menu',0,0);",
  "INSERT INTO moz_bookmarks VALUES (12,2,NULL,2,0,'Docs',0,0),(200,1,100,12,0,'Hyprland Wiki',1715873967192000,1715873967192000);",
  "INSERT INTO moz_places VALUES (100,'https://wiki.hyprland.org/start/',NULL,3,1715873967192000,0,0,10);",
  'INSERT INTO moz_historyvisits VALUES (10,NULL,100,1715873967192000,1,0,0);',
].join(' ')])

/** A fake browser that redirects, as wiki.hyprland.org does. */
const service = {
  env,
  config: { browser: {}, dryRun: false },
  browser: {
    async goto(url) {
      // Measured: the bookmark redirects to another host.
      return {
        action: 'open',
        url,
        navigatedTo: url.replace('wiki.hyprland.org', 'wiki.hypr.land'),
        id: 'ctx',
      }
    },
  },
}
const toolkit = { service, llm: { resolveModelInfo: () => Promise.resolve(undefined) }, config: {} }

test('bookmarks open reports the final URL after a redirect', async () => {
  const tool = createBookmarksTool(toolkit)
  const value = await tool.execute({ action: 'open', query: 'Hyprland Wiki' }, {})
  assert.equal(value.url, 'https://wiki.hyprland.org/start/')
  // The page is not where the bookmark said, so the final URL is reported too.
  assert.equal(value.navigatedTo, 'https://wiki.hypr.land/start/')
  assert.equal(value.title, 'Hyprland Wiki')
  assert.equal(value.matches, 1)
})

test('history open reports the final URL too', async () => {
  const tool = createHistoryTool(toolkit)
  const value = await tool.execute({ action: 'open', url: 'https://wiki.hyprland.org/start/' }, {})
  assert.equal(value.url, 'https://wiki.hyprland.org/start/')
  assert.equal(value.navigatedTo, 'https://wiki.hypr.land/start/')
})

test('an out-of-range index names the matches instead of opening one', async () => {
  const tool = createBookmarksTool(toolkit)
  await assert.rejects(() => tool.execute({ action: 'open', query: 'Hyprland Wiki', index: 5 }, {}), (error) => {
    assert.equal(error.code, 'INVALID_ARGUMENT')
    assert.match(error.message, /index 5 is out of range/)
    return true
  })
})

test('dryRun opens nothing and names what it would open', async () => {
  const dry = { ...service, config: { browser: {}, dryRun: true } }
  const tool = createBookmarksTool({ ...toolkit, service: dry })
  const value = await tool.execute({ action: 'open', query: 'Hyprland Wiki' }, {})
  assert.equal(value.dryRun, true)
  assert.equal(value.would.url, 'https://wiki.hyprland.org/start/')
  assert.equal(value.would.title, 'Hyprland Wiki')
})

test.after(() => rmSync(root, { recursive: true, force: true }))