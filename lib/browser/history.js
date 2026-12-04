/**
 * Firefox history, read from places.sqlite.
 *
 * The same database the bookmarks come from: moz_places holds one row per URL
 * (1705 measured here) and moz_historyvisits one row per visit (3610 measured),
 * with visit_date in microseconds. Firefox publishes neither to a page, so the
 * profile database is the only way in, and it is copied first because it is
 * locked while Firefox runs.
 * @module dsh-hyprland/browser/history
 */
import { Code, fail } from '../core/errors.js'
import { copyProfile, queryDatabase } from './bookmarks.js'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * One visit, joined with the page it belongs to.
 *
 * hidden rows are skipped: Firefox keeps them for its own use and never shows
 * them, so reporting one would surprise a caller. visit_type 1 is a link, 2 a
 * typed address, 3 a bookmark, 4 an embedded frame and 5 a download.
 */
const SELECT_VISITS =
  'SELECT v.id, v.visit_date, v.visit_type, v.from_visit, p.url, p.title, ' +
  'p.visit_count, p.frecency ' +
  'FROM moz_historyvisits v JOIN moz_places p ON v.place_id = p.id ' +
  'WHERE p.hidden = 0'

/** One URL, with the visit count and the last visit. */
const SELECT_PLACES =
  'SELECT p.id, p.url, p.title, p.visit_count, p.last_visit_date, p.typed, p.frecency ' +
  'FROM moz_places p ' +
  'WHERE p.hidden = 0 AND p.visit_count > 0'

const TRANSITIONS = { 1: 'link', 2: 'typed', 3: 'bookmark', 4: 'embed', 5: 'download', 6: 'redirect', 7: 'reload' }

/** A microsecond timestamp as an ISO string, or null. */
function microToIso(value) {
  // Firefox stores these in MICROseconds: 1796349238550170 is 2026-12-04, while
  // reading it as milliseconds reported year 58900.
  if (value === null || value === undefined) return null
  const micro = Number(value)
  if (!Number.isFinite(micro) || micro <= 0) return null
  return new Date(Math.round(micro / 1000)).toISOString()
}

/** Strip the trailing slash from a host, so one site groups as one. */
function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}


/**
 * Read the visit log, newest first.
 *
 * A visit is not a URL: one URL visited five times is five visits, and dedupe
 * collapses them to the newest one per URL when a caller asks for pages.
 */
export async function readVisits(profile, options = {}, env = process.env) {
  const timeoutMs = Math.max(1000, Math.min(60000, Number(options.timeoutMs) || 15000))
  const limit = Math.max(1, Math.min(100000, Number(options.limit) || 100))
  const scratch = join(tmpdir(), 'dsh-history-' + process.pid + '-' + Date.now())
  try {
    const database = copyProfile(profile, scratch)
    const rows = await queryDatabase(env, database, SELECT_VISITS + ' ORDER BY v.visit_date DESC', timeoutMs)
    const wanted = String(options.query ?? '').trim().toLowerCase()
    const since = options.since === undefined ? null : Number(options.since)
    const until = options.until === undefined ? null : Number(options.until)
    const seen = new Set()
    const visits = []
    let filtered = 0
    for (const row of rows) {
      const at = Number(row.visit_date ?? 0)
      if (since !== null && at < since) continue
      if (until !== null && at > until) continue
      const title = row.title ?? ''
      if (wanted !== '' && !String(title).toLowerCase().includes(wanted) && !String(row.url).toLowerCase().includes(wanted)) continue
      filtered += 1
      // dedupe keeps the newest visit per URL, which is what "my history" means;
      // without it a page visited ten times fills the whole reply.
      if (options.dedupe === true) {
        if (seen.has(row.url)) continue
        seen.add(row.url)
      }
      // matched counts every row the filter kept, not the rows returned: stopping
      // the count at the limit made truncated false while 3600 visits were left.
      if (visits.length >= limit) continue
      visits.push({
        id: Number(row.id),
        url: row.url,
        title: title,
        host: hostOf(row.url),
        visitedAt: microToIso(row.visit_date),
        transition: TRANSITIONS[Number(row.visit_type ?? 0)] ?? 'link',
        visitCount: Number(row.visit_count ?? 0),
        frecency: Number(row.frecency ?? 0),
      })
    }
    return { profile: profile.name, visits, count: visits.length, matched: filtered }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

/**
 * Read the pages themselves, most visited first.
 *
 * frecency is what Firefox itself sorts the address bar by, so `order:'frecency'`
 * is the order a user recognises.
 */
export async function readPages(profile, options = {}, env = process.env) {
  const timeoutMs = Math.max(1000, Math.min(60000, Number(options.timeoutMs) || 15000))
  const limit = Math.max(1, Math.min(100000, Number(options.limit) || 100))
  const scratch = join(tmpdir(), 'dsh-history-' + process.pid + '-' + Date.now())
  try {
    const database = copyProfile(profile, scratch)
    const order = options.order === 'frecency' ? 'p.frecency DESC' : 'p.visit_count DESC'
    const rows = await queryDatabase(env, database, SELECT_PLACES + ' ORDER BY ' + order, timeoutMs)
    const wanted = String(options.query ?? '').trim().toLowerCase()
    const host = String(options.host ?? '').trim().toLowerCase()
    const pages = []
    let matched = 0
    for (const row of rows) {
      if (wanted !== '' && !String(row.title ?? '').toLowerCase().includes(wanted) && !String(row.url).toLowerCase().includes(wanted)) continue
      if (host !== '' && !hostOf(row.url).toLowerCase().includes(host)) continue
      matched += 1
      // matched counts every page the filter kept, so a truncated reply says how
      // many were left rather than reporting the ones returned.
      if (pages.length >= limit) continue
      pages.push({
        id: Number(row.id),
        url: row.url,
        title: row.title ?? '',
        host: hostOf(row.url),
        visitCount: Number(row.visit_count ?? 0),
        typed: Number(row.typed ?? 0) > 0,
        frecency: Number(row.frecency ?? 0),
        lastVisitAt: microToIso(row.last_visit_date),
      })
    }
    return { profile: profile.name, pages, count: pages.length, matched }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}
