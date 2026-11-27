/**
 * hypr_a11y: the accessibility tree with precise, clickable geometry.
 * @module dsh-hyprland/tools/a11y
 */
import { a11y } from '../a11y.js'
import { Code, fail } from '../errors.js'
import { OUTPUT_SCHEMA, guard, renderValue, requireString, toolParameters } from './helpers.js'

const DESCRIPTION =
  'Read what applications expose through AT-SPI: roles, labels, editable text and window-relative rectangles, joined ' +
  'with the Hyprland window position so every element carries an absolute logical rect and a center point ready for ' +
  'hypr_input. "tree" walks every accessible application, "find" searches by role/name/text, "status" lists which ' +
  'applications expose accessibility, "activate" invokes the element accessibility action (or focuses its window and ' +
  'sends an activation key), and "set-text" writes into a matched editable element. Accessibility must be ' +
  'enabled per application (hypr_exec passes env: GTK_MODULES=gail:atk-bridge for GTK, ' +
  'QT_LINUX_ACCESSIBILITY_ALWAYS_ON=1 for Qt).'

export function createA11yTool(toolkit) {
  const { service } = toolkit
  return {
    name: 'hypr_a11y',
    description: DESCRIPTION,
    parameters: toolParameters({
      action: { type: 'string', enum: ['tree', 'find', 'status', 'activate', 'set-text'], required: true },
      app: { type: 'string', description: 'Restrict to one application name (case-insensitive substring).' },
      query: { type: 'string', description: 'find/activate: text or /regex/ matched against role, name and editable text.' },
      role: { type: 'string', description: 'find/activate: role substring, e.g. "button", "entry", "menu item".' },
      depth: { type: 'integer', description: 'Maximum tree depth (default 12).' },
      maxNodes: { type: 'integer', description: 'Maximum elements per application (default 400).' },
      click: { type: 'string', enum: ['single', 'double', 'right'], description: 'activate: click kind (default single).' },
      text: { type: 'string', description: 'set-text: the text to write into the matched editable element.' },
      index: { type: 'integer', description: 'set-text: which match to use (default 0).' },
      key: { type: 'string', description: 'activate: the key to send when the element has no accessibility action (default "space"; Tab+space or Return also work).' },
    }),
    output: { schema: OUTPUT_SCHEMA, render: renderValue },
    async execute(args, exec) {
      return guard(async () => {
        await service.init()
        if (service.config.a11y.enabled !== true) {
          fail(Code.A11Y_UNAVAILABLE, 'The accessibility bridge is disabled by the "a11y.enabled" option.')
        }
        const action = requireString(args.action, 'action')
        if (action === 'set-text') {
          if (typeof args.text !== 'string') fail(Code.INVALID_ARGUMENT, 'set-text requires "text".')
          if (service.config.dryRun) return { dryRun: true, would: { action, query: args.query, text: args.text } }
          return a11y(service, {
            action: 'set-text',
            app: args.app,
            query: args.query,
            role: args.role,
            depth: args.depth,
            maxNodes: args.maxNodes,
            text: args.text,
            index: args.index,
            signal: exec.signal,
          })
        }
        if (action !== 'activate') {
          return a11y(service, {
            action,
            app: args.app,
            query: args.query,
            role: args.role,
            depth: args.depth,
            maxNodes: args.maxNodes,
            signal: exec.signal,
          })
        }
        const outcome = await a11y(service, {
          action: 'find',
          app: args.app,
          query: args.query,
          role: args.role,
          depth: args.depth,
          maxNodes: args.maxNodes,
          signal: exec.signal,
        })
        const first = outcome.results?.find((entry) => entry.element && entry.element.center)
        if (!first) fail(Code.WINDOW_NOT_FOUND, 'No accessible element matched the query.')
        if (service.config.dryRun) return { dryRun: true, would: { element: first.element } }
        const element = first.element
        const window = first.window
        const key = String(args.key ?? 'space').toLowerCase()
        const before = await service.windows({ signal: exec.signal }).catch(() => [])
        const snapshot = async () => {
          const windows = await service.windows({ signal: exec.signal }).catch(() => [])
          const again = await a11y(service, { action: 'find', app: args.app, query: args.query, role: args.role, signal: exec.signal }).catch(() => ({ results: [] }))
          const state = again.results?.find((entry) => entry.element && entry.element.center)?.element.state
          return { windows, state }
        }
        const changed = (next) => {
          const closed = before.length !== next.windows.length
          const checked = element.state?.checked !== next.state?.checked
          const selected = element.state?.selected !== next.state?.selected
          const expanded = element.state?.expanded !== next.state?.expanded
          return closed || checked || selected || expanded
        }
        // Prefer the accessibility action: it needs no pointer and cannot miss.
        if (Array.isArray(element.actions) && element.actions.length > 0) {
          const invoked = await a11y(service, {
            action: 'invoke',
            app: first.app,
            query: args.query,
            role: args.role,
            signal: exec.signal,
          })
          await new Promise((resolve) => setTimeout(resolve, 350))
          const next = await snapshot()
          return { action: 'activate', how: 'invoke', actionName: invoked.actionName, element, verified: changed(next) }
        }
        // Otherwise focus the window and send the activation key, which is how a
        // keyboard user activates the focused widget.
        if (!window || !window.address) fail(Code.WINDOW_NOT_FOUND, 'The element belongs to an application with no window.')
        const focused = await service.dispatchExpression(
          'hl.dsp.focus({ window = ' + JSON.stringify('address:' + window.address) + ' })',
          { signal: exec.signal },
        )
        if (focused.ok !== true) fail(Code.HYPRLAND_ACTION_FAILED, focused.error ?? 'Could not focus the window.')
        await new Promise((resolve) => setTimeout(resolve, 220))
        const { pressKeys } = await import('../hypr/text.js')
        const pressed = await pressKeys(service.client, key, 'tap', undefined, { signal: exec.signal })
        await new Promise((resolve) => setTimeout(resolve, 400))
        const next = await snapshot()
        const verified = changed(next)
        return {
          action: 'activate',
          how: 'focus+key',
          key,
          keyDelivered: pressed.ok === true,
          element,
          verified,
          ...(verified
            ? {}
            : {
                note:
                  'The element exposes no accessibility action and the key did not change anything. A synthetic pointer click only focuses the window on this compositor, so it cannot press a widget; use hypr_input with a key the widget listens for, or set-text for entries.',
              }),
        }
      })
    },
  }
}
