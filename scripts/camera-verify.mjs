#!/usr/bin/env node
/**
 * The camera against the real device.
 *
 * Every check names what it expects, and a check whose outcome was not the
 * expected one FAILS: an empty file, a clamped quality that should have been
 * refused, or a control list that lost a setting are all failures here.
 *
 * The script probes the machine first and SKIPS (not fails) when there is no
 * camera or no ffmpeg, so it can run on a machine that has neither.
 *
 * Usage: node scripts/camera-verify.mjs
 */
import { statSync } from 'node:fs'
import { capturePhoto, burstPhotos, cameraInfo, listCameras, MAX_DURATION_MS, MAX_FRAMES, recordVideo } from '../lib/media/camera.js'
import { hasProgram } from '../lib/core/dependency.js'

const results = []
const check = (name, ok, detail) => {
  results.push({ name, ok: ok === true, detail: String(detail ?? '').slice(0, 200) })
  console.log((ok === true ? 'ok   ' : 'FAIL ') + name + (detail === undefined ? '' : '  ' + String(detail).slice(0, 180)))
}

/** Assert that a call refuses with the code it should. */
async function refuses(name, body, wanted) {
  try {
    const value = await body()
    check(name, false, 'did not refuse: ' + JSON.stringify(value).slice(0, 120))
  } catch (error) {
    check(name, String(error?.code ?? error?.message ?? '').includes(wanted), String(error?.code ?? error?.message ?? ''))
  }
}

async function main() {
  if (!(await hasProgram('ffmpeg'))) {
    console.log('skip: ffmpeg is not installed')
    process.exit(0)
  }
  const found = await listCameras()
  if (found.count === 0) {
    console.log('skip: this machine reports no camera')
    process.exit(0)
  }
  check('a camera is listed', found.count >= 1 && found.cameras.some((camera) => camera.readable === true), 'count=' + found.count)
  check('the camera carries its sysfs name', String(found.cameras[0].name ?? '').length > 0, found.cameras[0].name)

  const info = await cameraInfo(0)
  check('the formats are read', info.formats.length >= 1, 'formats=' + info.formats.length)
  check('a 640x480 size is supported', info.sizes.some((size) => size.width === 640 && size.height === 480), info.sizes.map((s) => s.width + 'x' + s.height).join(','))
  check('the controls are read', info.controls.length >= 8, 'controls=' + info.controls.length)
  check('brightness is one of them', info.controls.some((control) => control.name === 'brightness'), info.controls.map((c) => c.name).slice(0, 5).join(','))

  const shot = await capturePhoto({ width: 640, height: 480 })
  check('a photo is written', shot.bytes > 5000, 'bytes=' + shot.bytes)
  check('the photo is 640x480', shot.width === 640 && shot.height === 480, shot.width + 'x' + shot.height)
  check('the photo is a jpeg', shot.mime === 'image/jpeg', shot.mime)
  // A JPEG starts with FFD8FF, which is the only way to know the bytes are an
  // image and not the tail of an error message.
  const head = await readHead(shot.path, 3)
  check('the file really starts with a JPEG header', head.toString('hex') === 'ffd8ff', head.toString('hex'))

  const mirrored = await capturePhoto({ mirror: true })
  check('a mirrored photo is written', mirrored.bytes > 5000, 'bytes=' + mirrored.bytes)
  check('mirroring keeps the size', mirrored.width === shot.width && mirrored.height === shot.height, mirrored.width + 'x' + mirrored.height)

  const controlled = await capturePhoto({ controls: { brightness: 30 } })
  check('a control override is applied', Array.isArray(controlled.controls.applied) && controlled.controls.applied.includes('brightness'), JSON.stringify(controlled.controls.applied))

  const png = await capturePhoto({ format: 'png' })
  const pngHead = await readHead(png.path, 4)
  check('a png starts with the png magic', pngHead.toString('hex') === '89504e47', pngHead.toString('hex'))

  const clipped = await recordVideo({ durationMs: 1500 })
  check('a video is written', clipped.bytes > 20000, 'bytes=' + clipped.bytes)
  check('the video is an mp4', clipped.mime === 'video/mp4', clipped.mime)

  const burst = await burstPhotos({ frames: 3, intervalMs: 400 })
  check('a burst writes one file per frame', burst.count === 3, 'count=' + burst.count)

  const aligned = await capturePhoto({ width: 1280, height: 720 })
  check('an unsupported size is aligned', aligned.aligned === true && aligned.width === 640, aligned.width + 'x' + aligned.height + ' aligned=' + aligned.aligned)
  check('the aligned answer names the request', aligned.requested !== null && aligned.requested.width === 1280, JSON.stringify(aligned.requested))

  await refuses('quality 200 refuses', () => capturePhoto({ quality: 200 }), 'INVALID_ARGUMENT')
  await refuses('quality 0 refuses', () => capturePhoto({ quality: 0 }), 'INVALID_ARGUMENT')
  await refuses('a control the device lacks refuses', () => capturePhoto({ controls: { nope: 1 } }), 'INVALID_ARGUMENT')
  await refuses('a control outside its range refuses', () => capturePhoto({ controls: { brightness: 999 } }), 'INVALID_ARGUMENT')
  await refuses('a burst over the ceiling refuses', () => burstPhotos({ frames: MAX_FRAMES + 1 }), 'INVALID_ARGUMENT')
  await refuses('an interval below the floor refuses', () => burstPhotos({ intervalMs: 10 }), 'INVALID_ARGUMENT')
  await refuses('a recording over the ceiling refuses', () => recordVideo({ durationMs: MAX_DURATION_MS + 1 }), 'INVALID_ARGUMENT')
  await refuses('a device node that does not exist refuses', () => capturePhoto({ device: '/dev/video99' }), 'CAMERA')

  const failed = results.filter((entry) => entry.ok !== true)
  console.log('')
  console.log(results.length + ' checks, ' + (results.length - failed.length) + ' passed, ' + failed.length + ' failed')
  if (failed.length > 0) for (const entry of failed) console.log('  failed: ' + entry.name + '  ' + entry.detail)
  process.exit(failed.length === 0 ? 0 : 1)
}

/** The first bytes of a file, which is what identifies an image format. */
async function readHead(path, count) {
  const { open } = await import('node:fs/promises')
  const handle = await open(path, 'r')
  try {
    const buffer = Buffer.alloc(count)
    await handle.read(buffer, 0, count, 0)
    return buffer
  } finally {
    await handle.close()
  }
}

void statSync
await main()
