/**
 * hypr_history: read and open the Firefox profile's history.
 * @module dsh-hyprland/tools/history
 */
import { Code, fail } from '../core/errors.js'
import { guard, OUTPUT_SCHEMA, renderValue, toolParameters } from './helpers.js'
import { chooseProfile, findProfiles } from '../browser/bookmarks.js'
import { readPages, readVisits } from '../browser/history.js'

const DESCRIPTION =
  'Read the history of a Firefox profile from places.sqlite, and open one page. Firefox publishes neither bookmarks ' +
  'nor history to a page: window.Places and ChromeUtils are undefined in content context and about: pages cannot be ' +
  'navigated to remotely, so the profile database is the only way in. The database is copied first, because it is ' +
  'locked while Firefox runs. "visits" is the visit log newest first (one row per visit), "pages" is the URLs by ' +
  'visit count or by frecency (what the address bar ranks by), "search" matches a title, URL or host, and "open" ' +
  'navigates to one through hypr_browser. Reading only: a write would race with the running Firefox.'

export function createHistoryTool(toolkit) {
  const { service } = toolkit
  return {
    name: 'hypr_history',
    description: DESCRIPTION,
    parameters: toolParameters({
      action: { type: 'string', enum: ['visits', 'pages', 'search', 'open', 'profiles'], required: true, description: 'The history operation.' },
      query: { type: 'string', description: 'search: the text a title, URL or host has to contain. open: the page to open.' },
      url: { type: 'string', description: 'open: an exact URL instead of a query.' },
      host: { type: 'string', description: 'pages / search: keep one site, e.g. github.com (www. is ignored).' },
      since: { type: 'string', description: 'visits: only visits at or after this time, e.g. 2026-12-01 or 2h.' },
      until: { type: 'string', description: 'visits: only visits at or before this time.' },
      order: { type: 'string', enum: ['visits', 'frecency'], description: 'pages: sort by visit count (default) or by frecency, which is what the address bar ranks by.' },
      dedupe: { type: 'boolean', description: 'visits: keep only the newest visit per URL (default false, one row per visit).' },
      index: { type: 'integer', description: 'open: which match to use (default 0); search returns every match, so it ignores index.' },
      profile: { type: 'string', description: 'The Firefox profile name or path; omitted uses the one Firefox used last.' },
      maxResults: { type: 'integer', description: 'Maximum rows to return (default 50).' },
    }),
    output: { schema: OUTPUT_SCHEMA, render: renderValue },
    async execute(args, exec) {
      return guard(async () => {
        const env = service.env ?? process.env
        const profiles = findProfiles(env)
        if (args.action === 'profiles') {
          return { action: 'profiles', count: profiles.length, profiles: profiles.map((profile) => ({ name: profile.name, path: profile.path })) }
        }
        const profile = chooseProfile(profiles, args.profile ?? service.config.browser?.profile)
        const max = Math.max(1, Math.min(5000, Number(args.maxResults) || 50))
        const since = parseWhen(args.since)
        const until = parseWhen(args.until)
        if (args.action === 'visits') {
          const value = await readVisits(profile, { query: args.query, host: args.host, since, until, dedupe: args.dedupe === true, limit: max }, env)
          return { action: 'visits', ...value, truncated: value.matched > value.count }
        }
        if (args.action === 'pages') {
          const value = await readPages(profile, { query: args.query, host: args.host, order: args.order, limit: max }, env)
          return { action: 'pages', ...value, truncated: value.matched > value.count }
        }
        const value = await readPages(profile, { limit: 5000 }, env)
        const wanted = String(args.query ?? '').trim().toLowerCase()
        if (wanted === '' && typeof args.url !== 'string') fail(Code.INVALID_ARGUMENT, 'search needs query, and open needs query or url.')
        const matches = value.pages.filter((page) =>
          typeof args.url === 'string'
            ? page.url === args.url
            : String(page.title).toLowerCase().includes(wanted) || String(page.url).toLowerCase().includes(wanted),
        )
        if (args.action === 'search') {
          return { action: 'search', query: wanted, count: matches.length, pages: matches.slice(0, max), truncated: matches.length > max }
        }
        const index = Number(args.index ?? 0)
        const chosen = matches[index]
        if (!chosen) {
          const asked = typeof args.url === 'string' ? args.url : wanted
          const available = matches.map((page) => page.title || page.url).slice(0, 8).join(', ')
          fail(Code.INVALID_ARGUMENT, matches.length === 0
            ? 'No history page matched "' + asked + '". Call action:"pages" to see them.'
            : 'There are ' + matches.length + ' matches, so index ' + index + ' is out of range. Available: ' + available + '.')
        }
        if (service.config.dryRun) return { dryRun: true, would: { action: 'open', url: chosen.url, title: chosen.title } }
        const opened = await service.browser.goto(chosen.url, { signal: exec.signal })
        return { action: 'open', title: chosen.title, url: chosen.url, matches: matches.length, ...opened }
      })
    },
  }
}

/**
 * A time the caller named, in microseconds, or undefined.
 *
 * A bare number is seconds since the epoch (a date is not a millisecond count),
 * a duration like 2h or 30m is that far back, and a date is parsed as one.
 */
function parseWhen(value) {
  if (value === undefined || value === null) return undefined
  const text = String(value).trim()
  if (text === '') return undefined
  const duration = /^(\d+)\s*(s|m|h|d)$/i.exec(text)
  if (duration) {
    const units = { s: 1000, m: 60000, h: 3600000, d: 86400000 }
    return Date.now() * 1000 - Number(duration[1]) * units[duration[2].toLowerCase()] * 1000
  }
  // A plain number is seconds since the epoch, not a millisecond count: a date
  // such as 2026-12-01 reaches Date.parse, and 1764547200 reaches this.
  const parsed = Date.parse(text)
  if (!Number.isNaN(parsed)) return parsed * 1000
  const epoch = Number(text)
  if (Number.isFinite(epoch)) return epoch * 1000
  fail(Code.INVALID_ARGUMENT, 'since / until must be a date (2026-12-01) or a duration (2h, 30m).')
}