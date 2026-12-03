/**
 * hypr_app: why an application is not bridged, and how to bridge it.
 * @module dsh-hyprland/tools/app
 */
import { applications, busAddress, isEnabled, needsFor, relaunch, setEnabled, toolkitKey, TOOLKIT_ENV } from '../a11y/session.js'
import { Code, fail } from '../core/errors.js'
import { OUTPUT_SCHEMA, guard, renderValue, requireString, toolParameters } from './helpers.js'

const DESCRIPTION =
  'Explain and fix the accessibility bridge of GTK, Qt and Firefox applications. "status" lists every application ' +
  'with its toolkit, whether it is bridged and the exact environment it needs; "enable"/"disable" flip ' +
  'org.a11y.Status IsEnabled at runtime (recorded in the ledger, so hypr_config restore-runtime puts it back); ' +
  '"env-for" returns the environment one toolkit needs and why; "relaunch" restarts an application with that ' +
  'environment and, with a11y:true, adds the switch its stack needs to expose a tree ' +
  '(--force-renderer-accessibility for Electron/CEF, GNOME_ACCESSIBILITY for Gecko); ' +
  '"probe-webview" reports whether the WebKit remote inspector is reachable and whether it actually answered, so a ' +
  'WebKitGTK web view is never reported readable over AT-SPI when it is not.'

export function createAppTool(toolkit) {
  const { service } = toolkit
  return {
    name: 'hypr_app',
    description: DESCRIPTION,
    parameters: toolParameters({
      action: { type: 'string', enum: ['status', 'enable', 'disable', 'env-for', 'relaunch', 'probe-webview'], required: true },
      name: { type: 'string', description: 'Application name or a process-name substring, e.g. "firefox".' },
      toolkit: { type: 'string', enum: ['gtk3', 'gtk4', 'qt5', 'qt6', 'firefox', 'gecko', 'webkitgtk'], description: 'env-for: the toolkit to explain.' },
      args: { type: 'array', items: { type: 'string' }, description: 'relaunch: an explicit command line (default: the running one).' },
      a11y: {
        type: 'boolean',
        description:
          'relaunch: add the switch the stack needs to expose a tree — --force-renderer-accessibility for Electron/CEF, GNOME_ACCESSIBILITY for Gecko.',
      },
      host: { type: 'string', description: 'probe-webview: the inspector host to test (default 127.0.0.1).' },
      port: { type: 'integer', description: 'probe-webview: the inspector port to test (default 9222).' },
    }),
    output: { schema: OUTPUT_SCHEMA, render: renderValue },
    async execute(args, exec) {
      return guard(async () => {
        await service.init()
        const action = requireString(args.action, 'action')
        if (action === 'status') {
          const apps = await applications(service)
          const missing = apps.apps.filter((app) => app.needs !== null)
          return {
            action,
            enabled: apps.enabled,
            available: apps.available,
            bus: apps.bus,
            count: apps.count,
            bridged: apps.apps.filter((app) => app.bridged).map((app) => app.name),
            needs: missing.map((app) => ({ app: app.name, toolkit: app.toolkit, env: app.needs.env, reason: app.needs.reason })),
            note:
              'A toolkit only bridges when it receives this environment at start-up; hypr_app action:"relaunch" restarts an application with it.',
          }
        }
        if (action === 'env-for') {
          if (typeof args.toolkit === 'string') return { action, ...needsFor(args.toolkit, args.name ?? '') }
          if (typeof args.name !== 'string') fail(Code.INVALID_ARGUMENT, 'env-for needs "toolkit" or "name".')
          const apps = await applications(service)
          const found = apps.apps.find((app) => String(app.name).toLowerCase().includes(String(args.name).toLowerCase()))
          if (!found) fail(Code.INVALID_ARGUMENT, 'No application matched "' + args.name + '".')
          const key = toolkitKey(found.toolkit, found.name)
          return { action, app: found.name, toolkit: found.toolkit, ...(key ? needsFor(key) : {}) }
        }
        if (action === 'enable' || action === 'disable') {
          if (service.config.dryRun) return { dryRun: true, would: { action } }
          const result = await setEnabled(service, action === 'enable', { signal: exec.signal })
          const state = await isEnabled(service.env)
          return { action, ...result, enabled: state.enabled, bus: await busAddress(service.env) }
        }
        if (action === 'relaunch') {
          if (typeof args.name !== 'string') fail(Code.INVALID_ARGUMENT, 'relaunch needs "name", e.g. "firefox".')
          if (service.config.dryRun) return { dryRun: true, would: { action, name: args.name } }
          const apps = await applications(service)
          const found = apps.apps.find((app) => String(app.name).toLowerCase().includes(String(args.name).toLowerCase()))
          const key = found ? toolkitKey(found.toolkit, found.name) : toolkitKey(args.name)
          const support = key ? TOOLKIT_ENV[key] : null
          const environment = support ? support.env : { GNOME_ACCESSIBILITY: '1', MOZ_ENABLE_WAYLAND: '1' }
          const command = Array.isArray(args.args) && args.args.length > 0 ? [...args.args] : null
          // A CEF page exposes nothing until Chromium accessibility is on, and
          // the switch is a command-line argument: adding it here is the only
          // way a running Electron application can be read as a tree.
          const stack = found?.stack ?? 'unknown'
          if (args.a11y === true && command !== null && stack === 'electron' && !command.includes('--force-renderer-accessibility')) {
            command.push('--force-renderer-accessibility')
          }
          const result = await relaunch(service, { name: args.name, env: environment, args: command })
          return {
            action,
            ...result,
            toolkit: found?.toolkit ?? null,
            reason: support?.reason ?? 'The application reads its accessibility switch at start-up.',
            note: 'The old process was stopped and started again with the environment above; its windows are recreated.',
          }
        }
        if (action === 'probe-webview') {
          const { probeInspector } = await import('../a11y/webview.js')
          return { action, ...(await probeInspector(service, { host: args.host ?? '127.0.0.1', port: args.port ?? 9222 })) }
        }
        fail(Code.INVALID_ARGUMENT, 'Unknown application action "' + action + '".')
      })
    },
  }
}
