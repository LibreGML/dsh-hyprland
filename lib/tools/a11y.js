/**
 * hypr_a11y: read and operate GTK / Qt / Firefox accessibility trees.
 * @module dsh-hyprland/tools/a11y
 */
import { a11y } from '../a11y.js'
import {
  activate,
  attributes,
  document,
  focus,
  inspect,
  links,
  scrollTo,
  select,
  setText,
  table,
  typeText,
  value,
  waitFor,
} from '../a11y/actions.js'
import { applications } from '../a11y/session.js'
import { Code, fail } from '../errors.js'
import { OUTPUT_SCHEMA, guard, renderValue, requireString, toolParameters } from './helpers.js'

const ACTIONS = [
  'apps',
  'tree',
  'find',
  'inspect',
  'activate',
  'set-text',
  'type',
  'value',
  'select',
  'focus',
  'scroll-to',
  'links',
  'table',
  'document',
  'attributes',
  'wait',
]

const DESCRIPTION =
  'Read and operate the accessibility tree of any GTK, Qt or Firefox window: roles, labels, editable text, ' +
  'rectangles and centers in logical layout coordinates. "apps" shows every application with its toolkit, whether it ' +
  'is bridged, and the exact environment it needs; "find" selects by role/name/text/state/interface; "activate" ' +
  'invokes the element action (Action.DoAction) or falls back to focusing the window and pressing a key, and reports ' +
  'what changed; "set-text"/"type" write through EditableText; "value"/"select"/"focus"/"scroll-to"/"links"/' +
  '"table"/"document"/"attributes" use the AT-SPI interfaces directly; "wait" blocks until a selector appears, ' +
  'disappears or changes state. Accessibility must be bridged per application: hypr_app reports the env and can ' +
  'relaunch the application with it (Firefox reads GNOME_ACCESSIBILITY at start-up).'

export function createA11yTool(toolkit) {
  const { service } = toolkit
  return {
    name: 'hypr_a11y',
    description: DESCRIPTION,
    parameters: toolParameters({
      action: { type: 'string', enum: ACTIONS, required: true, description: 'Operation to perform.' },
      app: { type: 'string', description: 'Restrict to one application name (case-insensitive substring).' },
      role: { type: 'string', description: 'Restrict to a role substring, e.g. "button", "entry", "menu item", "document web".' },
      query: { type: 'string', description: 'Text or /regex/ matched against role, name, description and editable text.' },
      state: { type: 'string', description: 'Match a state, e.g. "checked" or "focused" (false to require the opposite).' },
      interface: { type: 'string', description: 'Match an interface, e.g. "editable-text", "value", "table", "hypertext".' },
      depth: { type: 'integer', description: 'Maximum tree depth (default 12).' },
      maxNodes: { type: 'integer', description: 'Maximum nodes to inspect (default 600).' },
      index: { type: 'integer', description: 'Which match to use when several are equally good (default 0).' },
      actionName: { type: 'string', description: 'activate: the accessibility action to invoke, e.g. "click" or "press".' },
      text: { type: 'string', description: 'set-text/type: the text to write.' },
      replace: { type: 'boolean', description: 'type: replace the existing text instead of inserting (default false).' },
      value: { type: 'number', description: 'value: a new range value to set.' },
      selected: { type: 'integer', description: 'select: the child index to select.' },
      all: { type: 'boolean', description: 'select: select every child.' },
      clear: { type: 'boolean', description: 'select: clear the selection first.' },
      to: { type: 'string', enum: ['top', 'bottom', 'left', 'right', 'up', 'down', 'anywhere'], description: 'scroll-to: where to scroll.' },
      row: { type: 'integer', description: 'table: the row to read.' },
      column: { type: 'integer', description: 'table: the column to read.' },
      mode: { type: 'string', enum: ['appear', 'disappear', 'gone', 'state', 'name'], description: 'wait: what to wait for (default appear).' },
      timeoutMs: { type: 'integer', description: 'wait: deadline in milliseconds (default 5000, max 60000).' },
    }),
    output: { schema: OUTPUT_SCHEMA, render: renderValue },
    async execute(args, exec) {
      return guard(async () => {
        await service.init()
        if (service.config.a11y.enabled !== true) {
          fail(Code.A11Y_UNAVAILABLE, 'The accessibility bridge is disabled by the "a11y.enabled" option.')
        }
        const action = requireString(args.action, 'action')
        if (action === 'apps') return { action, ...(await applications(service)) }
        const selector = {
          app: args.app,
          role: args.role,
          query: args.query,
          state: args.state,
          interface: args.interface,
        }
        const options = {
          depth: args.depth,
          maxNodes: args.maxNodes,
          index: args.index,
          signal: exec.signal,
        }
        if (action === 'tree') return a11y(service, { action: 'tree', ...selector, ...options })
        if (action === 'find') return a11y(service, { action: 'find', ...selector, ...options })
        if (action === 'inspect') return { action, ...(await inspect(service, selector, options)) }
        if (action === 'wait') {
          return {
            action,
            ...(await waitFor(service, selector, {
              mode: args.mode ?? 'appear',
              timeoutMs: args.timeoutMs,
              name: args.query,
            })),
          }
        }
        if (service.config.dryRun) return { dryRun: true, would: { action, ...selector, ...args } }
        if (service.config.a11y.allowWrite !== true) {
          fail(Code.BLOCKED, 'Refusing to act: set a11y.allowWrite to permit actions, typing and selection.')
        }
        if (action === 'activate') {
          const result = await activate(service, selector, { ...options, actionName: args.actionName })
          if (result.code !== 'NO_ACTION') return { action, ...result }
          // A widget with no accessibility action: focus its window, GrabFocus
          // the widget, send the activation key, verify; a pointer click at the
          // reported centre is the second attempt, also verified.
          const { focus } = await import('../a11y/actions.js')
          const { pressKeys } = await import('../hypr/text.js')
          const key = String(args.key ?? 'space')
          const window = await service
            .windows({ signal: exec.signal })
            .then((windows) => windows.find((entry) => String(entry.class).toLowerCase() === String(result.app ?? '').toLowerCase()))
            .catch(() => null)
          const focusedWindow = window
            ? await service.dispatchExpression('hl.dsp.focus({ window = "address:' + window.address + '" })', { signal: exec.signal })
            : { ok: false }
          const grabbed = await focus(service, selector, options)
          await new Promise((resolve) => setTimeout(resolve, 300))
          const pressed = await pressKeys(service.client, key, 'tap', undefined, { signal: exec.signal })
          await new Promise((resolve) => setTimeout(resolve, 250))
          const read = async () => (await inspect(service, selector, options).catch(() => null))?.state ?? null
          const previous = result.state ?? null
          let current = await read()
          let how = 'focus+key'
          let clicked = null
          const changed = (state) =>
            previous?.checked !== state?.checked ||
            previous?.selected !== state?.selected ||
            previous?.expanded !== state?.expanded
          if (!changed(current) && result.rect && window) {
            const center = {
              x: window.at.x + result.rect.x + Math.round(result.rect.w / 2),
              y: window.at.y + result.rect.y + Math.round(result.rect.h / 2),
            }
            const box = await service.layoutBox({ signal: exec.signal })
            const pointer = await service.pointer({ signal: exec.signal })
            pointer.moveTo(center.x, center.y, box)
            await new Promise((resolve) => setTimeout(resolve, 120))
            await pointer.click('left', 1, exec.signal)
            await new Promise((resolve) => setTimeout(resolve, 250))
            current = await read()
            how = 'focus+key+click'
            clicked = center
            if (!changed(current)) {
              pointer.moveTo(center.x, center.y, box)
              await new Promise((resolve) => setTimeout(resolve, 100))
              await pointer.click('left', 1, exec.signal)
              await new Promise((resolve) => setTimeout(resolve, 300))
              current = await read()
            }
          }
          const verified = changed(current)
          return {
            action,
            how,
            key,
            app: result.app,
            role: result.role,
            name: result.name,
            path: result.path,
            windowFocus: focusedWindow.ok === true,
            grabbedFocus: grabbed.ok === true,
            keyDelivered: pressed.ok === true,
            clicked,
            before: previous,
            after: current,
            verified,
            ...(verified
              ? {}
              : {
                  note:
                    'Neither the activation key nor a pointer click changed the widget state. Check that the application has keyboard focus, or use hypr_input directly.',
                }),
          }
        }
        if (action === 'set-text') {
          if (typeof args.text !== 'string') fail(Code.INVALID_ARGUMENT, 'set-text requires "text".')
          return { action, ...(await setText(service, selector, args.text, options)) }
        }
        if (action === 'type') {
          if (typeof args.text !== 'string') fail(Code.INVALID_ARGUMENT, 'type requires "text".')
          return { action, ...(await typeText(service, selector, args.text, { ...options, replace: args.replace === true })) }
        }
        if (action === 'value') return { action, ...(await value(service, selector, args.value, options)) }
        if (action === 'select') {
          return {
            action,
            ...(await select(service, selector, { ...options, index: args.selected, all: args.all === true, clear: args.clear === true })),
          }
        }
        if (action === 'focus') return { action, ...(await focus(service, selector, options)) }
        if (action === 'scroll-to') return { action, ...(await scrollTo(service, selector, args.to ?? 'anywhere', options)) }
        if (action === 'links') return { action, ...(await links(service, selector, options)) }
        if (action === 'table') {
          return { action, ...(await table(service, selector, { ...options, row: args.row, column: args.column })) }
        }
        if (action === 'document') return { action, ...(await document(service, selector, options)) }
        if (action === 'attributes') return { action, ...(await attributes(service, selector, options)) }
        fail(Code.INVALID_ARGUMENT, 'Unknown accessibility action "' + action + '".')
      })
    },
  }
}
