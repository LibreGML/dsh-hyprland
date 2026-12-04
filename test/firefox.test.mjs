/**
 * Firefox profile: LZ4, preferences and the readers that copy a database.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { deflateSync } from 'node:zlib'
import { findProfiles } from '../lib/browser/bookmarks.js'
import * as ff from '../lib/browser/firefox.js'
import * as state from '../lib/hypr/state.js'
import * as helpers from '../lib/tools/helpers.js'

const root = mkdtempSync(join(tmpdir(), 'dsh-ffx-'))
const profileDir = join(root, '.config', 'mozilla', 'firefox', 'p.default-release')
mkdirSync(profileDir, { recursive: true })
const env = { ...process.env, HOME: root }
const profile = { name: 'p.default-release', path: profileDir, database: join(profileDir, 'places.sqlite') }

/** Build one mozLz4 buffer the same way Firefox writes it. */
function mozLz4(text) {
  const raw = Buffer.from(text, 'utf8')
  // The block format: one literal-only sequence, then a 4-byte end marker.
  const header = Buffer.alloc(4)
  header.writeUInt32LE(raw.length, 0)
  const token = raw.length < 15 ? raw.length << 4 : 0xf0
  const extra = []
  if (raw.length >= 15) {
    let left = raw.length - 15
    while (left >= 255) {
      extra.push(255)
      left -= 255
    }
    extra.push(left)
  }
  return Buffer.concat([Buffer.from('mozLz40\u0000', 'binary'), header, Buffer.from([token]), Buffer.from(extra), raw])
}

test('decompressMozLz4 reads a literal-only block', () => {
  const short = mozLz4('hello')
  assert.equal(ff.decompressMozLz4(short).toString('utf8'), 'hello')
  // A literal run of 15 or more uses the extension bytes.
  const long = mozLz4('x'.repeat(400))
  assert.equal(ff.decompressMozLz4(long).toString('utf8').length, 400)
})

test('decompressMozLz4 reads a back-reference', () => {
  // "ab" then a match of 4 at offset 2 gives "ababab".
  const body = Buffer.from([0x22, 0x61, 0x62, 0x02, 0x00])
  // The header is 8 magic bytes plus a 4-byte size, not 8: an 8-byte size left
  // four zero bytes in the stream, which read as a back-reference of 0.
  const raw = Buffer.alloc(4)
  raw.writeUInt32LE(6, 0)
  const buffer = Buffer.concat([Buffer.from('mozLz40\u0000', 'binary'), raw, body])
  assert.equal(ff.decompressMozLz4(buffer).toString('utf8'), 'ababab')
})

test('a bad mozLz4 header or offset is a clear error', () => {
  assert.throws(() => ff.decompressMozLz4(Buffer.from('not-lz4-at-all')), (error) => {
    assert.equal(error.code, 'CAPTURE_FAILED')
    assert.match(error.message, /magic/)
    return true
  })
  // An offset larger than the output so far cannot be a back-reference.
  const raw = Buffer.alloc(4)
  raw.writeUInt32LE(6, 0)
  const body = Buffer.from([0x02, 0x61, 0xff, 0xff])
  const buffer = Buffer.concat([Buffer.from('mozLz40\u0000', 'binary'), raw, body])
  assert.throws(() => ff.decompressMozLz4(buffer), (error) => {
    assert.equal(error.code, 'CAPTURE_FAILED')
    assert.match(error.message, /back-reference/)
    return true
  })
})

test('timestamps are microseconds, and times.json is milliseconds', () => {
  assert.equal(ff.microToIso(1796349238550170), '2026-12-04T01:53:58.550Z')
  assert.equal(ff.microToIso(null), null)
  assert.equal(ff.microToIso(0), null)
  writeFileSync(join(profileDir, 'times.json'), JSON.stringify({ created: 1795246399281, firstUse: 1795246400134 }))
  const value = ff.readProfile(profile)
  // Measured: times.json holds milliseconds, so it is multiplied once.
  assert.equal(value.createdAt, '2026-11-21T07:33:19.281Z')
  assert.equal(value.firstUsedAt, '2026-11-21T07:33:20.134Z')
})

test('a preference keeps its type, and a quote survives', () => {
  // Measured: a string stays a string, so a homepage is not a number.
  assert.equal(ff.parsePreference('"https://example.com/"'), 'https://example.com/')
  assert.equal(ff.parsePreference('true'), true)
  assert.equal(ff.parsePreference('false'), false)
  assert.equal(ff.parsePreference('42'), 42)
  assert.equal(ff.parsePreference('1.25'), 1.25)
  // An escaped quote inside a value is the one that needs decoding.
  assert.equal(ff.parsePreference('"a\\"b"'), 'a"b')
})

test('prefs.js is read, filtered and bounded', () => {
  writeFileSync(join(profileDir, 'prefs.js'), [
    '// Mozilla User Preferences',
    'user_pref("browser.startup.homepage", "https://go.itab.link/");',
    'user_pref("browser.download.dir", "/home/u/Downloads");',
    'user_pref("browser.zoom.full", true);',
    'user_pref("toolkit.telemetry.enabled", false);',
    'user_pref("browser.zoom.siteSpecific", 1.25);',
  ].join(String.fromCharCode(10)))
  const all = ff.readPrefs(profile, { limit: 100 })
  assert.equal(all.count, 5)
  assert.equal(all.prefs['browser.startup.homepage'], 'https://go.itab.link/')
  assert.equal(all.prefs['browser.zoom.full'], true)
  assert.equal(all.prefs['browser.zoom.siteSpecific'], 1.25)
  const filtered = ff.readPrefs(profile, { query: 'zoom' })
  assert.equal(filtered.count, 2)
  assert.equal(filtered.matched, 2)
  const bounded = ff.readPrefs(profile, { limit: 2 })
  assert.equal(bounded.count, 2)
  // matched is every line that passed, not only the returned ones.
  assert.equal(bounded.matched, 5)
})

test('a missing prefs.js is reported, never an empty object alone', () => {
  const value = ff.readPrefs({ name: 'x', path: join(root, 'nowhere') })
  assert.equal(value.available, false)
  assert.equal(value.count, 0)
})

test('extensions.json lists the addons, and type filters them', () => {
  writeFileSync(join(profileDir, 'extensions.json'), JSON.stringify({
    addons: [
      { id: 't@mozilla.org', type: 'theme', version: '1.1', active: false, defaultLocale: { name: 'Lagoon' } },
      { id: 'e@x', type: 'extension', version: '2.0', active: true, defaultLocale: { name: 'uBlock' } },
    ],
  }))
  const all = ff.readExtensions(profile)
  assert.equal(all.count, 2)
  assert.equal(all.addons[0].name, 'Lagoon')
  assert.equal(all.addons[1].active, true)
  const themes = ff.readExtensions(profile, { type: 'theme' })
  assert.equal(themes.count, 1)
  assert.equal(themes.addons[0].type, 'theme')
})

test('certificate overrides skip the comment lines', () => {
  writeFileSync(join(profileDir, 'cert_override.txt'), [
    '# PSM Certificate Override Settings file',
    '# This is a generated file!  Do not edit.',
    'host.example:443:' + String.fromCharCode(9) + 'OID.2.16.840.1.101.3.4.2.1' + String.fromCharCode(9) + 'AB:CD:EF',
  ].join(String.fromCharCode(10)))
  const value = ff.readCertificates(profile)
  assert.equal(value.count, 1)
  assert.equal(value.overrides[0].host, 'host.example:443')
  assert.equal(value.overrides[0].fingerprint, 'AB:CD:EF')
})

test('the open tabs come from recovery.jsonlz4', () => {
  const backups = join(profileDir, 'sessionstore-backups')
  mkdirSync(backups, { recursive: true })
  const session = {
    windows: [{
      selected: 1,
      tabs: [
        { entries: [{ url: 'https://a.example/', title: 'A' }], pinned: true },
        { entries: [{ url: 'https://a.example/1', title: 'A1' }, { url: 'https://b.example/', title: 'B' }] },
      ],
    }],
  }
  writeFileSync(join(backups, 'recovery.jsonlz4'), mozLz4(JSON.stringify(session)))
  const value = ff.readSession(profile)
  assert.equal(value.count, 2)
  assert.equal(value.windows.length, 1)
  // The last entry is where a tab is, not the first.
  assert.equal(value.tabs[1].url, 'https://b.example/')
  assert.equal(value.tabs[1].title, 'B')
  assert.equal(value.tabs[0].pinned, true)
  assert.equal(value.active[0], 'https://b.example/')
})

test('a missing sessionstore says why, not an empty list', () => {
  assert.throws(() => ff.readSession({ name: 'x', path: join(root, 'nowhere') }), (error) => {
    assert.equal(error.code, 'NOT_SUPPORTED')
    assert.match(error.message, /sessionstore/)
    return true
  })
})

test('the profile reports the files it actually has', () => {
  const value = ff.readProfile(profile)
  assert.equal(value.files.length, 9)
  assert.equal(value.count, value.files.filter((file) => file.present).length)
  assert.ok(value.files.some((file) => file.name === 'prefs.js' && file.present))
})


test('a row limit of 0 means the default, and a negative one is refused', () => {
  // Measured: limit:0 returned the default while limit:-5 clamped to 1, so the
  // two numbers disagreed about what an unusable limit means.
  assert.equal(ff.clampLimit(0, 200), 200)
  assert.equal(ff.clampLimit(undefined, 200), 200)
  assert.equal(ff.clampLimit(null, 200), 200)
  // A value that is not a number at all is refused too: returning the default
  // hid the mistake, which is what every integer argument does now.
  assert.throws(() => ff.clampLimit('abc', 200), (error) => {
    assert.equal(error.code, 'INVALID_ARGUMENT')
    assert.match(error.message, /must be a number/)
    return true
  })
  assert.equal(ff.clampLimit(5, 200), 5)
  assert.equal(ff.clampLimit('7', 200), 7)
  assert.equal(ff.clampLimit(999999, 200), 100000)
  // A row count is a whole number: 3.7 used to round to 4, which guessed what
  // the caller meant, so it is refused now that every integer argument shares
  // optionalInteger.
  assert.throws(() => ff.clampLimit(3.7, 200), (error) => {
    assert.equal(error.code, 'INVALID_ARGUMENT')
    assert.match(error.message, /whole number/)
    return true
  })
  assert.throws(() => ff.clampLimit(-5, 200), (error) => {
    assert.equal(error.code, 'INVALID_ARGUMENT')
    assert.match(error.message, /maxResults/)
    return true
  })
})

test('the animation reply is flattened and sorted', async () => {
  // Measured: hyprctl answers one array per leaf, so 44 animations arrived as
  // [[{...},{...}]] and a caller reading .animations got undefined.
  const groups = [
    [
      { name: 'windows', enabled: true, overridden: true, speed: 6, bezier: 'wind', style: 'slide' },
      { name: 'border', enabled: false, overridden: false, speed: 1, bezier: '', style: '' },
    ],
    [{ name: 'fade', enabled: true, overridden: false, speed: 3, bezier: 'smoothOut', style: '' }],
  ]
  const fake = { async json() { return groups } }
  const value = await state.readAnimations(fake, {})
  assert.equal(value.count, 3)
  assert.equal(value.overridden, 1)
  // The leaves are sorted by name so the order is stable.
  assert.deepEqual(value.animations.map((a) => a.name), ['border', 'fade', 'windows'])
  const windows = value.animations.find((a) => a.name === 'windows')
  assert.equal(windows.speed, 6)
  assert.equal(windows.bezier, 'wind')
  assert.equal(windows.style, 'slide')
  assert.equal(value.animations.find((a) => a.name === 'border').enabled, false)
})

test('workspace rules are normalized, and windowrules cannot be listed', async () => {
  // Measured: hyprctl answers "unknown request" for windowrules and
  // layerrules on 0.57.2, so only workspace rules are read.
  const fake = {
    async json(command) {
      assert.equal(command, 'j/workspacerules')
      return [
        { workspaceString: 'special:S-term', enabled: true, persistent: true },
        { workspaceString: '2', enabled: false, persistent: false, onCreatedEmpty: 'kitty' },
      ]
    },
  }
  const value = await state.readWorkspaceRules(fake, {})
  assert.equal(value.count, 2)
  assert.equal(value.rules[0].workspace, 'special:S-term')
  assert.equal(value.rules[0].persistent, true)
  assert.equal(value.rules[1].enabled, false)
  assert.equal(value.rules[1].onCreatedEmpty, 'kitty')
  assert.equal(value.rules[0].onCreatedEmpty, null)
})
test('a signal and a timeout are integers, and a bad one is refused', () => {
  // Measured: signal:'abc' became Number('abc') and Hyprland read NaN as 0,
  // refusing "Invalid signal number 0" instead of naming the argument.
  assert.equal(helpers.optionalInteger(undefined, 15, 'signal'), 15)
  assert.equal(helpers.optionalInteger(0, 15, 'signal'), 15)
  assert.equal(helpers.optionalInteger(9, 15, 'signal'), 9)
  assert.equal(helpers.optionalInteger('9', 15, 'signal'), 9)
  assert.equal(helpers.optionalInteger(99, 15, 'signal', 64), 64)
  assert.throws(() => helpers.optionalInteger('abc', 15, 'signal'), (error) => {
    assert.equal(error.code, 'INVALID_ARGUMENT')
    assert.match(error.message, /"signal" must be a number/)
    return true
  })
  assert.throws(() => helpers.optionalInteger(1.5, 15, 'signal'), (error) => {
    assert.match(error.message, /whole number/)
    return true
  })
  // Measured: timeoutMs:-1 became the 100 ms floor, so a negative value is
  // refused rather than quietly waiting far less than the caller asked for.
  assert.throws(() => helpers.optionalInteger(-1, 5000, 'timeoutMs'), (error) => {
    assert.equal(error.code, 'INVALID_ARGUMENT')
    assert.match(error.message, /"timeoutMs" must be positive, not -1/)
    return true
  })
  assert.equal(helpers.optionalInteger(2000, 5000, 'timeoutMs', 60000), 2000)
})

test.after(() => rmSync(root, { recursive: true, force: true }))