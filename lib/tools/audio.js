/**
 * hypr_audio: the microphone — list the input sources and record from one.
 *
 * Recording is a bounded take rather than a session: `duration_ms` is required to
 * finish, so a call always answers and the file is complete when it does. A
 * session would need a stop path and a way to find the take a previous call
 * started, and nothing here needs that.
 * @module dsh-hyprland/tools/audio
 */
import { tmpdir } from 'node:os'
import { Code, fail } from '../core/errors.js'
import { hasProgram } from '../core/dependency.js'
import { audioDir, listAudioSources, MAX_DURATION_MS, MAX_SAMPLE_RATE, MIN_DURATION_MS, MIN_SAMPLE_RATE, recordAudio } from '../media/audio.js'
import { guard, integerInRange, OUTPUT_SCHEMA, renderValue, toolParameters } from './helpers.js'

/** The actions this tool takes. */
export const ACTIONS = ['sources', 'record']

const DESCRIPTION =
  'Record from the microphone. "sources" lists the input devices this machine has and names the default, ' +
  '"record" captures a bounded take as wav, mp3, opus, flac or m4a. ' +
  'A recording always ends: duration_ms bounds it, so the call answers with a complete file.'

export function createAudioTool(toolkit) {
  const { service } = toolkit
  return {
    name: 'hypr_audio',
    description: DESCRIPTION,
    parameters: toolParameters({
      action: { type: 'string', enum: ACTIONS, required: true, description: 'The audio operation.' },
      device: { type: 'string', description: 'record: the source name or id; omitted records the default source.' },
      duration_ms: { type: 'integer', description: 'record: how long to record, ' + MIN_DURATION_MS + '-' + MAX_DURATION_MS + ' (default 3000).' },
      format: { type: 'string', enum: ['wav', 'mp3', 'opus', 'flac', 'm4a'], description: 'record: container (default wav).' },
      sample_rate: { type: 'integer', description: 'record: sample rate ' + MIN_SAMPLE_RATE + '-' + MAX_SAMPLE_RATE + ' (default 48000).' },
      channels: { type: 'integer', description: 'record: 1 for mono or 2 for stereo (default 2).' },
      path: { type: 'string', description: 'record: also write to this absolute path.' },
      save: { type: 'boolean', description: 'Keep a copy in the plugin cache (default true); false writes to the temporary directory.' },
    }),
    output: { schema: OUTPUT_SCHEMA, render: renderValue },
    async execute(args, exec) {
      return guard(async () => {
        const action = String(args.action ?? '')
        if (!ACTIONS.includes(action)) fail(Code.INVALID_ARGUMENT, 'action must be one of ' + ACTIONS.join(', ') + '.')
        if (action === 'sources') {
          const found = await listAudioSources(service.env ?? process.env, { signal: exec.signal })
          return { action, ...found }
        }
        // A recording is refused before anything starts: ffmpeg missing, an
        // impossible duration and a rate the card cannot take are all answers the
        // caller needs before a file appears.
        if (!(await hasProgram('ffmpeg', service.env ?? process.env))) {
          fail(Code.NOT_SUPPORTED, 'ffmpeg is required to record audio and is not installed.')
        }
        const durationMs = integerInRange(args.duration_ms, 3000, 'duration_ms', MIN_DURATION_MS, MAX_DURATION_MS)
        const sampleRate = integerInRange(args.sample_rate, 48000, 'sample_rate', MIN_SAMPLE_RATE, MAX_SAMPLE_RATE)
        const channels = integerInRange(args.channels, 2, 'channels', 1, 2)
        if (service.config.dryRun) {
          return { dryRun: true, would: { action, device: args.device ?? 'default', durationMs, format: args.format ?? 'wav', sampleRate, channels } }
        }
        const dir = args.save === false ? tmpdir() : audioDir(service.env ?? process.env)
        const take = await recordAudio({
          device: args.device,
          durationMs,
          sampleRate,
          channels,
          format: args.format,
          path: args.path,
          dir,
        }, service.env ?? process.env, exec.signal)
        return { action, ...take }
      })
    },
  }
}
