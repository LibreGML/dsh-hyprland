import test from "node:test"
import assert from "node:assert/strict"
import { gridLabels, gridSpacingFor, mapPoint, tileFrames } from "../lib/desktop/look.js"

const FRAME = { x: 100, y: 50, w: 640, h: 480 }

test("mapPoint scales a logical point into image pixels", () => {
  assert.deepEqual(mapPoint(FRAME, 1, { x: 100, y: 50 }), { x: 0, y: 0 })
  assert.deepEqual(mapPoint(FRAME, 2, { x: 356, y: 290 }), { x: 512, y: 480 })
  assert.deepEqual(mapPoint(FRAME, 1.25, { x: 420, y: 290 }), { x: 400, y: 300 })
  assert.deepEqual(mapPoint(FRAME, 3.6, { x: 100, y: 50 }), { x: 0, y: 0 })
})

test("the mapping is the inverse of the pixel position", () => {
  const scale = 2.5
  const point = { x: 380, y: 260 }
  const pixel = mapPoint(FRAME, scale, point)
  const back = { x: FRAME.x + pixel.x / scale, y: FRAME.y + pixel.y / scale }
  assert.ok(Math.abs(back.x - point.x) <= 0.4)
  assert.ok(Math.abs(back.y - point.y) <= 0.4)
})

test("grid spacing follows the region with a sensible default", () => {
  assert.equal(gridSpacingFor(false, FRAME), 0)
  assert.equal(gridSpacingFor(25, FRAME), 25)
  assert.equal(gridSpacingFor(2, FRAME), 10)
  assert.equal(gridSpacingFor(9999, FRAME), 400)
  assert.equal(gridSpacingFor(true, { x: 0, y: 0, w: 1536, h: 864 }), 200)
})

test("ruler labels use absolute logical coordinates at the applied scale", () => {
  const labels = gridLabels(FRAME, 160, 2)
  assert.ok(labels.length > 0)
  assert.ok(labels.some((label) => label.includes("260")))
  assert.ok(labels.some((label) => label.startsWith("text 323,")))
  assert.deepEqual(gridLabels(FRAME, 0, 2), [])
})

test("tiles cover the frame exactly once", () => {
  const tiles = tileFrames(FRAME, 2, 2)
  assert.equal(tiles.length, 4)
  for (const tile of tiles) {
    assert.ok(tile.x >= FRAME.x && tile.y >= FRAME.y)
    assert.ok(tile.x + tile.w <= FRAME.x + FRAME.w)
    assert.ok(tile.y + tile.h <= FRAME.y + FRAME.h)
  }
  assert.deepEqual(tileFrames(FRAME, 1, 1), [FRAME])
})
