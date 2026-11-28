import test from "node:test"
import assert from "node:assert/strict"
import { clampPercent, parseAwww, parseBrightness, parsePamixer, parseRfkill, parseWpctlVolume } from "../lib/desktop/act.js"

test("wpctl volume text becomes percent and mute", () => {
  assert.deepEqual(parseWpctlVolume("Volume: 0.53"), { percent: 53, muted: false })
  assert.deepEqual(parseWpctlVolume("Volume: 0.00 [MUTED]"), { percent: 0, muted: true })
  assert.deepEqual(parseWpctlVolume("Volume: 1.00 [MUTED]"), { percent: 100, muted: true })
  assert.equal(parseWpctlVolume("garbage").percent, null)
})

test("pamixer output becomes percent and mute", () => {
  assert.deepEqual(parsePamixer("42", "false"), { percent: 42, muted: false })
  assert.deepEqual(parsePamixer("0", "true"), { percent: 0, muted: true })
  assert.equal(parsePamixer("", "false").percent, null)
})

test("brightnessctl -m line becomes a percent", () => {
  assert.deepEqual(parseBrightness("intel_backlight,backlight,960,100%,960"), { device: "intel_backlight", percent: 100, current: 960, max: 960 })
  assert.equal(parseBrightness("asus::kbd_backlight,leds,1,33%,3").percent, 33)
  assert.equal(parseBrightness("nonsense"), null)
})

test("rfkill list becomes radios with blocked flags", () => {
  const radios = parseRfkill(["0: ideapad_wlan: Wireless LAN", "	Soft blocked: yes", "	Hard blocked: no", "1: hci0: Bluetooth", "	Soft blocked: no"].join(String.fromCharCode(10)))
  assert.equal(radios.length, 2)
  assert.equal(radios[0].name, "ideapad_wlan")
  assert.equal(radios[0].soft, true)
  assert.equal(radios[0].hard, false)
  assert.equal(radios[1].soft, false)
})

test("awww query becomes monitor and path", () => {
  const text = ": eDP-1: 1536x864, scale: 1.25, currently displaying: image: /home/x/wall.png"
  const entries = parseAwww(text)
  assert.deepEqual(entries, [{ monitor: "eDP-1", path: "/home/x/wall.png" }])
})

test("percentages clamp into 0..100", () => {
  assert.equal(clampPercent(55), 55)
  assert.equal(clampPercent("72.4"), 72)
  assert.equal(clampPercent(-10), 0)
  assert.equal(clampPercent(500), 100)
  assert.equal(clampPercent("abc"), null)
})
