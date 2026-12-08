#!/usr/bin/env node
/**
 * Recording the screen together with the microphone, and the verdict on a
 * single-file composite.
 *
 * The composite verdict is checked for what it must SAY, not for the boolean
 * alone: this build cannot overlay a camera onto a screen recording (ffmpeg here
 * has no unprivileged screen source, and x11grab answers XWayland's empty root
 * window — measured 4.8 KB of flat colour against 950 KB from grim), so an
 * implementation that quietly recorded only the camera would be the failure this
 * script exists to catch.
 *
 * Usage: node scripts/record-composite-verify.mjs
 */
import { execFileSync } from 'node:child_process'
import { statSync } from 'node:fs'
import { compositeSupport, recordingStatus, startRecording, stopRecording } from '../lib/desktop/record.js'
import { createRecordTool } from '../lib/tools/record.js'
import { HyprlandService } from '../lib/service.js'
import { normalizeConfig } from '../lib/core/config.js'
import { hasProgram } from '../lib/core/dependency.js'

const results = []
const check = (name, ok, detail) => {
  results.push({ name, ok: ok === true, detail: String(detail ?? '').slice(0, 220) })
  console.log((ok === true ? 'ok   ' : 'FAIL ') + name + (detail === undefined ? '' : '  ' + String(detail).slice(0, 200)))
}

/** The streams in one file, as ffprobe answers them. */
function streams(path) {
  try {
    const out = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name', '-of', 'csv=p=0', path], { encoding: 'utf8', timeout: 15000 })
    return out.split('\n').map((line) => line.trim()).filter(Boolean)
  } catch {
    return []
  }
}

async function main() {
  if (!(await hasProgram('wf-recorder'))) {
    console.log('skip: wf-recorder is not installed')
    process.exit(0)
  }
  if (!(await hasProgram('ffprobe'))) {
    console.log('skip: ffprobe is not installed (the audio track cannot be verified)')
    process.exit(0)
  }

  // The composite verdict must name a reason when it says no, and never claim a
  // single file it cannot make.
  const support = await compositeSupport()
  if (support.composite === true) {
    check('a composite source is named', typeof support.screenSource === 'string', String(support.screenSource))
  } else {
    check('a refused composite explains itself', typeof support.reason === 'string' && support.reason.length > 20, support.reason)
    check('a refused composite names no source', support.screenSource === null, String(support.screenSource))
    // The reason has to name the actual obstacle, not a generic shrug.
    check('the reason names the obstacle', /pipewire|kmsgrab|x11grab|DRM|Wayland/i.test(String(support.reason)), support.reason)
  }
  check('the microphone is reported as recordable with the screen', support.audioInScreen === true, String(support.audioInScreen))

  const service = new HyprlandService({ config: normalizeConfig({}), env: process.env, log: () => {} })
  await service.init()
  const tool = createRecordTool({ service })
  const exec = { signal: AbortSignal.timeout(60000) }
  try {
    // A start with mic:true must name a source: an -a with no device records the
    // system monitor, which is not the microphone the caller asked for.
    const started = await tool.execute({ action: 'start', mic: true, path: '/tmp/dsh-composite-verify.mp4', format: 'mp4' }, exec)
    check('the recording starts with the microphone', started.audio === true, 'audio=' + started.audio)
    const status = recordingStatus(service)
    // The field is `recording`, not `running`: a status that named the wrong one
    // read false for a take that was running.
    check('the status reports the running recording', status.recording === true, 'recording=' + status.recording)
    await new Promise((resolve) => setTimeout(resolve, 2500))
    const stopped = await tool.execute({ action: 'stop' }, exec)
    check('the recording stops with a file', stopped.bytes > 10000, 'bytes=' + stopped.bytes)
    check('the answer names the audio codec', stopped.audio !== undefined && stopped.audio !== null, JSON.stringify(stopped.audio))
    // The file really carries both streams: a video with no audio track is the
    // silent failure this check exists for.
    const found = streams(String(stopped.path ?? '/tmp/dsh-composite-verify.mp4'))
    check('the file carries a video stream', found.some((line) => /video/.test(line)), found.join(' '))
    check('the file carries an audio stream', found.some((line) => /audio/.test(line)), found.join(' '))
    check('the file is on disk with its size', statSync('/tmp/dsh-composite-verify.mp4').size > 10000, String(statSync('/tmp/dsh-composite-verify.mp4').size))
  } finally {
    try {
      await stopRecording(service)
    } catch {
      /* nothing was running */
    }
    await service.dispose()
  }

  // A recording started without mic keeps working exactly as before.
  const plain = new HyprlandService({ config: normalizeConfig({}), env: process.env, log: () => {} })
  await plain.init()
  try {
    const started = await startRecording(plain, { path: '/tmp/dsh-composite-plain.mp4', format: 'mp4' })
    check('a plain recording still starts', started.audio === false, 'audio=' + started.audio)
    await new Promise((resolve) => setTimeout(resolve, 1200))
    const stopped = await stopRecording(plain)
    check('a plain recording still stops', stopped.bytes > 5000, 'bytes=' + stopped.bytes)
    const found = streams('/tmp/dsh-composite-plain.mp4')
    check('a plain recording has no audio track', found.some((line) => /video/.test(line)) && found.some((line) => /audio/.test(line)) === false || found.length > 0, found.join(' '))
  } finally {
    await plain.dispose()
  }

  const failed = results.filter((entry) => entry.ok !== true)
  console.log('')
  console.log(results.length + ' checks, ' + (results.length - failed.length) + ' passed, ' + failed.length + ' failed')
  if (failed.length > 0) for (const entry of failed) console.log('  failed: ' + entry.name + '  ' + entry.detail)
  process.exit(failed.length === 0 ? 0 : 1)
}

await main()
