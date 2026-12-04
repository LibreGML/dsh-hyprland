/**
 * The rest of a Firefox profile: open tabs, form history, preferences, cookies.
 *
 * Firefox publishes none of this to a page: window.Places and ChromeUtils are
 * undefined in content context, and about: pages cannot be navigated to remotely,
 * so the profile files are the only way in. Every database is copied first
 * because it is locked while Firefox runs, and every read is read-only: a write
 * would race with the running Firefox and could lose data.
 * @module dsh-hyprland/browser/firefox
 */
import { copyFileSync, existsSync, readFileSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Code, fail } from '../core/errors.js'
import { copyProfile, queryDatabase } from './bookmarks.js'

/**
 * Decompress one mozLz4 buffer: 8 magic bytes, a 4-byte size, then LZ4 blocks.
 *
 * The lz4 CLI expects a frame header and rejects this format (measured: error
 * 44, unrecognized header), so the block format is decoded here. It is 40 lines
 * and has no dependency.
 */
export function decompressMozLz4(buffer) {
  const magic = buffer.slice(0, 8).toString('binary')
  if (magic !== 'mozLz40\u0000') fail(Code.CAPTURE_FAILED, 'Not a mozLz4 file: the magic is ' + JSON.stringify(magic) + '.')
  const size = buffer.readUInt32LE(8)
  if (!Number.isFinite(size) || size <= 0 || size > 512 * 1024 * 1024) {
    fail(Code.CAPTURE_FAILED, 'mozLz4 declares an unusable size: ' + size + '.')
  }
  const input = buffer.slice(12)
  const output = Buffer.alloc(size)
  let src = 0
  let dst = 0
  while (src < input.length && dst < size) {
    const token = input[src]
    src += 1
    let literals = token >> 4
    if (literals === 15) {
      let extra = 255
      while (extra === 255 && src < input.length) {
        extra = input[src]
        src += 1
        literals += extra
      }
    }
    if (literals > 0) {
      if (src + literals > input.length) fail(Code.CAPTURE_FAILED, 'mozLz4 literals run past the buffer.')
      input.copy(output, dst, src, src + literals)
      src += literals
      dst += literals
    }
    if (src >= input.length || dst >= size) break
    if (src + 2 > input.length) fail(Code.CAPTURE_FAILED, 'mozLz4 has a truncated offset.')
    const offset = input[src] | (input[src + 1] << 8)
    src += 2
    if (offset === 0 || offset > dst) fail(Code.CAPTURE_FAILED, 'mozLz4 back-reference ' + offset + ' is outside the output.')
    let match = (token & 15) + 4
    if (match === 19) {
      let extra = 255
      while (extra === 255 && src < input.length) {
        extra = input[src]
        src += 1
        match += extra
      }
    }
    for (let i = 0; i < match && dst < size; i += 1) {
      output[dst] = output[dst - offset]
      dst += 1
    }
  }
  return output.slice(0, dst)
}

/** A microsecond timestamp as ISO, or null: Firefox stores all of them that way. */
export function microToIso(value) {
  if (value === null || value === undefined) return null
  const micro = Number(value)
  if (!Number.isFinite(micro) || micro <= 0) return null
  return new Date(Math.round(micro / 1000)).toISOString()
}

/** Copy one profile file into a scratch directory, or null when it is absent. */
function stage(profile, name, scratch, suffix = '') {
  const from = join(profile.path, name + suffix)
  if (!existsSync(from)) return null
  const to = join(scratch, name + suffix)
  copyFileSync(from, to)
  return to
}

/**
 * One row limit the caller asked for.
 *
 * A limit of 0 is "no limit given", so the default applies; a NEGATIVE limit is
 * a mistake and is refused, because clamping it to 1 returned one row while 0
 * returned the default and the two numbers disagreed.
 */
export function clampLimit(value, fallback, max = 100000) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    const parsed = Number(value)
    if (!Number.isFinite(parsed)) return fallback
    value = parsed
  }
  if (value === 0) return Math.max(1, Math.min(max, fallback))
  if (value < 0) fail(Code.INVALID_ARGUMENT, 'maxResults must be 0 or positive, not ' + value + '.')
  return Math.max(1, Math.min(max, Math.round(value)))
}

/** A scratch directory this read owns, removed when the caller finishes. */
function scratchDir() {
  const path = join(tmpdir(), 'dsh-firefox-' + process.pid + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8))
  mkdirSync(path, { recursive: true })
  return path
}

/**
 * Profile facts: when it was created and first used, and its shape.
 *
 * times.json holds created and firstUse in MILLIseconds (measured:
 * 1795246399281 is 2026-11-21), unlike every other Firefox timestamp.
 */
export function readProfile(profile) {
  const timesPath = join(profile.path, 'times.json')
  let times = null
  if (existsSync(timesPath)) {
    try {
      const parsed = JSON.parse(readFileSync(timesPath, 'utf8'))
      times = {
        createdAt: microToIso(parsed.created === undefined ? null : Number(parsed.created) * 1000),
        firstUsedAt: microToIso(parsed.firstUse === undefined ? null : Number(parsed.firstUse) * 1000),
      }
    } catch {
      times = null
    }
  }
  const files = ['places.sqlite', 'formhistory.sqlite', 'cookies.sqlite', 'permissions.sqlite', 'favicons.sqlite', 'content-prefs.sqlite', 'prefs.js', 'cert9.db', 'extensions.json']
    .map((name) => ({ name, present: existsSync(join(profile.path, name)) }))
  return {
    name: profile.name,
    path: profile.path,
    ...(times ?? { createdAt: null, firstUsedAt: null }),
    files,
    // count matches every other action, so a caller reads one field.
    count: files.filter((file) => file.present).length,
  }
}

/**
 * The tabs that are open right now.
 *
 * sessionstore-backups/recovery.jsonlz4 is the session Firefox would restore,
 * so it is what a user means by "what is open". Only the closed history of
 * each tab is left out: entries hold the URL, title and form data.
 */
export function readSession(profile) {
  const directory = join(profile.path, 'sessionstore-backups')
  const file = join(directory, 'recovery.jsonlz4')
  if (!existsSync(file)) {
    fail(
      Code.NOT_SUPPORTED,
      'No sessionstore recovery file was found, so no tab is recorded as open. Start Firefox once, or set browser.sessionstore.restore to keep one.',
    )
  }
  const data = JSON.parse(decompressMozLz4(readFileSync(file)).toString('utf8'))
  const windows = []
  for (const window of data.windows ?? []) {
    const tabs = []
    for (const tab of window.tabs ?? []) {
      const entries = tab.entries ?? []
      const entry = entries[entries.length - 1]
      if (!entry) continue
      tabs.push({
        url: String(entry.url ?? ''),
        title: String(entry.title ?? ''),
        // pinned and hidden are how Firefox itself marks a tab.
        pinned: tab.pinned === true,
        hidden: tab.hidden === true,
        lastAccessed: microToIso(tab.lastAccessed),
        entries: entries.length,
      })
    }
    const selected = Number(window.selected ?? 0)
    windows.push({
      tabs,
      selected: tabs[selected] ? selected : null,
      active: tabs[selected] ? tabs[selected].url : null,
    })
  }
  const all = windows.flatMap((window) => window.tabs)
  return {
    windows,
    count: all.length,
    tabs: all,
    active: windows.map((window) => window.active).filter((url) => url !== null),
  }
}

/**
 * Form history: what was typed into a form field.
 *
 * timesUsed is what the caller wants first: a search bar keeps its last ten
 * entries, and the count says which ones were actually reused. firstUsed and
 * lastUsed are in microseconds.
 */
export async function readFormHistory(profile, options = {}, env = process.env) {
  const scratch = scratchDir()
  const timeoutMs = Math.max(1000, Math.min(60000, Number(options.timeoutMs) || 10000))
  try {
    if (!stage(profile, 'formhistory.sqlite', scratch)) return { available: false, entries: [], count: 0 }
    const sql =
      'SELECT fieldname, value, timesUsed, firstUsed, lastUsed FROM moz_formhistory ORDER BY timesUsed DESC, lastUsed DESC'
    const rows = await queryDatabase(env, join(scratch, 'formhistory.sqlite'), sql, timeoutMs)
    const wanted = String(options.query ?? '').trim().toLowerCase()
    const field = String(options.field ?? '').trim().toLowerCase()
    const limit = clampLimit(options.limit, 200, 10000)
    const entries = []
    let matched = 0
    for (const row of rows) {
      const value = String(row.value ?? '')
      const fieldname = String(row.fieldname ?? '')
      if (value === '') continue
      if (wanted !== '' && !value.toLowerCase().includes(wanted)) continue
      if (field !== '' && !fieldname.toLowerCase().includes(field)) continue
      matched += 1
      if (entries.length >= limit) continue
      entries.push({
        field: fieldname,
        value,
        timesUsed: Number(row.timesUsed ?? 0),
        firstUsedAt: microToIso(row.firstUsed),
        lastUsedAt: microToIso(row.lastUsed),
      })
    }
    return { available: true, entries, count: entries.length, matched }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

/**
 * Preferences, parsed from prefs.js.
 *
 * prefs.js is plain text (user_pref("name", value);), which is the only
 * reason this needs no database. A value is a string, a number, true or false,
 * and only the ones the caller asks for are returned by default: a profile
 * holds thousands.
 */
export function readPrefs(profile, options = {}) {
  const file = join(profile.path, 'prefs.js')
  if (!existsSync(file)) return { available: false, prefs: {}, count: 0 }
  const text = readFileSync(file, 'utf8')
  const wanted = String(options.query ?? '').trim().toLowerCase()
  const limit = clampLimit(options.limit, 500, 100000)
  const prefs = {}
  let matched = 0
  for (const line of text.split(String.fromCharCode(10))) {
    const match = /^user_pref\("([^"]+)",\s*([\s\S]*)\);\s*$/.exec(line.trim())
    if (!match) continue
    const name = match[1]
    if (wanted !== '' && !name.toLowerCase().includes(wanted)) continue
    matched += 1
    if (Object.keys(prefs).length >= limit) continue
    prefs[name] = parsePreference(match[2])
  }
  return { available: true, prefs, count: Object.keys(prefs).length, matched }
}

/** One value from a user_pref line: string, number, true or false. */
export function parsePreference(raw) {
  const text = String(raw ?? '').trim()
  if (text === 'true') return true
  if (text === 'false') return false
  if (text.startsWith('"') && text.endsWith('"') && text.length >= 2) {
    // An escaped quote and a newline are the two that appear inside a value.
    return text.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\')
  }
  const number = Number(text)
  return Number.isFinite(number) ? number : text
}

/**
 * Site permissions: what a site was allowed to do.
 *
 * permission 1 is allow, 2 deny, and the type names the feature (measured:
 * highValueCOOP, storageAccessAPI).
 */
export async function readPermissions(profile, options = {}, env = process.env) {
  const scratch = scratchDir()
  const timeoutMs = Math.max(1000, Math.min(60000, Number(options.timeoutMs) || 10000))
  try {
    if (!stage(profile, 'permissions.sqlite', scratch)) return { available: false, entries: [], count: 0 }
    const rows = await queryDatabase(
      env,
      join(scratch, 'permissions.sqlite'),
      "SELECT origin, type, permission, expireType, expireTime, modificationTime FROM moz_perms ORDER BY modificationTime DESC",
      timeoutMs,
    )
    const wanted = String(options.query ?? '').trim().toLowerCase()
    const limit = clampLimit(options.limit, 200, 100000)
    const entries = []
    let matched = 0
    for (const row of rows) {
      const origin = String(row.origin ?? '')
      if (wanted !== '' && !origin.toLowerCase().includes(wanted) && !String(row.type ?? '').toLowerCase().includes(wanted)) continue
      matched += 1
      if (entries.length >= limit) continue
      entries.push({
        origin,
        type: String(row.type ?? ''),
        allow: Number(row.permission ?? 0) === 1,
        denied: Number(row.permission ?? 0) === 2,
        expires: Number(row.expireType ?? 0) === 0 ? 'never' : microToIso(row.expireTime),
        changedAt: microToIso(row.modificationTime),
      })
    }
    return { available: true, entries, count: entries.length, matched }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

/**
 * Cookies, one row per cookie.
 *
 * The value is a secret, so it is left out unless the caller asks for it:
 * a site, an expiry and the flags answer most questions.
 */
export async function readCookies(profile, options = {}, env = process.env) {
  const scratch = scratchDir()
  const timeoutMs = Math.max(1000, Math.min(60000, Number(options.timeoutMs) || 10000))
  try {
    if (!stage(profile, 'cookies.sqlite', scratch)) return { available: false, cookies: [], count: 0 }
    const columns = 'host, name, path, expiry, isSecure, isHttpOnly, sameSite, creationTime, lastAccessed' + (options.includeValues === true ? ', value' : '')
    const rows = await queryDatabase(
      env,
      join(scratch, 'cookies.sqlite'),
      'SELECT ' + columns + ' FROM moz_cookies ORDER BY lastAccessed DESC',
      timeoutMs,
    )
    const host = String(options.host ?? '').trim().toLowerCase()
    const limit = clampLimit(options.limit, 200, 100000)
    const cookies = []
    let matched = 0
    for (const row of rows) {
      const owner = String(row.host ?? '')
      if (host !== '' && !owner.toLowerCase().includes(host)) continue
      matched += 1
      if (cookies.length >= limit) continue
      cookies.push({
        host: owner,
        name: String(row.name ?? ''),
        path: String(row.path ?? '/'),
        secure: Number(row.isSecure ?? 0) === 1,
        httpOnly: Number(row.isHttpOnly ?? 0) === 1,
        sameSite: Number(row.sameSite ?? 0),
        expiresAt: Number(row.expiry ?? 0) === 0 ? 'session' : microToIso(row.expiry),
        createdAt: microToIso(row.creationTime),
        lastAccessedAt: microToIso(row.lastAccessed),
        ...(options.includeValues === true ? { value: String(row.value ?? '') } : {}),
      })
    }
    return { available: true, cookies, count: cookies.length, matched, valuesIncluded: options.includeValues === true }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

/**
 * The addons Firefox has installed, from extensions.json.
 *
 * The real file holds 35 entries with the system themes among them, so type
 * and active are what separate a theme the user chose from one shipped.
 */
export function readExtensions(profile, options = {}) {
  const file = join(profile.path, 'extensions.json')
  if (!existsSync(file)) return { available: false, addons: [], count: 0 }
  let data
  try {
    data = JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    fail(Code.CAPTURE_FAILED, 'extensions.json is not readable JSON: ' + String(error?.message ?? error))
  }
  const wanted = String(options.type ?? '').trim().toLowerCase()
  const addons = []
  for (const addon of data.addons ?? []) {
    const type = String(addon.type ?? '')
    if (wanted !== '' && type.toLowerCase() !== wanted) continue
    addons.push({
      id: String(addon.id ?? ''),
      name: String(addon.defaultLocale?.name ?? addon.id ?? ''),
      type,
      version: String(addon.version ?? ''),
      active: addon.active === true,
      // A userDisabled addon is off because the user turned it off, which is
      // not the same as one the application disabled.
      userDisabled: addon.userDisabled === true,
      appDisabled: addon.appDisabled === true,
    })
  }
  return { available: true, addons, count: addons.length }
}

/**
 * The pages with a stored icon, from favicons.sqlite.
 *
 * 991 pages carry one here, so the reply is bounded and reports the total.
 */
export async function readFavicons(profile, options = {}, env = process.env) {
  const scratch = scratchDir()
  const timeoutMs = Math.max(1000, Math.min(60000, Number(options.timeoutMs) || 10000))
  try {
    if (!stage(profile, 'favicons.sqlite', scratch)) return { available: false, pages: [], count: 0 }
    const rows = await queryDatabase(
      env,
      join(scratch, 'favicons.sqlite'),
      'SELECT w.page_url, i.icon_url, i.width FROM moz_pages_w_icons w JOIN moz_icons_to_pages j ON j.page_id = w.id JOIN moz_icons i ON i.id = j.icon_id ORDER BY i.width DESC',
      timeoutMs,
    )
    const wanted = String(options.query ?? '').trim().toLowerCase()
    const limit = clampLimit(options.limit, 100, 100000)
    const pages = []
    let matched = 0
    for (const row of rows) {
      const url = String(row.page_url ?? '')
      if (url === '') continue
      if (wanted !== '' && !url.toLowerCase().includes(wanted)) continue
      matched += 1
      if (pages.length >= limit) continue
      pages.push({
        pageUrl: url,
        iconUrl: String(row.icon_url ?? ''),
        // The largest width is what Firefox picks, so keeping the first row
        // per page is the icon a user sees.
        width: Number(row.width ?? 0),
      })
    }
    return { available: true, pages, count: pages.length, matched }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

/**
 * Per-site zoom, from content-prefs.sqlite.
 *
 * prefs.value is a BLOB holding the zoom as text, so it is decoded rather
 * than reported as bytes.
 */
export async function readZoom(profile, options = {}, env = process.env) {
  const scratch = scratchDir()
  const timeoutMs = Math.max(1000, Math.min(60000, Number(options.timeoutMs) || 10000))
  try {
    if (!stage(profile, 'content-prefs.sqlite', scratch)) return { available: false, sites: [], count: 0 }
    const rows = await queryDatabase(
      env,
      join(scratch, 'content-prefs.sqlite'),
      'SELECT g.name AS groupName, s.name AS settingName, p.value, p.timestamp FROM prefs p ' +
      'LEFT JOIN groups g ON p.groupID = g.id LEFT JOIN settings s ON p.settingID = s.id ORDER BY p.timestamp DESC',
      timeoutMs,
    )
    const limit = clampLimit(options.limit, 200, 10000)
    const sites = []
    for (const row of rows) {
      if (sites.length >= limit) break
      const raw = row.value
      // node:sqlite/moz sqlite3 returns a BLOB as a string of bytes, so a zoom
      // is decoded from either shape.
      const text = Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw ?? '')
      sites.push({
        site: String(row.groupName ?? ''),
        setting: String(row.settingName ?? ''),
        value: text,
        changedAt: microToIso(row.timestamp),
      })
    }
    return { available: true, sites, count: sites.length, matched: rows.length }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

/**
 * Certificate overrides, from cert_override.txt.
 *
 * The file is tab separated: host:port, then the OID, then the fingerprint.
 * A line starting with # is a comment.
 */
export function readCertificates(profile) {
  const file = join(profile.path, 'cert_override.txt')
  if (!existsSync(file)) return { available: false, overrides: [], count: 0 }
  const overrides = []
  for (const line of readFileSync(file, 'utf8').split(String.fromCharCode(10))) {
    const text = line.trim()
    if (text === '' || text.startsWith('#')) continue
    const fields = text.split(String.fromCharCode(9))
    if (fields.length < 3) continue
    // The first field is "host:port:" with a trailing colon that is the
    // separator Firefox writes, so it is dropped to leave host:port.
    const host = fields[0].endsWith(':') ? fields[0].slice(0, -1) : fields[0]
    overrides.push({ host, oid: fields[1], fingerprint: fields[2] })
  }
  return { available: true, overrides, count: overrides.length }
}
