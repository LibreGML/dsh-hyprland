#!/usr/bin/env node
/**
 * The microphone against the real PipeWire source.
 *
 * A recording that exits 0 and writes 44 bytes is an empty file, so every take
 * is checked for the data a real recording carries: a wav's data section, an
 * mp3's sync word, an opus' OggS head.
 *
 * Usage: node scripts/audio-capture-verify.mjs
 */
import { open } from 'node:fs/promises'
import { hasProgram } from '../lib/core/dependency.js'
import { listAudioSources, MAX_DURATION_MS, MAX_SAMPLE_RATE, MIN_DURATION_MS, MIN_SAMPLE_RATE, recordAudio } from '../lib/media/audio.js'

const results = []
const check = (name, ok, detail) => {
  results.push({ name, ok: ok === true, detail: String(detail ?? '').slice(0, 200) })
  console.log((ok === true ? 'ok   ' : 'FAIL ') + name + (detail === undefined ? '' : '  ' + String(detail).slice(0, 180)))
}

async function refuses(name, body, wanted) {
  try {
    const value = await body()
    check(name, false, 'did not refuse: ' + JSON.stringify(value).slice(0, 120))
  } catch (error) {
    check(name, String(error?.code ?? error?.message ?? '').includes(wanted), String(error?.code ?? error?.message ?? ''))
  }
}

/** The first bytes of a file, which is what identifies a container. */
async function readHead(path, count) {
  const handle = await open(path, 'r')
  try {
    const buffer = Buffer.alloc(count)
    await handle.read(buffer, 0, count, 0)
    return buffer
  } finally {
    await handle.close()
  }
}

async function main() {
  if (!(await hasProgram('ffmpeg'))) {
    console.log('skip: ffmpeg is not installed')
    process.exit(0)
  }
  const found = await listAudioSources()
  if (found.count === 0) {
    console.log('skip: this machine reports no audio input source')
    process.exit(0)
  }
  check('a source is listed', found.count >= 1, 'count=' + found.count)
  check('the default source is named', found.defaultSource !== null, String(found.defaultSource))
  check('the source has an id', Number.isFinite(found.sources[0].id), String(found.sources[0].id))

  const wav = await recordAudio({ durationMs: 1500 })
  check('a wav is written', wav.bytes > 100000, 'bytes=' + wav.bytes)
  check('the wav is 48 kHz stereo', wav.sampleRate === 48000 && wav.channels === 2, wav.sampleRate + 'Hz ' + wav.channels + 'ch')
  // RIFF....WAVE is the only way to know the bytes are a wave and not an error
  // message that happened to be written to the path.
  const wavHead = await readHead(wav.path, 12)
  check('the file starts with RIFF and WAVE', wavHead.subarray(0, 4).toString('ascii') === 'RIFF' && wavHead.subarray(8, 12).toString('ascii') === 'WAVE', wavHead.toString('ascii').replace(/[^ -~]/g, '.'))

  const mp3 = await recordAudio({ durationMs: 1000, format: 'mp3' })
  const mp3Head = await readHead(mp3.path, 3)
  // An mp3 starts with an ID3 tag or a frame sync; both are accepted.
  const mp3Ok = mp3Head.subarray(0, 3).toString('ascii') === 'ID3' || (mp3Head[0] === 0xff && (mp3Head[1] & 0xe0) === 0xe0)
  check('an mp3 starts with a tag or a frame sync', mp3Ok, mp3Head.toString('hex'))

  const opus = await recordAudio({ durationMs: 1000, format: 'opus' })
  const opusHead = await readHead(opus.path, 4)
  check('an opus starts with OggS', opusHead.toString('ascii') === 'OggS', opusHead.toString('ascii').replace(/[^ -~]/g, '.'))

  const mono = await recordAudio({ durationMs: 800, channels: 1 })
  check('a mono take is written', mono.channels === 1 && mono.bytes > 10000, 'channels=' + mono.channels + ' bytes=' + mono.bytes)

  const lowRate = await recordAudio({ durationMs: 500, sampleRate: 8000 })
  check('an 8 kHz take is written', lowRate.sampleRate === 8000 && lowRate.bytes > 1000, lowRate.sampleRate + 'Hz bytes=' + lowRate.bytes)

  await refuses('a duration below the floor refuses', () => recordAudio({ durationMs: MIN_DURATION_MS - 1 }), 'INVALID_ARGUMENT')
  await refuses('a duration over the ceiling refuses', () => recordAudio({ durationMs: MAX_DURATION_MS + 1 }), 'INVALID_ARGUMENT')
  await refuses('a rate below the floor refuses', () => recordAudio({ sampleRate: MIN_SAMPLE_RATE - 1 }), 'INVALID_ARGUMENT')
  await refuses('a rate over the ceiling refuses', () => recordAudio({ sampleRate: MAX_SAMPLE_RATE + 1 }), 'INVALID_ARGUMENT')
  await refuses('three channels refuses', () => recordAudio({ channels: 3 }), 'INVALID_ARGUMENT')
  // A name that is not a source is a wrong ARGUMENT and not a broken microphone:
  // PulseAudio's compatibility server would silently record the default source,
  // which is a take of someone else's audio with no sign of the mistake.
  await refuses('a source that does not exist refuses', () => recordAudio({ durationMs: 500, device: 'No Such Source' }), 'INVALID_ARGUMENT')

  const failed = results.filter((entry) => entry.ok !== true)
  console.log('')
  console.log(results.length + ' checks, ' + (results.length - failed.length) + ' passed, ' + failed.length + ' failed')
  if (failed.length > 0) for (const entry of failed) console.log('  failed: ' + entry.name + '  ' + entry.detail)
  process.exit(failed.length === 0 ? 0 : 1)
}

await main()
