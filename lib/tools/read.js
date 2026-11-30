/**
 * hypr_read: what the screen says, as text.
 * @module dsh-hyprland/tools/read
 */
import { readWindow } from '../read.js'
import { guard, OUTPUT_SCHEMA, renderValue, toolParameters } from './helpers.js'

const DESCRIPTION =
  'Read the screen as text instead of pixels: visible lines in reading order, the actionable elements with an id, ' +
  'their role, label, state and rectangle, and any table as headers plus rows. Call this before hypr_capture: a line ' +
  'answers "what does this toast say" and an element id answers "click that button" without guessing a coordinate. ' +
  'Each element id (el:<n>:<m>) is accepted by hypr_input target and by hypr_wait.'

export function createReadTool(toolkit) {
  const { service } = toolkit
  return {
    name: 'hypr_read',
    description: DESCRIPTION,
    parameters: toolParameters({
      target: { type: 'string', enum: ['screen', 'window'], description: 'What to read (default screen).' },
      window: { type: 'string', description: 'Window selector for target window (default: the active window).' },
      app: { type: 'string', description: 'Application name to read, e.g. firefox.' },
      sources: { type: 'array', items: { type: 'string' }, description: 'Which sources to use (default ["a11y"]).' },
      query: { type: 'string', description: 'Keep only lines and elements containing this text (case-insensitive).' },
      roles: { type: 'array', items: { type: 'string' }, description: 'Keep only these roles, e.g. ["push button"].' },
      tables: { type: 'boolean', description: 'Include tables (default true).' },
      maxLines: { type: 'integer', description: 'Maximum text lines to return (default 120).' },
      maxElements: { type: 'integer', description: 'Maximum elements to return (default 80, 0 skips them).' },
      depth: { type: 'integer', description: 'Maximum tree depth (default 18).' },
      maxNodes: { type: 'integer', description: 'Maximum nodes to walk (default 4000).' },
    }),
    output: { schema: OUTPUT_SCHEMA, render: renderValue },
    async execute(args, exec) {
      return guard(async () => {
        await service.init()
        // `target:"window"` without a selector reads the active window; it used
        // to be dropped and the answer came back labelled "screen".
        const target = args.target === 'window' ? 'window' : undefined
        return readWindow(service, {
          target,
          window: args.window,
          app: args.app,
          sources: args.sources,
          query: args.query,
          roles: args.roles,
          tables: args.tables,
          maxLines: args.maxLines,
          maxElements: args.maxElements,
          depth: args.depth,
          maxNodes: args.maxNodes,
          signal: exec.signal,
        })
      })
    },
  }
}
