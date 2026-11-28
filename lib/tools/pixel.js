/**
 * hypr_pixel: read the exact colour at a logical coordinate.
 * @module dsh-hyprland/tools/pixel
 */
import { samplePixel, samplePixels } from '../desktop/pixel.js'
import { Code, fail } from '../core/errors.js'
import { OUTPUT_SCHEMA, guard, renderValue, toolParameters } from './helpers.js'

const DESCRIPTION =
  'Read the exact composited colour at a logical coordinate, or the average colour of a rectangle. Cheap way to verify ' +
  'state that a tree cannot express: a toggle that turns green, a border that turns red, an overlay that dims. Values ' +
  'come from a real grim capture, so blur, opacity and gamma are included.'

export function createPixelTool(toolkit) {
  const { service } = toolkit
  return {
    name: 'hypr_pixel',
    description: DESCRIPTION,
    parameters: toolParameters({
      x: { type: 'number', required: true, description: 'Logical x.' },
      y: { type: 'number', required: true, description: 'Logical y.' },
      w: { type: 'number', description: 'Rectangle width for an average sample (default 1).' },
      h: { type: 'number', description: 'Rectangle height for an average sample (default 1).' },
      points: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { x: { type: 'number' }, y: { type: 'number' }, w: { type: 'number' }, h: { type: 'number' } } }, description: 'Sample up to 64 logical points in one capture; each gets its own colour.' },
    }),
    output: { schema: OUTPUT_SCHEMA, render: renderValue },
    async execute(args, exec) {
      return guard(async () => {
        await service.init()
        if (Array.isArray(args.points) && args.points.length > 0) {
          const samples = await samplePixels(service, args.points, { signal: exec.signal })
          const distinct = new Set(samples.map((sample) => sample.hex)).size
          return { count: samples.length, distinct, samples }
        }
        if (typeof args.x !== 'number' || typeof args.y !== 'number') {
          fail(Code.INVALID_ARGUMENT, 'hypr_pixel requires numeric x and y.')
        }
        return samplePixel(service, { x: args.x, y: args.y, w: args.w, h: args.h, signal: exec.signal })
      })
    },
  }
}
