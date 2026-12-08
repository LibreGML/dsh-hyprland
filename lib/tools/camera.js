/**
 * hypr_camera: the camera as a peripheral — a still, a video, a burst, and the
 * controls the device exposes.
 *
 * The tool is separate from `hypr_capture` on purpose: `hypr_capture` is driven
 * by a `target` (monitor/window/region) and reads the screen, while every action
 * here takes a device. Two tools with two parameter tables read better than one
 * table whose half is inert depending on a field.
 * @module dsh-hyprland/tools/camera
 */
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { Code, fail } from '../core/errors.js'
import { hasProgram } from '../core/dependency.js'
import { burstPhotos, cameraInfo, capturePhoto, listCameras, MAX_DURATION_MS, MAX_FRAMES, MIN_INTERVAL_MS, recordVideo } from '../media/camera.js'
import { putCaptureOnClipboard } from '../core/clipboard.js'
import { guard, integerInRange, OUTPUT_SCHEMA, renderValue, toolParameters } from './helpers.js'

/** The actions this tool takes. */
export const ACTIONS = ['list', 'info', 'controls', 'photo', 'record', 'burst']

const DESCRIPTION =
  'Drive the camera: "list" shows every video device, "info" shows the formats and sizes one device answers, ' +
  '"controls" shows the writable settings (brightness, contrast, white balance), "photo" takes one image, ' +
  '"record" records a bounded video, and "burst" takes several images at an interval. ' +
  'A size the device does not support is aligned to the nearest one it does and the answer names both.'

export function createCameraTool(toolkit) {
  const { service } = toolkit
  return {
    name: 'hypr_camera',
    description: DESCRIPTION,
    parameters: toolParameters({
      action: { type: 'string', enum: ACTIONS, required: true, description: 'The camera operation.' },
      device: { type: 'string', description: 'Device node or index ("/dev/video0" or "0"); omitted takes the first camera.' },
      width: { type: 'integer', description: 'Requested width (default 640); a size the device lacks is aligned to the nearest one.' },
      height: { type: 'integer', description: 'Requested height (default 480).' },
      fps: { type: 'integer', description: 'record: capture rate (default the device default).' },
      format: { type: 'string', enum: ['jpeg', 'png'], description: 'photo: image format (default jpeg).' },
      quality: { type: 'integer', description: 'photo: jpeg quality 1-100 (default 85).' },
      duration_ms: { type: 'integer', description: 'record: how long to record, 100-' + MAX_DURATION_MS + ' (default 3000).' },
      frames: { type: 'integer', description: 'burst: how many images, 1-' + MAX_FRAMES + ' (default 5).' },
      interval_ms: { type: 'integer', description: 'burst: gap between images, at least ' + MIN_INTERVAL_MS + ' (default 1000).' },
      mirror: { type: 'boolean', description: 'Mirror the image left to right (a selfie view).' },
      flip: { type: 'string', enum: ['none', 'horizontal', 'vertical', 'both'], description: 'Flip the image (default none).' },
      controls: { type: 'object', description: 'Settings to apply first, e.g. {"brightness":60}. A name the device lacks is refused with the names it has.' },
      path: { type: 'string', description: 'Also write to this absolute path (photo and record).' },
      save: { type: 'boolean', description: 'Keep a copy in the plugin cache (default true).' },
      to_clipboard: { type: 'boolean', description: 'photo: put the image on the clipboard as PNG after taking it.' },
    }),
    output: { schema: OUTPUT_SCHEMA, render: renderValue },
    async execute(args, exec) {
      return guard(async () => {
        const action = String(args.action ?? '')
        if (!ACTIONS.includes(action)) fail(Code.INVALID_ARGUMENT, 'action must be one of ' + ACTIONS.join(', ') + '.')
        if (service.config.dryRun && action !== 'list' && action !== 'info' && action !== 'controls') {
          return { dryRun: true, would: { action, device: args.device ?? null, width: args.width ?? 640, height: args.height ?? 480 } }
        }
        if (action === 'list') {
          const found = await listCameras(service.env ?? process.env)
          return { action, ...found }
        }
        if (action === 'info') {
          const info = await cameraInfo(args.device, service.env ?? process.env, { signal: exec.signal })
          return { action, ...info }
        }
        if (action === 'controls') {
          const info = await cameraInfo(args.device, service.env ?? process.env, { signal: exec.signal })
          return { action, node: info.node, count: info.controls.length, controls: info.controls }
        }
        if (!(await hasProgram('ffmpeg', service.env ?? process.env))) {
          fail(Code.NOT_SUPPORTED, 'ffmpeg is required for a camera capture and is not installed.')
        }
        // `save:false` still writes a file, because a caller needs a path to read:
        // it goes to the temporary directory instead of the plugin cache, which is
        // what "do not keep a copy" means for a capture.
        const dir = args.save === false ? tmpdir() : undefined
        if (action === 'photo') {
          const shot = await capturePhoto({
            device: args.device,
            width: integerInRange(args.width, 640, 'width', 1, 16384),
            height: integerInRange(args.height, 480, 'height', 1, 16384),
            quality: integerInRange(args.quality, 85, 'quality', 1, 100),
            format: args.format,
            mirror: args.mirror === true,
            flip: args.flip,
            controls: args.controls,
            path: args.path,
            dir,
          }, service.env ?? process.env, exec.signal)
          if (!existsSync(shot.path)) fail(Code.CAMERA_FAILED, 'the image was reported at ' + shot.path + ' but is not there.')
          if (args.to_clipboard !== true) return { action, ...shot }
          // The clipboard wants PNG, so a JPEG is converted rather than published
          // as image/png over JPEG bytes, which no client reads.
          const clipboard = await putCaptureOnClipboard(shot, service.env ?? process.env, { signal: exec.signal })
          return { action, ...shot, clipboard }
        }
        if (action === 'record') {
          const clip = await recordVideo({
            device: args.device,
            width: integerInRange(args.width, 640, 'width', 1, 16384),
            height: integerInRange(args.height, 480, 'height', 1, 16384),
            fps: integerInRange(args.fps, 30, 'fps', 1, 240),
            durationMs: integerInRange(args.duration_ms, 3000, 'duration_ms', 100, MAX_DURATION_MS),
            path: args.path,
            dir,
          }, service.env ?? process.env, exec.signal)
          return { action, ...clip }
        }
        const burst = await burstPhotos({
          device: args.device,
          frames: integerInRange(args.frames, 5, 'frames', 1, MAX_FRAMES),
          intervalMs: integerInRange(args.interval_ms, 1000, 'interval_ms', MIN_INTERVAL_MS, 600000),
          width: integerInRange(args.width, 640, 'width', 1, 16384),
          height: integerInRange(args.height, 480, 'height', 1, 16384),
          mirror: args.mirror === true,
          flip: args.flip,
          dir,
        }, service.env ?? process.env, exec.signal)
        return { action, ...burst }
      })
    },
  }
}
