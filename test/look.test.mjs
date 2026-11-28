import test from 'node:test'
import assert from 'node:assert/strict'
import { gridLabels, gridSpacingFor, tileFrames } from '../lib/desktop/look.js'
import { absolutize, matchWindow } from '../lib/a11y.js'

test('grid spacing follows the region size', () => {
  assert.equal(gridSpacingFor(false, { x: 0, y: 0, w: 100, h: 100 }), 0)
  assert.equal(gridSpacingFor(50, { x: 0, y: 0, w: 100, h: 100 }), 50)
  assert.equal(gridSpacingFor(5, { x: 0, y: 0, w: 100, h: 100 }), 10)
  assert.equal(gridSpacingFor(true, { x: 0, y: 0, w: 1536, h: 864 }), 200)
  assert.equal(gridSpacingFor(true, { x: 0, y: 0, w: 400, h: 300 }), 50)
})

test('tiles cover the frame exactly once', () => {
  const frame = { x: 100, y: 50, w: 1001, h: 601 }
  const tiles = tileFrames(frame, 2, 2)
  assert.equal(tiles.length, 4)
  const area = tiles.reduce((sum, tile) => sum + tile.w * tile.h, 0)
  assert.ok(area >= frame.w * frame.h)
  for (const tile of tiles) {
    assert.ok(tile.x >= frame.x && tile.y >= frame.y)
    assert.ok(tile.x + tile.w <= frame.x + frame.w)
    assert.ok(tile.y + tile.h <= frame.y + frame.h)
  }
  assert.deepEqual(tileFrames(frame, 1, 1), [frame])
})

test('grid labels use absolute logical coordinates', () => {
  const labels = gridLabels({ x: 300, y: 200, w: 400, h: 200 }, 100, 2)
  assert.ok(labels.length >= 4)
  assert.ok(labels.some((label) => label.includes("'300'")))
  assert.ok(labels.some((label) => label.includes("'700'")))
  assert.ok(labels.some((label) => label.includes("'300'") && label.startsWith('text 3,')))
  assert.deepEqual(gridLabels({ x: 0, y: 0, w: 100, h: 100 }, 0, 1), [])
})

test('a11y joins window-relative rects with the window origin', () => {
  const windows = [
    { address: '0x1', class: 'yad', initialClass: 'yad', title: 'dialog', pid: 42, at: { x: 852, y: 43 }, size: { w: 668, h: 811 } },
    { address: '0x2', class: 'kitty', initialClass: 'kitty', title: 'term', pid: 7, at: { x: 0, y: 0 }, size: { w: 100, h: 100 } },
  ]
  assert.equal(matchWindow({ name: 'yad', pid: 42 }, windows).address, '0x1')
  assert.equal(matchWindow({ name: 'YAD' }, windows).address, '0x1')
  assert.equal(matchWindow({ name: 'kitty' }, windows).address, '0x2')
  assert.equal(matchWindow({ name: 'missing' }, windows), null)

  const frame = { title: 'dialog', rect: { x: 0, y: 0, w: 668, h: 811 }, elements: [{ role: 'button', name: 'OK', rect: { x: 576, y: 774, w: 85, h: 30 } }] }
  const joined = absolutize({ name: 'yad', pid: 42 }, frame, windows[0])
  assert.deepEqual(joined.logicalOrigin, { x: 852, y: 43 })
  assert.deepEqual(joined.elements[0].logical, { x: 1428, y: 817, w: 85, h: 30 })
  assert.deepEqual(joined.elements[0].center, { x: 1471, y: 832 })
})
