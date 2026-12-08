/**
 * The image side of the clipboard: the magic-byte sniffer and the guards.
 *
 * The sniffer is what stops `image/png` over JPEG bytes from becoming a file
 * with the wrong extension, so every format it claims to know is checked here
 * with a buffer whose header is real.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { MAX_IMAGE_BYTES, plausibleSize, sniffImage } from '../lib/core/clipboard.js'

/** A PNG header with a size: signature, IHDR, then width and height. */
function pngHeader(width, height) {
  const buffer = Buffer.alloc(33)
  Buffer.from('89504e470d0a1a0a', 'hex').copy(buffer, 0)
  buffer.writeUInt32BE(13, 8)
  Buffer.from('IHDR', 'ascii').copy(buffer, 12)
  buffer.writeUInt32BE(width, 16)
  buffer.writeUInt32BE(height, 20)
  return buffer
}

/** A JPEG with one SOF0 segment carrying the size. */
function jpegHeader(width, height) {
  return Buffer.from([
    0xff, 0xd8,
    0xff, 0xe0, 0x00, 0x04, 0x00, 0x00,
    0xff, 0xc0, 0x00, 0x11, 0x08,
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0x03, 0x00, 0x00, 0x00,
  ])
}

test('a png is identified with its size', () => {
  const found = sniffImage(pngHeader(640, 480))
  assert.equal(found.mime, 'image/png')
  assert.equal(found.width, 640)
  assert.equal(found.height, 480)
})

test('a jpeg is identified by walking to its frame header', () => {
  const found = sniffImage(jpegHeader(1920, 1080))
  assert.equal(found.mime, 'image/jpeg')
  // A JPEG has no fixed header: the size lives in a later segment, and a sniffer
  // that stopped at the first one answered null for every real photo.
  assert.equal(found.width, 1920)
  assert.equal(found.height, 1080)
})

test('a jpeg with no frame header answers null size, not a wrong size', () => {
  const found = sniffImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00]))
  assert.equal(found.mime, 'image/jpeg')
  assert.equal(found.width, null)
  assert.equal(found.height, null)
})

test('a gif and a webp are identified', () => {
  const gif = Buffer.alloc(10)
  Buffer.from('GIF89a', 'ascii').copy(gif, 0)
  gif.writeUInt16LE(320, 6)
  gif.writeUInt16LE(240, 8)
  assert.deepEqual(sniffImage(gif), { mime: 'image/gif', width: 320, height: 240 })

  const webp = Buffer.alloc(16)
  Buffer.from('RIFF', 'ascii').copy(webp, 0)
  Buffer.from('WEBP', 'ascii').copy(webp, 8)
  assert.deepEqual(sniffImage(webp), { mime: 'image/webp', width: null, height: null })
})

test('bytes that are not an image answer null', () => {
  assert.equal(sniffImage(Buffer.from('hello world')), null)
  // An empty clipboard is not an image and not an error.
  assert.equal(sniffImage(Buffer.alloc(0)), null)
  assert.equal(sniffImage(null), null)
  assert.equal(sniffImage(undefined), null)
  // A truncated PNG signature is not a PNG: a client can publish a type over
  // bytes that are not that type.
  assert.equal(sniffImage(Buffer.from('89504e47', 'hex')), null)
})

test('a Uint8Array is read like a Buffer', () => {
  const found = sniffImage(new Uint8Array(pngHeader(10, 20)))
  assert.equal(found.mime, 'image/png')
  assert.equal(found.width, 10)
})

test('the clipboard image limit is a real number', () => {
  assert.equal(MAX_IMAGE_BYTES, 50 * 1024 * 1024)
})

test('an impossible image size is reported as null, not as 4 billion', () => {
  // A PNG header whose width field reads 0xFFFFFFFF reported 4294967295 by
  // 4294967295 pixels: a size no image has and one a caller could allocate for.
  const huge = Buffer.alloc(33)
  Buffer.from('89504e470d0a1a0a', 'hex').copy(huge, 0)
  Buffer.from('IHDR', 'ascii').copy(huge, 12)
  huge.writeUInt32BE(0xffffffff, 16)
  huge.writeUInt32BE(0xffffffff, 20)
  const found = sniffImage(huge)
  assert.equal(found.mime, 'image/png')
  assert.equal(found.width, null)
  assert.equal(found.height, null)
  // A zero width is impossible too, and the MIME is still the answer.
  const zero = pngHeader(0, 480)
  assert.equal(sniffImage(zero).mime, 'image/png')
  assert.equal(sniffImage(zero).width, null)
  assert.deepEqual(plausibleSize(640, 480), { width: 640, height: 480 })
  assert.deepEqual(plausibleSize(0, 480), { width: null, height: null })
})
