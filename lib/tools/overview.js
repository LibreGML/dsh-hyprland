/**
 * hypr_overview: all visible windows as one labelled contact sheet.
 * @module dsh-hyprland/tools/overview
 */
import { overview } from '../desktop/overview.js'
import { OUTPUT_SCHEMA, guard, renderValue, toolParameters } from './helpers.js'

const DESCRIPTION =
  'Summarise the desktop in one image: every visible window is captured, scaled into a thumbnail with its class and ' +
  'title burned in, and montaged into a grid. Cells carry the window geometry so a cell can be turned into a click. ' +
  'Use it to orient yourself before acting; use hypr_look for detail.'

export function createOverviewTool(toolkit) {
  const { service, llm } = toolkit
  return {
    name: 'hypr_overview',
    description: DESCRIPTION,
    parameters: toolParameters({
      maxWindows: { type: 'integer', description: 'Windows to include (default 6, max 12).' },
      columns: { type: 'integer', description: 'Grid columns (default 2 or 3).' },
      quality: { type: 'integer', description: 'JPEG quality 1-100 (default 80).' },
      attach: { type: 'boolean', description: 'Return the image to the model (default: when the routed model accepts images).' },
      save: { type: 'boolean', description: 'Keep a copy in the plugin cache (default false).' },
    }),
    output: { schema: OUTPUT_SCHEMA, render: renderValue },
    async execute(args, exec) {
      return guard(async () => {
        await service.init()
        const sheet = await overview(service, {
          maxWindows: args.maxWindows,
          columns: args.columns,
          quality: args.quality,
          signal: exec.signal,
        })
        const mode = service.config.capture.attach
        const wantsImage = mode !== 'never' && (args.attach === true || (mode === 'always' && args.attach !== false))
        const value = {
          columns: sheet.columns,
          rows: sheet.rows,
          cell: sheet.cell,
          cells: sheet.cells,
          hiddenWindows: sheet.hiddenWindows,
          mapping: sheet.mapping,
        }
        if (wantsImage) {
          const ref = await service.attachImage({ data: sheet.data, format: sheet.format, mediaType: sheet.mediaType })
          if (ref) value.image = ref
        }
        if (args.save === true) {
          const { saveCapture } = await import('../desktop/capture.js')
          const { captureDir } = await import('../core/config.js')
          value.path = await saveCapture(captureDir(service.config, service.env), { data: sheet.data, format: sheet.format })
        }
        return value
      })
    },
  }
}
