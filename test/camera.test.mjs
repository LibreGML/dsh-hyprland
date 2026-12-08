/**
 * The camera's pure halves: the parsers, the argv builders and the guards.
 *
 * Every fixture below is a slice of output this machine's Integrated Camera
 * really answered, because a parser tuned to an invented shape passes its own
 * test and fails on the device.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  burstArgs,
  burstPattern,
  cameraArgs,
  capturePhoto,
  capturePath,
  clampDimension,
  DEFAULT_SIZES,
  describeValue,
  devicePath,
  explainCameraFailure,
  failAborted,
  filterFilter,
  MAX_DURATION_MS,
  MAX_FRAMES,
  MIN_INTERVAL_MS,
  cameraInfo,
  parseV4L2Controls,
  parseV4L2Formats,
  pickControlOverrides,
  recordArgs,
  recordVideo,
  burstPhotos,
} from '../lib/media/camera.js'

test('the controls parse the shape v4l2-ctl really answers', () => {
  // The real output nests three types: int, bool and menu.
  const text = `
User Controls

                     brightness 0x00980900 (int)    : min=0 max=100 step=1 default=50 value=50 flags=has-min-max
                       contrast 0x00980901 (int)    : min=0 max=100 step=1 default=50 value=50 flags=has-min-max
        white_balance_automatic 0x0098090c (bool)   : default=1 value=1
           power_line_frequency 0x00980918 (menu)   : min=0 max=2 default=1 value=1 (50 Hz)
`
  const { controls } = parseV4L2Controls(text)
  // Four control lines are in the fixture above: three are read and the fourth
  // (power_line_frequency) is the menu case at the end.
  assert.equal(controls.length, 4)
  assert.equal(controls[0].name, 'brightness')
  assert.equal(controls[0].type, 'int')
  assert.equal(controls[0].min, 0)
  assert.equal(controls[0].max, 100)
  assert.equal(controls[0].value, 50)
  assert.deepEqual(controls[0].flags, ['has-min-max'])
  // A bool carries no min/max, which is null and not 0: a range of 0..0 would
  // refuse every value.
  assert.equal(controls[2].type, 'bool')
  assert.equal(controls[2].min, null)
  assert.equal(controls[2].value, 1)
  // A menu's value is an index and its trailing "(50 Hz)" is not a field.
  assert.equal(controls[3].type, 'menu')
  assert.equal(controls[3].max, 2)
  assert.deepEqual(controls[3].flags, [])
})

test('a line that is not a control is skipped', () => {
  const { controls } = parseV4L2Controls('User Controls\n\nfoo: bar\n  not_a_control\n')
  assert.deepEqual(controls, [])
  assert.deepEqual(parseV4L2Controls(undefined).controls, [])
})

test('the formats parse the nested sizes this camera answers', () => {
  const text = `
ioctl: VIDIOC_ENUM_FMT
	Type: Video Capture

	[0]: 'YUYV' (YUYV 4:2:2)
		Size: Discrete 640x480
			Interval: Discrete 0.033s (30.000 fps)
			Interval: Discrete 0.033s (30.000 fps)
		Size: Discrete 320x240
			Interval: Discrete 0.033s (30.000 fps)
`
  const { formats } = parseV4L2Formats(text)
  assert.equal(formats.length, 1)
  assert.equal(formats[0].pixelformat, 'YUYV')
  assert.equal(formats[0].description, 'YUYV 4:2:2')
  assert.equal(formats[0].sizes.length, 2)
  assert.deepEqual(formats[0].sizes[0], { width: 640, height: 480, fps: [30, 30] })
  // A size that belongs to no format cannot be requested, so nothing outside a
  // format is collected.
  assert.deepEqual(parseV4L2Formats('		Size: Discrete 800x600\n').formats, [])
})

test('a requested size is aligned to one the device answers', () => {
  // An exact size is not "aligned": a caller that asked for 640x480 got it.
  assert.deepEqual(clampDimension(640, 480), { width: 640, height: 480, aligned: false })
  const big = clampDimension(1280, 720)
  assert.equal(big.aligned, true)
  assert.deepEqual({ width: big.width, height: big.height }, { width: 640, height: 480 })
  assert.deepEqual(big.requested, { width: 1280, height: 720 })
  const tiny = clampDimension(100, 100)
  assert.deepEqual({ width: tiny.width, height: tiny.height }, { width: 160, height: 120 })
  // A device that reports nothing falls back to the sizes this class answers.
  assert.deepEqual(
    { width: clampDimension(640, 480, []).width, height: clampDimension(640, 480, []).height },
    { width: 640, height: 480 },
  )
  assert.deepEqual(DEFAULT_SIZES.map((size) => size.width), [640, 320, 160])
})

test('the mirror and flip filters are one comma string or nothing', () => {
  assert.equal(filterFilter({}), null)
  assert.equal(filterFilter({ mirror: false }), null)
  assert.equal(filterFilter({ mirror: true }), 'hflip')
  assert.equal(filterFilter({ flip: 'horizontal' }), 'hflip')
  assert.equal(filterFilter({ flip: 'vertical' }), 'vflip')
  // "both" is the two filters, in the order ffmpeg applies them.
  assert.equal(filterFilter({ flip: 'both' }), 'hflip,vflip')
  // mirror plus vertical is both axes, which is the only combination that cannot
  // be asked for with one key.
  assert.equal(filterFilter({ mirror: true, flip: 'vertical' }), 'hflip,vflip')
})

test('a control override is checked against the device', () => {
  const controls = [
    { name: 'brightness', type: 'int', min: 0, max: 100 },
    { name: 'white_balance_automatic', type: 'bool', min: null, max: null },
  ]
  assert.deepEqual(pickControlOverrides({ brightness: 60 }, controls), [{ name: 'brightness', value: 60 }])
  // A bool accepts a boolean, a 1 and a "1": each is what a caller sends.
  assert.deepEqual(pickControlOverrides({ white_balance_automatic: true }, controls), [{ name: 'white_balance_automatic', value: 1 }])
  assert.deepEqual(pickControlOverrides({ white_balance_automatic: false }, controls), [{ name: 'white_balance_automatic', value: 0 }])
  assert.deepEqual(pickControlOverrides({}, controls), [])
  assert.deepEqual(pickControlOverrides(undefined, controls), [])
  // A name the device lacks names the ones it has, because a silently dropped
  // override is a picture taken with the wrong settings.
  assert.throws(() => pickControlOverrides({ nope: 1 }, controls), /has no control "nope".*brightness/)
  // A value outside the control's own range names that range.
  assert.throws(() => pickControlOverrides({ brightness: 101 }, controls), /at most 100/)
  assert.throws(() => pickControlOverrides({ brightness: -1 }, controls), /at least 0/)
  assert.throws(() => pickControlOverrides({ brightness: 'x' }, controls), /needs a finite number/)
  assert.throws(() => pickControlOverrides([], controls), /must be an object/)
})

test('the photo argv carries the frame bound and the format', () => {
  const jpeg = cameraArgs({ device: '/dev/video0', quality: 85, output: '/tmp/a.jpg' })
  assert.ok(jpeg.argv.includes('-frames:v'))
  // One frame is what makes ffmpeg exit instead of recording forever.
  assert.equal(jpeg.argv[jpeg.argv.indexOf('-frames:v') + 1], '1')
  assert.equal(jpeg.argv[jpeg.argv.indexOf('-i') + 1], '/dev/video0')
  assert.ok(jpeg.argv.includes('-q:v'))
  assert.equal(jpeg.argv.at(-1), '/tmp/a.jpg')
  // A PNG takes no quality: the muxer ignores -q:v and warns about it.
  const png = cameraArgs({ format: 'png', output: '/tmp/a.png' })
  assert.ok(!png.argv.includes('-q:v'))
  // The mirror is a filter, and it is carried as -vf.
  const mirrored = cameraArgs({ mirror: true, output: '/tmp/a.jpg' })
  assert.equal(mirrored.argv[mirrored.argv.indexOf('-vf') + 1], 'hflip')
})

test('the record argv always bounds its duration', () => {
  const plan = recordArgs({ device: '/dev/video0', durationMs: 2000, output: '/tmp/a.mp4' })
  assert.equal(plan.seconds, 2)
  assert.equal(plan.argv[plan.argv.indexOf('-t') + 1], '2')
  // A duration below the floor becomes the floor: ffmpeg answers -t 0 with an
  // empty file.
  assert.equal(recordArgs({ durationMs: 0, output: '/tmp/a.mp4' }).seconds, 0.1)
  assert.equal(recordArgs({ durationMs: 2000, fps: 15, output: '/tmp/a.mp4' }).argv.includes('-r'), true)
})

test('the burst argv expands one pattern into a bounded set', () => {
  const plan = burstArgs({ device: '/dev/video0', frames: 3, intervalMs: 500, pattern: '/tmp/b-%03d.jpg' })
  assert.equal(plan.frames, 3)
  assert.equal(plan.argv[plan.argv.indexOf('-frames:v') + 1], '3')
  // The interval is an fps filter, which is the only place a rate below 1 fps
  // can be asked for.
  const filter = plan.argv[plan.argv.indexOf('-vf') + 1]
  assert.match(filter, /^fps=1\/0\.500/)
  assert.equal(plan.argv.at(-1), '/tmp/b-%03d.jpg')
  // The bounds hold against a caller that asks for more.
  assert.equal(burstArgs({ frames: MAX_FRAMES + 50, pattern: '/tmp/b-%03d.jpg' }).frames, MAX_FRAMES)
  assert.equal(burstArgs({ frames: 0, pattern: '/tmp/b-%03d.jpg' }).frames, 5)
  assert.equal(burstArgs({ intervalMs: MIN_INTERVAL_MS - 50, pattern: '/tmp/b-%03d.jpg' }).pattern, '/tmp/b-%03d.jpg')
})

test('a device is named by index or path', () => {
  assert.equal(devicePath(0), '/dev/video0')
  assert.equal(devicePath('0'), '/dev/video0')
  assert.equal(devicePath(2), '/dev/video2')
  assert.equal(devicePath('/dev/video1'), '/dev/video1')
  assert.equal(devicePath('video3'), '/dev/video3')
  // Nothing named is the first camera, which the caller resolves.
  assert.equal(devicePath(''), null)
  assert.equal(devicePath(undefined), null)
  assert.equal(devicePath(null), null)
})

test('a capture path is stamped and inside its directory', () => {
  const path = capturePath('/tmp/cam', 'jpg', new Date('2026-12-08T02:03:04.567Z'))
  assert.equal(path, '/tmp/cam/shot-2026-12-08T02-03-04-567Z.jpg')
  // The burst pattern keeps the %03d that ffmpeg expands.
  assert.match(burstPattern('/tmp/cam', new Date('2026-12-08T02:03:04.567Z')), /burst-2026-12-08T02-03-04-567Z-%03d\.jpg$/)
})

test('the duration ceiling is a real bound', () => {
  assert.equal(MAX_DURATION_MS, 600000)
  assert.equal(MAX_FRAMES, 100)
  assert.equal(MIN_INTERVAL_MS, 100)
})

test('a camera failure names what to do about it', () => {
  // An unplugged device, a held device and a wrong size need different answers:
  // "refused" lost the one thing a caller acts on.
  assert.match(explainCameraFailure('ioctl: VIDIOC_DQBUF: No such device'), /disappeared/)
  assert.match(explainCameraFailure('ENODEV: the device vanished'), /disappeared/)
  assert.match(explainCameraFailure('Device or resource busy'), /another program is using/)
  assert.match(explainCameraFailure('Invalid argument'), /refused the size or format/)
  assert.match(explainCameraFailure('Permission denied'), /cannot be read by this user/)
  // An unknown failure is passed through rather than turned into a guess.
  assert.match(explainCameraFailure('some new ffmpeg error'), /some new ffmpeg error/)
  assert.equal(explainCameraFailure(''), '')
  assert.equal(explainCameraFailure(undefined), '')
})

test('an empty device name is refused by every camera call', () => {
  // "" is not "the first camera": a caller that meant to name one and sent an
  // empty string got a picture from a device it did not ask for.
  assert.equal(devicePath(''), null)
  assert.equal(devicePath(undefined), null)
  assert.equal(devicePath(null), null)
})

test('a camera call refuses an empty device before touching the hardware', async () => {
  // The refusal happens before ffmpeg or v4l2-ctl is spawned, so it holds on a
  // machine with no camera at all.
  await assert.rejects(() => capturePhoto({ device: '' }), (error) => error.code === 'INVALID_ARGUMENT')
  await assert.rejects(() => cameraInfo(''), (error) => error.code === 'INVALID_ARGUMENT')
  await assert.rejects(() => recordVideo({ device: '' }), (error) => error.code === 'INVALID_ARGUMENT')
  await assert.rejects(() => burstPhotos({ device: '' }), (error) => error.code === 'INVALID_ARGUMENT')
})

test('a corrupted device list never crashes the size choice', () => {
  // A null entry threw "Cannot read properties of null" out of the size choice.
  assert.deepEqual(clampDimension(640, 480, [null]), { width: 640, height: 480, aligned: false })
  // An entry with no height answered width 0 and height undefined, which became
  // `-video_size 0xundefined` for ffmpeg.
  assert.deepEqual(clampDimension(640, 480, [{ width: 0 }]), { width: 640, height: 480, aligned: false })
  assert.deepEqual(clampDimension(640, 480, [{}]), { width: 640, height: 480, aligned: false })
  // A numeric string is still a size, which is what a JSON round trip produces.
  assert.deepEqual(clampDimension(1280, 720, [{ width: '640', height: '480' }]), { width: 640, height: 480, aligned: true, requested: { width: 1280, height: 720 } })
})

test('an impossible size is not offered to a caller', () => {
  // A device does not answer 0x0 or 99999x99999: those lines are malformed.
  const impossible = `	[0]: 'X' (d)
		Size: Discrete 0x0
		Size: Discrete 99999x99999
		Size: Discrete 640x480
`
  const { formats } = parseV4L2Formats(impossible)
  assert.equal(formats[0].sizes.length, 1)
  assert.equal(formats[0].sizes[0].width, 640)
})

test('a NaN control value is named as NaN', () => {
  // `JSON.stringify(NaN)` is "null", and a message that said "got null" hid what
  // the caller sent.
  assert.equal(describeValue(NaN), 'NaN')
  assert.equal(describeValue(Infinity), 'Infinity')
  assert.equal(describeValue(-Infinity), '-Infinity')
  assert.equal(describeValue(5), '5')
  assert.equal(describeValue('abc'), '"abc"')
  assert.throws(() => pickControlOverrides({ brightness: NaN }, [{ name: 'brightness', type: 'int', min: 0, max: 100 }]), /got NaN/)
})

test('a device name that is not a camera is refused, not turned into /dev/null', () => {
  // A bare name became "/dev/<name>": "null" was /dev/null and "random" was
  // /dev/random (measured), and the capture answered "the camera at /dev/null
  // refused" for a camera nobody named. Returning null instead made the caller
  // take a picture from the FIRST camera, which is worse: a wrong picture.
  assert.throws(() => devicePath('null'), (error) => error.code === 'INVALID_ARGUMENT')
  assert.throws(() => devicePath('random'), (error) => error.code === 'INVALID_ARGUMENT')
  assert.throws(() => devicePath('../../../etc/passwd'), (error) => error.code === 'INVALID_ARGUMENT')
  // A real name, an index, a path and nothing at all still work.
  assert.equal(devicePath('video3'), '/dev/video3')
  assert.equal(devicePath(3), '/dev/video3')
  assert.equal(devicePath('/dev/video1'), '/dev/video1')
  assert.equal(devicePath(undefined), null)
  assert.equal(devicePath(null), null)
  assert.equal(devicePath(''), null)
})

test('a cancelled call answers ABORTED, not a broken camera', async () => {
  // A cancelled child answers an AbortError, and the device branch took it: the
  // caller that cancelled on purpose was told "the camera could not be read",
  // which sent it looking for a fault that does not exist.
  const aborted = AbortSignal.abort()
  await assert.rejects(() => capturePhoto({}, process.env, aborted), (error) => error.code === 'ABORTED')
  await assert.rejects(() => recordVideo({}, process.env, aborted), (error) => error.code === 'ABORTED')
  await assert.rejects(() => burstPhotos({}, process.env, aborted), (error) => error.code === 'ABORTED')
  await assert.rejects(() => cameraInfo(0, process.env, { signal: aborted }), (error) => error.code === 'ABORTED')
})

test('a cancelled call keeps the device untouched', () => {
  // The helper is what every catch calls first, so it is checked on its own.
  assert.throws(() => failAborted(AbortSignal.abort(), new Error('x')), (error) => error.code === 'ABORTED')
  assert.throws(() => failAborted(undefined, Object.assign(new Error('x'), { name: 'AbortError' })), (error) => error.code === 'ABORTED')
  // A real device error is not turned into an abort.
  assert.doesNotThrow(() => failAborted(undefined, new Error('Device or resource busy')))
  assert.doesNotThrow(() => failAborted(undefined, undefined))
})
