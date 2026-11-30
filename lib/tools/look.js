/**
 * hypr_look: see the desktop at a readable resolution.
 * @module dsh-hyprland/tools/look
 */
import { inspectRegion, targetFrame, tileFrames } from '../desktop/look.js'
import { withBarsHidden } from '../desktop/shell.js'
import { Code, fail } from '../core/errors.js'
import { OUTPUT_SCHEMA, RECT, guard, rectangle, renderValue, toolParameters , regionImpliesTarget } from './helpers.js'

const DESCRIPTION =
  'Look at the Hyprland desktop the way a human would: a sharp capture of one monitor, window or region, optionally ' +
  'zoomed (point filter, no invented detail), with a labelled coordinate grid and a crosshair at the pointer. The grid ' +
  'labels are logical layout coordinates, so any point maps back with layout = frame.xy + imagePixel / zoom. Use ' +
  'tiles to split a wide area into readable pieces, then act with hypr_input.'

export function createLookTool(toolkit) {
  const { service, llm } = toolkit
  return {
    name: 'hypr_look',
    description: DESCRIPTION,
    parameters: toolParameters({
      target: { type: 'string', enum: ['monitor', 'window', 'region', 'all'], description: 'Area to look at (default monitor).' },
      monitor: { type: 'string', description: 'Monitor name for target monitor.' },
      window: { type: 'string', description: 'Window selector for target window.' },
      region: { ...RECT, description: 'Logical rectangle for target region.' },
      zoom: { type: 'number', description: 'Magnification 1-8 (capped so the image stays readable, default 1).' },
      grid: { type: 'boolean', description: 'Draw ruler ticks and coordinate labels (default true).' },
      gridStyle: { type: 'string', enum: ['ticks', 'lines'], description: 'ticks (default) mark the edges without covering content; lines draw the full grid.' },
      gridStep: { type: 'number', description: 'Grid spacing in logical pixels (default: about 1/8 of the area).' },
      markers: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { x: { type: 'number' }, y: { type: 'number' }, size: { type: 'number' }, label: { type: 'string' } } }, description: 'Hollow rings at logical points, to see where a click will land.' },
      rectangles: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { x: { type: 'number' }, y: { type: 'number' }, w: { type: 'number' }, h: { type: 'number' } } }, description: 'Outlines at logical rectangles, e.g. a window or a target area.' },
      measure: { type: 'object', additionalProperties: false, properties: { from: { ...RECT }, to: { ...RECT } }, description: 'Draw a line between two logical points and report the distance.' },
      probe: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { x: { type: 'number' }, y: { type: 'number' } } }, description: 'Sample these logical points from the raw capture and return their colours, unaffected by grid, cursor or markers.' },
      decorate: { type: 'boolean', description: 'Draw overlays at all (default true); false returns the raw capture for pixel-critical work.' },
      maxEdge: { type: 'integer', description: 'Longest image edge in pixels (default 1800, max 4096): a bigger value allows more magnification but the harness may downscale it.' },
      cursor: { type: 'boolean', description: 'Draw a crosshair at the pointer (default true).' },
      tiles: {
        type: 'object',
        additionalProperties: false,
        description: 'Split the area into tiles, each returned as its own image.',
        properties: {
          cols: { type: 'integer' },
          rows: { type: 'integer' },
        },
      },
      quality: { type: 'integer', description: 'JPEG quality 1-100 (default 85).' },
      format: { type: 'string', enum: ['jpeg', 'png'], description: 'Image format (default jpeg).' },
      cursorImage: { type: 'boolean', description: 'Include the compositor cursor image in the capture (grim -c).' },
      clean: { type: 'boolean', description: 'Hide bars while capturing, then restore them, for an unobstructed view.' },
      attach: { type: 'boolean', description: 'Return the image to the model (default: when the routed model accepts images).' },
      save: { type: 'boolean', description: 'Keep a copy in the plugin cache (default false).' },
    }),
    output: { schema: OUTPUT_SCHEMA, render: renderValue },
    async execute(args, exec) {
      return guard(async () => {
        await service.init()
        const resolved = await targetFrame(service, {
          target: regionImpliesTarget(args),
          monitor: args.monitor,
          window: args.window,
          region: args.region ? rectangle(args.region) : undefined,
          signal: exec.signal,
        })
        const frame = resolved.frame
        const zoom = args.zoom
        const grid = args.grid === false ? false : args.gridStep ?? true
        const format = args.format ?? 'jpeg'
        const quality = args.quality
        const attachMode = service.config.capture.attach
        const wantsImages = attachMode !== 'never' && (args.attach === true || (attachMode === 'always' && args.attach !== false))

        const tilesSpec = args.tiles
        const frames = tilesSpec
          ? tileFrames(frame, tilesSpec.cols ?? 2, tilesSpec.rows ?? 2)
          : [frame]

        if (frames.length > 4) fail(Code.INVALID_ARGUMENT, 'A look returns at most four tiles; ask for fewer cols/rows.')
        const results = []
        const captureAll = async () => {
        for (const piece of frames) {
          const inspected = await inspectRegion(service, {
            frame: piece,
            zoom,
            grid,
            gridStyle: args.gridStyle,
            cursor: args.cursor !== false,
            cursorImage: args.cursorImage === true,
            markers: args.markers,
            rectangles: args.rectangles,
            measure: args.measure,
            probe: args.probe,
            decorate: args.decorate,
            maxEdge: args.maxEdge,
            quality,
            format,
            signal: exec.signal,
          })
          const entry = {
            frame: inspected.frame,
            zoom: inspected.zoom,
            zoomRequested: inspected.zoomRequested,
            capped: inspected.capped,
            scale: inspected.scale,
            pixelRatio: inspected.pixelRatio,
            width: inspected.width,
            height: inspected.height,
            steps: inspected.steps,
            ...(inspected.samples ? { samples: inspected.samples } : {}),
          }
          if (wantsImages) {
            const ref = await service.attachImage({ data: inspected.data, format: inspected.format, mediaType: inspected.mediaType })
            if (ref) entry.image = ref
          }
          if (args.save === true) {
            const { saveCapture } = await import('../desktop/capture.js')
            const { captureDir } = await import('../core/config.js')
            entry.path = await saveCapture(captureDir(service.config, service.env), {
              data: inspected.data,
              format: inspected.format,
            })
          }
          results.push(entry)
        }
        }
        let bars = { hidden: false, restored: true }
        if (args.clean === true) {
          const outcome = await withBarsHidden(service, async (state) => {
            bars = state
            await captureAll()
            return state
          }, { signal: exec.signal })
          if (!outcome.hidden) {
            bars = { ...outcome, note: 'The bar ignored SIGUSR1; capture the window instead, which never includes it.' }
          }
        } else {
          await captureAll()
        }

        const cursor = await service.cursorPos({ signal: exec.signal }).catch(() => null)
        const value = {
          target: resolved.target,
          frame,
          zoom: results[0]?.zoom ?? 1,
          zoomRequested: results[0]?.zoomRequested ?? null,
          capped: results[0]?.capped === true,
          scale: results[0]?.scale ?? 1,
          pixelRatio: results[0]?.pixelRatio ?? 1,
          grid: grid === false ? null : grid,
          gridStyle: args.gridStyle === 'lines' ? 'lines' : 'ticks',
          cursor,
          mapping: 'layout = frame.xy + imagePixel / scale',
          tiles: results.length,
          look: results,
          ...(args.clean === true ? { bars } : {}),
        }
        if (results.length === 1 && results[0].image) value.image = results[0].image
        return value
      })
    },
  }
}
