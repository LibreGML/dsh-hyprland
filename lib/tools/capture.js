/**
 * hypr_capture: screenshots with an exact pixel-to-layout mapping.
 * @module dsh-hyprland/tools/capture
 */
import { copyFile, mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import { Code, fail } from '../core/errors.js'
import { failMissing, hasProgram } from '../core/dependency.js'
import { OUTPUT_SCHEMA, RECT, guard, rectangle, renderValue, shouldAttach, toolParameters , regionImpliesTarget } from './helpers.js'

const DESCRIPTION =
  'Capture the Hyprland screen and return the image itself to image-capable models. Captures run at scale 1 by default ' +
  '(one image pixel equals one logical layout pixel) and report frame {x,y,w,h}, so a pixel (px,py) maps to the layout ' +
  'coordinate (frame.x + px, frame.y + py) used by hypr_input. Targets: monitor, window, region or all.'

export function createCaptureTool(toolkit) {
  const { service, llm } = toolkit
  return {
    name: 'hypr_capture',
    description: DESCRIPTION,
    parameters: toolParameters({
      target: { type: 'string', enum: ['monitor', 'window', 'region', 'all'], description: 'Capture target (default monitor).' },
      monitor: { type: 'string', description: 'Monitor name (target monitor).' },
      window: { type: 'string', description: 'Window selector (target window).' },
      region: { ...RECT, description: 'Logical rectangle (target region).' },
      scale: { type: 'number', description: 'Output scale 0.05-1 (default 1); use "native" via native_scale.' },
      native_scale: { type: 'boolean', description: 'Capture at the monitor native scale instead of 1:1 logical.' },
      format: { type: 'string', enum: ['jpeg', 'png', 'webp'], description: 'Image format (default jpeg).' },
      quality: { type: 'integer', description: 'Encoder quality 1-100 (default 80).' },
      attach: { type: 'boolean', description: 'Return the image to the model (default: when the routed model accepts images).' },
      save: { type: 'boolean', description: 'Keep a copy in the plugin cache (default true).' },
      path: { type: 'string', description: 'Also write the image to this absolute path.' },
      to_clipboard: { type: 'boolean', description: 'Put the captured image on the clipboard as PNG after taking it.' },
    }),
    output: { schema: OUTPUT_SCHEMA, render: renderValue },
    async execute(args, exec) {
      return guard(async () => {
        // A missing grim is reported before anything connects: building the
        // service opens the event socket, and a caller that can never capture
        // should not pay for a connection it does not use.
        if (!(await hasProgram('grim', service.env ?? process.env))) failMissing('grim')
        await service.init()
        const target = regionImpliesTarget(args)
        // grim answers an out-of-range scale with its own encoder error; the
        // argument is wrong, so say that instead of blaming the capture.
        let scale = 1
        if (args.native_scale === true) scale = 'native'
        else if (args.scale !== undefined && args.scale !== null) {
          const value = Number(args.scale)
          if (!Number.isFinite(value) || value < 0.05 || value > 1) {
            fail(Code.INVALID_ARGUMENT, 'scale must be between 0.05 and 1 (use native_scale for the monitor scale).')
          }
          scale = value
        }
        const region = args.region ? rectangle(args.region) : undefined
        if (target === 'region' && region === undefined) fail(Code.INVALID_ARGUMENT, 'target "region" requires region {x,y,w,h}.')
        if (target === 'window' && typeof args.window !== 'string') fail(Code.INVALID_ARGUMENT, 'target "window" requires a window selector.')
        // A capture spawns grim, encodes an image and writes it (to the plugin
        // cache, and to args.path when given): under dryRun it reports what it
        // would have taken instead of taking it, which is what dryRun means for
        // every other tool.
        if (service.config.dryRun) {
          return { dryRun: true, would: { target, monitor: args.monitor, window: args.window, region, scale, save: args.save !== false, path: args.path } }
        }
        const capture = await service.capture({
          target,
          monitor: args.monitor,
          window: args.window,
          region,
          scale,
          format: args.format,
          quality: args.quality,
          save: args.save !== false,
          signal: exec.signal,
        })
        let path = capture.path
        if (typeof args.path === 'string' && args.path !== '') {
          await mkdir(dirname(args.path), { recursive: true })
          await copyFile(capture.path ?? (await fallbackPath(service, capture)), args.path)
          path = args.path
        }
        const attach = await shouldAttach(service, exec, llm, args.attach)
        const imageRef = attach ? await service.attachImage(capture) : undefined
        const value = {
          target,
          format: capture.format,
          mediaType: capture.mediaType ?? (capture.format === 'png' ? 'image/png' : 'image/jpeg'),
          bytes: capture.bytes,
          width: capture.width,
          height: capture.height,
          frame: capture.frame,
          scale: capture.scale,
          path,
        }
        if (imageRef) value.image = imageRef
        if (args.to_clipboard === true) {
          // A clipboard write that fails does not fail the capture: the file is
          // already written, and the answer says what went wrong beside it.
          const { putCaptureOnClipboard } = await import('../core/clipboard.js')
          value.clipboard = await putCaptureOnClipboard({ path, format: capture.format }, service.env ?? process.env, { signal: exec.signal })
        }
        return value
      })
    },
  }
}

async function fallbackPath(service, capture) {
  const { saveCapture } = await import('../desktop/capture.js')
  const { captureDir } = await import('../core/config.js')
  return saveCapture(captureDir(service.config, service.env), capture)
}
