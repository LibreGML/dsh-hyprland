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
  'applications expose accessibility, "activate" clicks the center of a matching element, and "set-text" writes into a ' +
  'matched editable element. Accessibility must be ' +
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
        if (service.config.dryRun) return { dryRun: true, would: { click: first.element.center, element: first.element } }
        const pointer = await service.pointer({ signal: exec.signal })
        const box = await service.layoutBox({ signal: exec.signal })
        const point = first.element.center
        pointer.moveTo(point.x, point.y, box)
        await new Promise((resolve) => setTimeout(resolve, 60))
        const kind = args.click ?? 'single'
        const button = kind === 'right' ? 'right' : 'left'
        const count = kind === 'double' ? 2 : 1
        await pointer.click(button, count, exec.signal)
        return {
          action: 'activate',
          clicked: point,
          click: kind,
          app: first.app,
          frame: first.frame,
          element: first.element,
          cursor: await service.cursorPos({ signal: exec.signal }),
        }
      })
    },
  }
}
