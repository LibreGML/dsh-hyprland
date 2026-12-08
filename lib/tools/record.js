/**
 * hypr_record: start, stop and read a screen recording.
 * @module dsh-hyprland/tools/record
 */
import { Code, fail } from '../core/errors.js'
import { OUTPUT_SCHEMA, RECT, guard, renderValue, requireString, toolParameters } from './helpers.js'
import { recordingStatus, startRecording, stopRecording } from '../desktop/record.js'

const DESCRIPTION =
  'Record the Hyprland screen through wf-recorder, as a session that stops itself at record.maxDurationMs or ' +
  'record.maxBytes and says which limit fired. A recording is a session, not an action: "start" opens one and returns ' +
  'its pid and path, "stop" sends SIGINT (wf-recorder finishes the file), waits for it and reads the result back with ' +
  'ffprobe (codec, size, duration, fps), and "status" reports the running one. Every recording names its output, because ' +
  'wf-recorder with two monitors asks on stdin which one to capture and otherwise waits on a number. wf-recorder is an ' +
  'external recorder: when it is missing, the call reports NOT_SUPPORTED and how to install it instead of pretending.'

export function createRecordTool(toolkit) {
  const { service } = toolkit
  return {
    name: 'hypr_record',
    description: DESCRIPTION,
    parameters: toolParameters({
      action: { type: 'string', enum: ['start', 'stop', 'status'], required: true, description: 'The recording operation.' },
      path: { type: 'string', description: 'start: absolute output file; omitted uses record.dir plus a timestamp.' },
      target: { type: 'string', enum: ['monitor', 'region'], description: 'start: what to record (default monitor).' },
      monitor: { type: 'string', description: 'start: the monitor name, e.g. eDP-1; omitted uses the focused one.' },
      region: { ...RECT, description: 'start: logical rectangle when target is region.' },
      audio: { type: 'boolean', description: 'start: also record audio (default record.audio).' },
      audioDevice: { type: 'string', description: 'start: the audio source; omitted uses the default sink monitor.' },
      mic: { type: 'boolean', description: 'start: record from the MICROPHONE instead of the system monitor (sets audio with a source).' },
      micDevice: { type: 'string', description: 'start: the microphone name; omitted uses the default input source.' },
      camera: { type: 'boolean', description: 'start: also record the camera. This build cannot put it in the same file, so the answer names the separate clip.' },
      cameraDevice: { type: 'string', description: 'start with camera:true: the camera node or index (default the first camera).' },
      format: { type: 'string', enum: ['mp4', 'mkv', 'webm'], description: 'start: container (default record.format).' },
      framerate: { type: 'integer', description: 'start: frames per second (default record.framerate).' },
      codec: { type: 'string', description: 'start: video codec (default record.codec); auto picks one for the format.' },
    }),
    output: { schema: OUTPUT_SCHEMA, render: renderValue },
    async execute(args, exec) {
      return guard(async () => {
        await service.init()
        const action = requireString(args.action, 'action')
        if (action === 'status') return recordingStatus(service)
        if (action === 'stop') {
          // stop takes no other argument: a recording is identified by the
          // session, not by a path the caller would have to remember.
          return stopRecording(service, { signal: exec.signal })
        }
        if (action === 'start' && args.camera === true) {
          // A camera cannot be put in the same file on this build, so the answer
          // names what it made instead of handing back a screen recording that is
          // missing the camera it asked for.
          const { startComposite } = await import('../desktop/record.js')
          const composite = await startComposite(service, {
            camera: true,
            cameraDevice: args.cameraDevice,
            mic: args.mic === true,
            micDevice: args.micDevice,
            format: args.format,
            framerate: args.framerate,
            target: args.target,
            monitor: args.monitor,
            path: args.path,
          }, exec.signal)
          return { action: 'start', ...composite }
        }
        if (action === 'start') {
          const settings = service.config.record ?? {}
          const format = String(args.format ?? settings.format ?? 'mp4').toLowerCase()
          // -r is the framerate, not the region: a caller that asked for a
          // region and got a framerate records the whole screen and reports it.
          const framerate = args.framerate === undefined ? settings.framerate : Number(args.framerate)
          if (args.framerate !== undefined && !Number.isFinite(framerate)) {
            fail(Code.INVALID_ARGUMENT, 'framerate must be a number.')
          }
          const region = args.region ? { x: Number(args.region.x), y: Number(args.region.y), w: Number(args.region.w), h: Number(args.region.h) } : undefined
          return startRecording(
            service,
            {
              path: args.path,
              target: args.target ?? 'monitor',
              monitor: args.monitor,
              region,
              // The microphone is a different SOURCE, not a different flag:
              // wf-recorder takes one -a, and the source it names decides whether
              // the file carries the room or the speakers.
              audio: args.mic === true ? true : (args.audio === true ? true : args.audio === false ? false : undefined),
              audioDevice: args.mic === true ? (args.micDevice ?? undefined) : args.audioDevice,
              format,
              framerate: framerate === undefined ? 0 : framerate,
              codec: args.codec ?? settings.codec,
            },
            exec.signal,
          )
        }
        fail(Code.INVALID_ARGUMENT, 'Unknown recording action "' + action + '". Use: start, stop, status.')
      })
    },
  }
}