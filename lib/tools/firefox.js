/**
 * hypr_firefox: the rest of a Firefox profile.
 * @module dsh-hyprland/tools/firefox
 */
import { Code, fail } from '../core/errors.js'
import { guard, OUTPUT_SCHEMA, renderValue, toolParameters } from './helpers.js'
import { chooseProfile, findProfiles } from '../browser/bookmarks.js'
import * as firefox from '../browser/firefox.js'

const ACTIONS = ['profile', 'session', 'formhistory', 'prefs', 'permissions', 'cookies', 'extensions', 'favicons', 'zoom', 'certificates']

const DESCRIPTION =
  'Read the rest of a Firefox profile: the tabs open right now, the form history, the preferences, site permissions, ' +
  'cookies, addons, stored icons, per-site zoom and certificate overrides. Firefox publishes none of this to a page ' +
  '(window.Places and ChromeUtils are undefined in content context and about: pages cannot be navigated to remotely), ' +
  'so the profile files are the only way in, copied first because they are locked while Firefox runs. Read only: a ' +
  'write would race with the running Firefox and could lose data. A password is never readable, because logins.json ' +
  'is encrypted. "cookies" leaves out the value unless includeValues is true, because a value is a credential.'

/** Every action, and the function that answers it. */
const readers = {
  profile: (profile) => firefox.readProfile(profile),
  session: (profile) => firefox.readSession(profile),
  formhistory: (profile, args, env) => firefox.readFormHistory(profile, { query: args.query, field: args.field, limit: args.maxResults }, env),
  prefs: (profile, args) => firefox.readPrefs(profile, { query: args.query, limit: args.maxResults }),
  permissions: (profile, args, env) => firefox.readPermissions(profile, { query: args.query, limit: args.maxResults }, env),
  cookies: (profile, args, env) => firefox.readCookies(profile, { host: args.host, includeValues: args.includeValues === true, limit: args.maxResults }, env),
  extensions: (profile, args) => firefox.readExtensions(profile, { type: args.type }),
  favicons: (profile, args, env) => firefox.readFavicons(profile, { query: args.query, limit: args.maxResults }, env),
  zoom: (profile, args, env) => firefox.readZoom(profile, { limit: args.maxResults }, env),
  certificates: (profile) => firefox.readCertificates(profile),
}

export function createFirefoxTool(toolkit) {
  const { service } = toolkit
  return {
    name: 'hypr_firefox',
    description: DESCRIPTION,
    parameters: toolParameters({
      action: { type: 'string', enum: ACTIONS, required: true, description: 'What to read.' },
      profile: { type: 'string', description: 'The Firefox profile name or path; omitted uses the one Firefox used last.' },
      query: { type: 'string', description: 'formhistory / prefs / permissions / favicons: keep the entries whose name or value contains this text.' },
      field: { type: 'string', description: 'formhistory: keep one field name, e.g. email or searchbar-history.' },
      host: { type: 'string', description: 'cookies: keep one site, e.g. github.com.' },
      type: { type: 'string', description: 'extensions: keep one addon type, e.g. theme or extension.' },
      includeValues: { type: 'boolean', description: 'cookies: include the cookie value, which is a credential (default false).' },
      maxResults: { type: 'integer', description: 'Maximum rows to return (default per action).' },
    }),
    output: { schema: OUTPUT_SCHEMA, render: renderValue },
    async execute(args, exec) {
      return guard(async () => {
        const env = service.env ?? process.env
        const action = String(args.action ?? '')
        if (!ACTIONS.includes(action)) fail(Code.INVALID_ARGUMENT, 'Unknown action "' + action + '". Use: ' + ACTIONS.join(', ') + '.')
        const profile = chooseProfile(findProfiles(env), args.profile ?? service.config.browser?.profile)
        const value = await readers[action](profile, args, env)
        return { action, profile: profile.name, ...value }
      })
    },
  }
}