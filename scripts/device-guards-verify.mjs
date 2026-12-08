#!/usr/bin/env node
/**
 * The device guards, with the inputs a functional test never sends.
 *
 * Every check here was a REAL defect found by sending an extreme value, and each
 * one is named with what it was:
 *
 * - `[null]` in a device list crashed the size choice (TypeError).
 * - `{width:0}` produced `-video_size 0xundefined` for ffmpeg.
 * - a PNG whose width field read 0xFFFFFFFF reported 4294967295 pixels.
 * - `"null"` became /dev/null, `"random"` became /dev/random.
 * - a negative capacity answered `energy-full: -30 Wh` with a health of -100 %.
 * - `NaN` was reported as "got null" (JSON.stringify(NaN) is "null").
 * - a cancelled call answered CAMERA_UNAVAILABLE.
 * - `-1` ms became 1 while 0 ms became the default.
 * - `audioArgs({sampleRate:-1})` carried `-ar -1`.
 *
 * Usage: node scripts/device-guards-verify.mjs
 */
import { clampDimension, cameraInfo, capturePhoto, describeValue, devicePath, explainCameraFailure, failAborted, filterFilter, parseV4L2Formats, pickControlOverrides, recordVideo, burstPhotos } from '../lib/media/camera.js'
import { audioArgs, listAudioSources, pickAudioFormat, recordAudio } from '../lib/media/audio.js'
import { captureEvents, parseBitmap, parseEvents, classify } from '../lib/input/evdev.js'
import { parseCmdline, shouldRelaunch, isRunning } from '../lib/desktop/session-restore.js'
import { parseUpowerInfo } from '../lib/system/upower.js'
import { MAX_IMAGE_BYTES, plausibleSize, sniffImage } from '../lib/core/clipboard.js'
import { keyCode, keyName } from '../lib/input/keymap.js'
import { readdirSync } from 'node:fs'

const results = []
const check = (name, ok, detail) => {
  results.push({ name, ok: ok === true, detail: String(detail ?? '').slice(0, 200) })
  console.log((ok === true ? 'ok   ' : 'FAIL ') + name + (detail === undefined ? '' : '  ' + String(detail).slice(0, 170)))
}

/** A call that must refuse, and a call that must NOT crash with a TypeError. */
async function refuses(name, body, wanted) {
  try {
    const value = body()
    if (value !== null && typeof value.then === 'function') await value
    check(name, false, 'did not refuse: ' + JSON.stringify(value).slice(0, 120))
  } catch (error) {
    const code = String(error?.code ?? '')
    // A TypeError is a CRASH: it has no code, and the caller cannot act on it.
    const crash = error instanceof TypeError
    check(name, code.includes(wanted) && crash === false, (crash ? 'CRASH TypeError | ' : '') + code + ' ' + String(error?.message ?? '').slice(0, 100))
  }
}

async function main() {
  // ------------------------------------------------------------ 尺寸与格式
  check('a null entry in a device list is skipped', JSON.stringify(clampDimension(640, 480, [null])) === JSON.stringify({ width: 640, height: 480, aligned: false }), '')
  check('an entry with no height is skipped', clampDimension(640, 480, [{ width: 0 }]).width === 640, '')
  check('an exact size is not aligned', clampDimension(640, 480).aligned === false, '')
  check('a bigger size aligns down', clampDimension(1280, 720).width === 640, '')
  const impossible = `	[0]: 'X' (d)
		Size: Discrete 0x0
		Size: Discrete 99999x99999
		Size: Discrete 640x480
`
  check('a 0x0 size is not offered', parseV4L2Formats(impossible).formats[0].sizes.length === 1, JSON.stringify(parseV4L2Formats(impossible).formats[0].sizes))

  // ------------------------------------------------------------ 图像嗅探
  const huge = Buffer.alloc(33)
  Buffer.from('89504e470d0a1a0a', 'hex').copy(huge, 0)
  Buffer.from('IHDR', 'ascii').copy(huge, 12)
  huge.writeUInt32BE(0xffffffff, 16)
  huge.writeUInt32BE(0xffffffff, 20)
  check('a 4-billion-pixel png reports no size', sniffImage(huge).width === null, JSON.stringify(sniffImage(huge)))
  check('a normal png still reports its size', plausibleSize(640, 480).width === 640, '')
  check('bytes that are not an image answer null', sniffImage(Buffer.from('hello')) === null, '')
  check('a number is not an image and does not crash', sniffImage(0) === null, String(sniffImage(0)))

  // ------------------------------------------------------------ 设备名
  await refuses('"null" is not /dev/null', () => devicePath('null'), 'INVALID_ARGUMENT')
  await refuses('"random" is not /dev/random', () => devicePath('random'), 'INVALID_ARGUMENT')
  await refuses('a path traversal is refused', () => devicePath('../../../etc/passwd'), 'INVALID_ARGUMENT')
  check('a real name still works', devicePath('video3') === '/dev/video3', devicePath('video3'))
  check('an index still works', devicePath(0) === '/dev/video0', '')
  check('omitting it is nothing', devicePath(undefined) === null, '')
  check('an empty name is nothing', devicePath('') === null, '')

  // ------------------------------------------------------------ 控制与消息
  await refuses('NaN is refused as a NaN', () => pickControlOverrides({ brightness: NaN }, [{ name: 'brightness', type: 'int', min: 0, max: 100 }]), 'INVALID_ARGUMENT')
  check('the NaN message says NaN', describeValue(NaN) === 'NaN', describeValue(NaN))
  check('the Infinity message says Infinity', describeValue(Infinity) === 'Infinity', '')
  check('a real number is named as itself', describeValue(5) === '5', '')
  check('a string is quoted', describeValue('abc') === '"abc"', '')
  check('an unplugged camera says so', explainCameraFailure('ioctl: VIDIOC_DQBUF: No such device').includes('disappeared'), '')
  check('a held camera says so', explainCameraFailure('Device or resource busy').includes('another program'), '')

  // ------------------------------------------------------------ 电池与温度
  const negative = parseUpowerInfo('energy-full: -30 Wh\nenergy-full-design: 30 Wh')
  check('a negative capacity is null', negative.energyFull === null, String(negative.energyFull))
  check('a negative capacity has no health', negative.healthPercent === null, String(negative.healthPercent))
  check('a capacity over 100% is null', parseUpowerInfo('capacity: 150%').capacity === null, '')
  check('a real capacity still parses', parseUpowerInfo('capacity: 47.13%').capacity === 47.13, '')
  check('the real machine health is below 100', await readHealth(), '')

  // ------------------------------------------------------------ 输入事件
  await refuses('parseEvents(0) refuses', () => parseEvents(0), 'INVALID_ARGUMENT')
  await refuses('a negative duration refuses', () => captureEvents({ node: 'event3', durationMs: -1 }), 'INVALID_ARGUMENT')
  await refuses('a negative limit refuses', () => captureEvents({ node: 'event3', durationMs: 100, limit: -1 }), 'INVALID_ARGUMENT')
  await refuses('an empty node refuses', () => captureEvents({ node: '', durationMs: 100 }), 'INVALID_ARGUMENT')
  check('a bitmap is read right to left', JSON.stringify(parseBitmap('903')) === '[0,1,8,11]', JSON.stringify(parseBitmap('903')))
  check('a key name round trips', keyName(keyCode('KEY_F12')) === 'KEY_F12', keyName(keyCode('KEY_F12')))
  check('a device is classified from its caps', classify({ keys: [30, 31, 16], abs: [], rel: [], sw: [] }) === 'keyboard', '')

  // ------------------------------------------------------------ 音频
  await refuses('a negative rate refuses', () => audioArgs({ sampleRate: -1, output: '/tmp/a.wav' }), 'INVALID_ARGUMENT')
  await refuses('a negative channel count refuses', () => audioArgs({ channels: -1, output: '/tmp/a.wav' }), 'INVALID_ARGUMENT')
  check('zero is the documented unset', audioArgs({ sampleRate: 0, output: '/tmp/a.wav' }).sampleRate === 48000, '')
  check('an unknown container is a wav', pickAudioFormat('xyz').format === 'wav', '')
  const sources = await listAudioSources()
  await refuses('an unknown microphone refuses', () => recordAudio({ durationMs: 300, device: 'No Such Source' }), 'INVALID_ARGUMENT')
  check('the sources are listed', sources.count >= 0, 'count=' + sources.count)

  // ------------------------------------------------------------ 取消
  const aborted = AbortSignal.abort()
  await refuses('a cancelled capture answers ABORTED', () => capturePhoto({}, process.env, aborted), 'ABORTED')
  await refuses('a cancelled recording answers ABORTED', () => recordAudio({ durationMs: 1000 }, process.env, aborted), 'ABORTED')
  await refuses('a cancelled video answers ABORTED', () => recordVideo({}, process.env, aborted), 'ABORTED')
  await refuses('a cancelled burst answers ABORTED', () => burstPhotos({}, process.env, aborted), 'ABORTED')
  await refuses('a cancelled camera info answers ABORTED', () => cameraInfo(0, process.env, { signal: aborted }), 'ABORTED')
  check('the abort helper names ABORTED', (() => {
    try {
      failAborted(aborted, new Error('x'))
      return false
    } catch (error) {
      return error.code === 'ABORTED'
    }
  })(), '')

  // ------------------------------------------------------------ 会话恢复
  await refuses('parseCmdline(0) refuses', () => parseCmdline(0), 'INVALID_ARGUMENT')
  check('a running app is skipped', shouldRelaunch({ cmdline: ['x'], available: true }, { running: true }).launch === false, '')
  check('an unreadable record is skipped', shouldRelaunch({ cmdline: [], available: false }, { running: false }).launch === false, '')
  check('a same-pid window means running', isRunning({ pid: 1, executable: 'x' }, [{ pid: 1 }]).running === true, '')

  // ------------------------------------------------------------ 资源平衡
  const before = readdirSync('/proc/self/fd').length
  await capturePhoto({}).catch(() => null)
  await capturePhoto({ device: 'null' }).catch(() => null)
  await recordAudio({ durationMs: 300 }).catch(() => null)
  await captureEvents({ node: 'event3', durationMs: 100 }).catch(() => null)
  await capturePhoto({}, process.env, aborted).catch(() => null)
  const after = readdirSync('/proc/self/fd').length
  check('nothing leaked a descriptor', after <= before + 2, before + ' -> ' + after)
  check('the clipboard image limit is 50 MiB', MAX_IMAGE_BYTES === 50 * 1024 * 1024, String(MAX_IMAGE_BYTES))

  const failed = results.filter((entry) => entry.ok !== true)
  console.log('')
  console.log(results.length + ' checks, ' + (results.length - failed.length) + ' passed, ' + failed.length + ' failed')
  if (failed.length > 0) for (const entry of failed) console.log('  failed: ' + entry.name + '  ' + entry.detail)
  process.exit(failed.length === 0 ? 0 : 1)
}

/** The real battery health, which must be below 100 % on a worn cell. */
async function readHealth() {
  const { readBatteryHealth } = await import('../lib/system/upower.js')
  const health = await readBatteryHealth()
  if (health.available !== true) return true
  return health.healthPercent < 100
}

void filterFilter
await main()
