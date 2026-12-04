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


test('two captures in the same millisecond never share a path', async () => {
  // Measured: ten concurrent captures returned six distinct paths, so four of
  // them wrote over an earlier file. The name carries milliseconds and the
  // file is created exclusively, so a collision takes the next suffix.
  const { saveCapture } = await import('../lib/desktop/capture.js')
  const { mkdtempSync, rmSync, readdirSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = mkdtempSync(join(tmpdir(), 'dsh-cap-'))
  try {
    const result = { data: Buffer.from([0xff, 0xd8, 0xff]), format: 'jpeg' }
    // 50 calls, not 10: the point is that a collision IS handled, so enough
    // calls are made for several to land in the same millisecond. Before the
    // fix ten concurrent calls produced four overwritten files.
    const paths = await Promise.all(Array.from({ length: 50 }, () => saveCapture(dir, result)))
    assert.equal(new Set(paths).size, 50)
    assert.equal(readdirSync(dir).length, 50)
    // A numbered retry must actually appear, or the test never exercised the
    // branch it claims to cover.
    assert.ok(paths.some((path) => /-\d+\.jpg$/.test(path)), 'no retry suffix appeared, so no collision happened')
    // Every name is either plain or a numbered retry of the same millisecond:
    // ten concurrent calls do not land in one millisecond, so the test says the
    // shape is right rather than which call collided.
    for (const path of paths) assert.match(path, /hypr-\d{4}-\d{2}-\d{2}T[\d-]+Z(-\d+)?\.jpg$/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
