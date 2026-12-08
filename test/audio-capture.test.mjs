/**
 * The microphone's pure halves: the `wpctl status` parser and the argv builder.
 *
 * The fixture is the real output this machine answered, because the `Sources`
 * block appears under both Audio and Video and a parser that reads either one
 * records a camera thinking it is a microphone.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  audioArgs,
  audioPath,
  MAX_DURATION_MS,
  MAX_SAMPLE_RATE,
  MIN_DURATION_MS,
  MIN_SAMPLE_RATE,
  mimeFor,
  parseWpctlSources,
  pickAudioFormat,
  recordAudio,
} from '../lib/media/audio.js'

/** The shape `wpctl status` answers, cut to the two sections that matter. */
const STATUS = `PipeWire 'pipewire-0' [1.6.12, tzgml@tzgml, cookie:2245701889]
 ├─ Clients:
        32. WirePlumber                         [1.6.12, tzgml@tzgml, pid:447]

Audio
 ├─ Devices:
 │      48. Built-in Audio                      [alsa]
 │  
 ├─ Sinks:
 │  *   57. Built-in Audio Analog Stereo        [vol: 0.98 MUTED]
 │  
 ├─ Sources:
 │  *   58. Built-in Audio Analog Stereo        [vol: 1.00]
 │      61. USB Microphone                       [vol: 0.80]
 │  
 └─ Streams:
        67. cava

Video
 ├─ Devices:
 │      52. Integrated Camera                   [v4l2]
 │  
 ├─ Sources:
 │      70. Integrated Camera                   [v4l2]
`

test('the sources are read from the Audio section only', () => {
  const { sources } = parseWpctlSources(STATUS)
  // Two audio sources and not the camera under Video: a camera taken for a
  // microphone is a recording that answers silence.
  assert.equal(sources.length, 2)
  assert.equal(sources[0].id, 58)
  assert.equal(sources[0].name, 'Built-in Audio Analog Stereo')
  assert.equal(sources[0].default, true)
  assert.equal(sources[0].volume, 'vol: 1.00')
  assert.equal(sources[1].id, 61)
  assert.equal(sources[1].name, 'USB Microphone')
  assert.equal(sources[1].default, false)
  assert.equal(sources[1].volume, 'vol: 0.80')
})

test('a sink is not an input source', () => {
  const { sources } = parseWpctlSources(STATUS)
  // The sink has id 57 and appears before the Sources block: reading it would
  // record the speakers.
  assert.ok(!sources.some((source) => source.id === 57))
})

test('a machine with no audio section answers no sources', () => {
  assert.deepEqual(parseWpctlSources('').sources, [])
  assert.deepEqual(parseWpctlSources('Video\n ├─ Sources:\n │  70. Camera\n').sources, [])
  // A source line without a name is skipped rather than recorded as "".
  assert.deepEqual(parseWpctlSources('Audio\n ├─ Sources:\n │  *   58.\n').sources, [])
})

test('the container decides the codec', () => {
  assert.deepEqual(pickAudioFormat('mp3'), { format: 'mp3', codec: 'libmp3lame', extra: ['-b:a', '192k'] })
  assert.deepEqual(pickAudioFormat('.mp3'), { format: 'mp3', codec: 'libmp3lame', extra: ['-b:a', '192k'] })
  assert.equal(pickAudioFormat('opus').codec, 'libopus')
  assert.equal(pickAudioFormat('flac').codec, 'flac')
  assert.equal(pickAudioFormat('m4a').codec, 'aac')
  // Anything else is a wave, which is the one container that needs no codec.
  assert.deepEqual(pickAudioFormat('wav'), { format: 'wav', codec: null, extra: [] })
  assert.deepEqual(pickAudioFormat('xyz'), { format: 'wav', codec: null, extra: [] })
  assert.deepEqual(pickAudioFormat(undefined), { format: 'wav', codec: null, extra: [] })
})

test('the take is bounded and the source is named', () => {
  const plan = audioArgs({ durationMs: 2000, output: '/tmp/a.wav' })
  assert.equal(plan.seconds, 2)
  assert.equal(plan.codec, 'wav')
  assert.equal(plan.sampleRate, 48000)
  assert.equal(plan.channels, 2)
  // PulseAudio's compatibility server is the only stable input path on this
  // build, so the format is pulse and not pipewire.
  assert.equal(plan.argv[plan.argv.indexOf('-f') + 1], 'pulse')
  // No source named is the default source.
  assert.equal(plan.argv[plan.argv.indexOf('-i') + 1], 'default')
  assert.equal(plan.argv[plan.argv.indexOf('-t') + 1], '2')
  assert.equal(plan.argv[plan.argv.indexOf('-ar') + 1], '48000')
  assert.equal(plan.argv[plan.argv.indexOf('-ac') + 1], '2')
  // A wav carries no codec flag: ffmpeg picks pcm_s16le for it.
  assert.ok(!plan.argv.includes('-c:a'))
})

test('a named source and a codec are carried', () => {
  const plan = audioArgs({ device: 'USB Microphone', durationMs: 1000, sampleRate: 16000, channels: 1, extension: 'mp3', output: '/tmp/a.mp3' })
  assert.equal(plan.argv[plan.argv.indexOf('-i') + 1], 'USB Microphone')
  assert.equal(plan.argv[plan.argv.indexOf('-c:a') + 1], 'libmp3lame')
  assert.equal(plan.argv[plan.argv.indexOf('-ar') + 1], '16000')
  assert.equal(plan.argv[plan.argv.indexOf('-ac') + 1], '1')
  assert.equal(plan.codec, 'mp3')
})

test('a duration below the floor becomes the floor', () => {
  // `Number(0) || 3000` answered three seconds for a caller that asked for the
  // shortest take there is.
  assert.equal(audioArgs({ durationMs: 0, output: '/tmp/a.wav' }).seconds, MIN_DURATION_MS / 1000)
  assert.equal(audioArgs({ durationMs: undefined, output: '/tmp/a.wav' }).seconds, 3)
})

test('the mime type follows the container', () => {
  assert.equal(mimeFor('wav'), 'audio/wav')
  assert.equal(mimeFor('mp3'), 'audio/mpeg')
  assert.equal(mimeFor('opus'), 'audio/opus')
  assert.equal(mimeFor('flac'), 'audio/flac')
  assert.equal(mimeFor('m4a'), 'audio/mp4')
  assert.equal(mimeFor('unknown'), 'audio/wav')
})

test('a take path is stamped and inside its directory', () => {
  assert.equal(audioPath('/tmp/aud', 'wav', new Date('2026-12-08T02:03:04.567Z')), '/tmp/aud/take-2026-12-08T02-03-04-567Z.wav')
})

test('the bounds are real numbers', () => {
  assert.equal(MIN_DURATION_MS, 100)
  assert.equal(MAX_DURATION_MS, 1800000)
  assert.equal(MIN_SAMPLE_RATE, 8000)
  assert.equal(MAX_SAMPLE_RATE, 192000)
})

test('a cancelled recording answers ABORTED, not a broken source', async () => {
  // The same mistake as the camera: a cancel was reported as "ffmpeg could not
  // start", which sends a caller to check a microphone it cancelled on purpose.
  await assert.rejects(() => recordAudio({ durationMs: 1000 }, process.env, AbortSignal.abort()), (error) => error.code === 'ABORTED')
})

test('a negative rate or channel count is refused, not turned into -ar -1', () => {
  // `Number(-1) || 48000` is -1 (a negative number is truthy), and the argv
  // carried `-ar -1 -ac -1`, which ffmpeg rejects with a message about the
  // encoder instead of about the argument.
  assert.throws(() => audioArgs({ sampleRate: -1, output: '/tmp/a.wav' }), (error) => error.code === 'INVALID_ARGUMENT')
  assert.throws(() => audioArgs({ channels: -1, output: '/tmp/a.wav' }), (error) => error.code === 'INVALID_ARGUMENT')
  // Zero is the documented "unset" and still takes the default.
  const zero = audioArgs({ sampleRate: 0, channels: 0, output: '/tmp/a.wav' })
  assert.equal(zero.sampleRate, 48000)
  assert.equal(zero.channels, 2)
  // A real rate passes through.
  assert.equal(audioArgs({ sampleRate: 8000, output: '/tmp/a.wav' }).sampleRate, 8000)
})
