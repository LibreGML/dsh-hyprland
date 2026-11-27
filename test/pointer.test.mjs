import test from "node:test"
import assert from "node:assert/strict"
import { AXIS, AXIS_SOURCE, BUTTONS, NOTCH, resolveAxis, resolveAxisSource, resolveButton } from "../lib/wayland/virtual-pointer.js"

test("every mouse button resolves by name, decimal or hex", () => {
  assert.equal(resolveButton("left"), 0x110)
  assert.equal(resolveButton("right"), 0x111)
  assert.equal(resolveButton("middle"), 0x112)
  assert.equal(resolveButton("side"), 0x113)
  assert.equal(resolveButton("extra"), 0x114)
  assert.equal(resolveButton("forward"), 0x115)
  assert.equal(resolveButton("back"), 0x116)
  assert.equal(resolveButton("task"), 0x117)
  assert.equal(resolveButton(272), 272)
  assert.equal(resolveButton("272"), 272)
  assert.equal(resolveButton("0x110"), 0x110)
  assert.equal(resolveButton("LEFT"), 0x110)
  assert.throws(() => resolveButton("nope"), /Unknown mouse button/)
})

test("axis and source names match the Wayland enums", () => {
  assert.equal(AXIS.vertical, 0)
  assert.equal(AXIS.horizontal, 1)
  assert.equal(resolveAxis("vertical"), 0)
  assert.equal(resolveAxis("horizontal"), 1)
  assert.equal(AXIS_SOURCE.wheel, 0)
  assert.equal(AXIS_SOURCE.finger, 1)
  assert.equal(AXIS_SOURCE.continuous, 2)
  assert.equal(AXIS_SOURCE.wheel_tilt, 3)
  assert.equal(resolveAxisSource("wheel"), 0)
  assert.equal(resolveAxisSource("finger"), 1)
  assert.equal(resolveAxisSource("continuous"), 2)
  assert.equal(resolveAxisSource("wheel_tilt"), 3)
  assert.throws(() => resolveAxisSource("touchscreen"), /Unknown axis source/)
})

test("a wheel notch is the 120 unit discrete step", () => {
  assert.equal(NOTCH, 15)
  assert.equal(NOTCH * 120, 1800)
  assert.deepEqual(Object.keys(BUTTONS).sort(), ["back", "extra", "forward", "left", "left2", "middle", "right", "side", "task"])
})
