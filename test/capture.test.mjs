import test from 'node:test'
import assert from 'node:assert/strict'
import { imageSize } from '../lib/desktop/capture.js'

function png(width, height) {
  const buffer = Buffer.alloc(33)
  buffer.writeUInt32BE(0x89504e47, 0)
  buffer.writeUInt32BE(width, 16)
  buffer.writeUInt32BE(height, 20)
  return buffer
}

test('png dimensions come from IHDR', () => {
  assert.deepEqual(imageSize(png(320, 200), 'png'), { width: 320, height: 200 })
})

test('jpeg dimensions come from the start-of-frame segment', () => {
  const buffer = Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08]),
    Buffer.from([0x01, 0x2c]),
    Buffer.from([0x01, 0xf4]),
    Buffer.from([0, 0, 0, 0, 0, 0, 0, 0, 0]),
  ])
  assert.deepEqual(imageSize(buffer, 'jpeg'), { width: 500, height: 300 })
})

test('an unknown payload is rejected', () => {
  assert.equal(imageSize(Buffer.from('nope'), 'png'), null)
})
