/**
 * hypr_bookmarks: read and open the Firefox profile's bookmarks.
 * @module dsh-hyprland/tools/bookmarks
 */
import { Code, fail } from '../core/errors.js'
import { OUTPUT_SCHEMA, guard, optionalInteger, renderValue, toolParameters } from './helpers.js'
import { chooseProfile, findProfiles, readBookmarks } from '../browser/bookmarks.js'

const DESCRIPTION =
  'Read the bookmarks of a Firefox profile from places.sqlite, and open one. Firefox publishes bookmarks to a page ' +
  'over nothing: window.Places and ChromeUtils are undefined in content context and about:bookmarks cannot be ' +
  'navigated to remotely, so the profile database is the only way in. The database is copied first, because it is ' +
  'locked while Firefox runs. "list" returns the folders and bookmarks, "search" matches a title or URL, and ' +
  '"open" navigates to one through hypr_browser. Reading only: a write would race with the running Firefox.'

export function createBookmarksTool(toolkit) {
  const { service, llm } = toolkit
  return {
    name: 'hypr_bookmarks',
    description: DESCRIPTION,
    parameters: toolParameters({
      action: { type: 'string', enum: ['list', 'search', 'open', 'profiles'], required: true, description: 'The bookmark operation.' },
      folder: { type: 'string', description: 'list: keep one folder; a nested path such as menu or Linux文档 matches any ancestor.' },
      query: { type: 'string', description: 'search: the text a title or URL has to contain. open: the bookmark to open.' },
      url: { type: 'string', description: 'open: an exact URL instead of a query.' },
      index: { type: 'integer', description: 'open: which match to use (default 0); search returns every match, so it ignores index.' },
      profile: { type: 'string', description: 'The Firefox profile name or path; omitted uses the one Firefox used last.' },
      maxResults: { type: 'integer', description: 'Maximum bookmarks to return (default 200).' },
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
        const max = optionalInteger(args.maxResults, 200, 'maxResults', 5000)
        if (args.action === 'list') {
          const value = await readBookmarks(profile, { folder: args.folder }, env)
          return { action: 'list', ...value, bookmarks: value.bookmarks.slice(0, max), truncated: value.count > max }
        }
        const value = await readBookmarks(profile, {}, env)
        const wanted = String(args.query ?? '').trim()
        if (wanted === '' && typeof args.url !== 'string') fail(Code.INVALID_ARGUMENT, 'search needs query, and open needs query or url.')
        const lower = wanted.toLowerCase()
        const matches = value.bookmarks.filter((bookmark) =>
          typeof args.url === 'string'
            ? bookmark.url === args.url
            : String(bookmark.title).toLowerCase().includes(lower) || String(bookmark.url).toLowerCase().includes(lower),
        )
        if (args.action === 'search') {
          return { action: 'search', query: wanted, count: matches.length, bookmarks: matches.slice(0, max), truncated: matches.length > max }
        }
        const index = Number(args.index ?? 0)
        const chosen = matches[index]
        if (!chosen) {
          const available = matches.map((bookmark) => bookmark.title).join(', ')
          // A url match names the url, not the empty query: measuring with url
          // reported 'No bookmark matched ""', which names nothing.
          const asked = typeof args.url === 'string' ? args.url : wanted
          fail(Code.INVALID_ARGUMENT, matches.length === 0
            ? 'No bookmark matched "' + asked + '". Call action:"list" to see them.'
            : 'There are ' + matches.length + ' matches, so index ' + index + ' is out of range. Available: ' + available + '.')
        }
        if (service.config.dryRun) return { dryRun: true, would: { action: 'open', url: chosen.url, title: chosen.title } }
        const opened = await service.browser.goto(chosen.url, { signal: exec.signal })
        // A bookmark can redirect (measured: wiki.hyprland.org lands on
        // wiki.hypr.land), so the final URL is reported separately instead of
        // letting a caller believe the page is where the bookmark said.
        return { action: 'open', title: chosen.title, url: chosen.url, matches: matches.length, ...opened }
      })
    },
  }
}