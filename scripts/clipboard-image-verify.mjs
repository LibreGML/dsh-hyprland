#!/usr/bin/env node
/**
 * Images on the clipboard, end to end.
 *
 * The round trip is byte-exact on purpose: a decode through UTF-8 turned an image
 * into U+FFFD and wrote a file no viewer opens, so the bytes of what comes back
 * are compared with the bytes of what went in.
 *
 * Usage: node scripts/clipboard-image-verify.mjs
 */
import { readFileSync, statSync } from 'node:fs'
import { hasProgram } from '../lib/core/dependency.js'
import { clipboardHasImage, MAX_IMAGE_BYTES, readClipboardImage, writeClipboardImage } from '../lib/core/clipboard.js'
import { capturePhoto } from '../lib/media/camera.js'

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

async function main() {
  for (const program of ['wl-copy', 'wl-paste']) {
    if (!(await hasProgram(program))) {
      console.log('skip: ' + program + ' is not installed')
      process.exit(0)
    }
  }
  if (!(await hasProgram('ffmpeg'))) {
    console.log('skip: ffmpeg is not installed (a source image is needed)')
    process.exit(0)
  }

  // A text clipboard is not an image clipboard, and reading one must refuse
  // rather than write an empty file.
  await writeClipboardText('dsh clipboard image probe')
  const textOnly = await clipboardHasImage()
  if (textOnly.hasImage === false) {
    check('a text clipboard reports no image', textOnly.mime === null, String(textOnly.mime))
    await refuses('an image read on a text clipboard refuses', () => readClipboardImage(), 'NOT_SUPPORTED')
  } else {
    check('the clipboard already holds an image', true, 'mime=' + textOnly.mime)
  }

  let source
  try {
    source = await capturePhoto({ format: 'png' })
  } catch (error) {
    console.log('skip: no camera to make a source image (' + String(error?.code ?? error) + ')')
    process.exit(0)
  }
  check('a source image exists', source.bytes > 5000, 'bytes=' + source.bytes)

  const written = await writeClipboardImage(source.path)
  check('the image is put on the clipboard', written.written === true, JSON.stringify(written.mime))
  check('the mime is png', written.mime === 'image/png', written.mime)

  const offered = await clipboardHasImage()
  check('the clipboard now offers an image', offered.hasImage === true, String(offered.mime))
  check('the offered mime is png', offered.mime === 'image/png', String(offered.mime))

  const back = await readClipboardImage()
  check('the image is read back', back.bytes > 5000, 'bytes=' + back.bytes)
  check('the read size matches', back.width === source.width && back.height === source.height, back.width + 'x' + back.height)
  // The byte-exact check: the same file that went in must come back.
  const original = readFileSync(source.path)
  const returned = readFileSync(back.path)
  check('the round trip is byte exact', original.equals(returned), original.length + ' vs ' + returned.length)
  check('the returned file is the same size', statSync(back.path).size === statSync(source.path).size, String(statSync(back.path).size))

  await refuses('an image over the limit refuses', () => writeClipboardImage(source.path, process.env, { maxBytes: 10 }), 'CAPTURE_TOO_LARGE')
  await refuses('a file that does not exist refuses', () => writeClipboardImage('/tmp/dsh-no-such-image.png'), 'INVALID_ARGUMENT')
  await refuses('a file that is not an image refuses', () => writeClipboardImage(source.path.replace('.png', '.txt')), 'INVALID_ARGUMENT')
  check('the limit is 50 MiB', MAX_IMAGE_BYTES === 50 * 1024 * 1024, String(MAX_IMAGE_BYTES))

  const failed = results.filter((entry) => entry.ok !== true)
  console.log('')
  console.log(results.length + ' checks, ' + (results.length - failed.length) + ' passed, ' + failed.length + ' failed')
  if (failed.length > 0) for (const entry of failed) console.log('  failed: ' + entry.name + '  ' + entry.detail)
  process.exit(failed.length === 0 ? 0 : 1)
}

/** Put plain text on the clipboard, to start from a known state. */
async function writeClipboardText(text) {
  const { spawn } = await import('node:child_process')
  await new Promise((resolve) => {
    const child = spawn('wl-copy', [], { stdio: ['pipe', 'ignore', 'ignore'] })
    child.on('close', () => resolve())
    child.on('error', () => resolve())
    child.stdin.end(text)
  })
  await new Promise((resolve) => setTimeout(resolve, 150))
}

await main()
