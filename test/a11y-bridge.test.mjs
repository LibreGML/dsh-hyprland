import test from "node:test"
import assert from "node:assert/strict"
import { choose } from "../lib/a11y/actions.js"
import { needsFor, toolkitKey, TOOLKIT_ENV } from "../lib/a11y/session.js"

const BUTTON = { role: "push button", name: "Save", rect: { x: 0, y: 0, w: 40, h: 20 }, actions: [{ name: "click" }], state: {} }
const LABEL = { role: "label", name: "Save", rect: { x: 0, y: 0, w: 80, h: 20 }, actions: [], state: {} }
const OTHER = { role: "push button", name: "Save as", rect: { x: 0, y: 0, w: 200, h: 20 }, actions: [{ name: "click" }], state: {} }

test("choose prefers the exact interactive match", () => {
  assert.equal(choose([LABEL, OTHER, BUTTON], "save").name, "Save")
  assert.equal(choose([OTHER, BUTTON], "save").role, "push button")
  assert.equal(choose([LABEL], "save").role, "label")
  assert.equal(choose([BUTTON, OTHER], "save as").name, "Save as")
  assert.equal(choose([], "save"), null)
  assert.equal(choose([OTHER], "nothing"), null)
})

test("choose without a query prefers a non-passive node", () => {
  assert.equal(choose([LABEL, BUTTON], "").role, "push button")
  assert.equal(choose([LABEL], "").role, "label")
})

test("every toolkit maps onto its environment", () => {
  assert.equal(toolkitKey("gtk", "waybar", "3.24.52"), "gtk3")
  assert.equal(toolkitKey("GTK", "swaync", "4.24.1"), "gtk4")
  assert.equal(toolkitKey("Qt", "qt6ct", "6.9.1"), "qt6")
  assert.equal(toolkitKey("qt5", "qt5ct", "5.15.17"), "qt5")
  assert.equal(toolkitKey("Gecko", "Firefox"), "gecko")
  assert.equal(toolkitKey("webkitgtk"), "webkitgtk")
  assert.equal(toolkitKey("unknown"), null)
})

test("needsFor returns the exact environment and a reason", () => {
  const firefox = needsFor("gecko")
  assert.equal(firefox.env.GNOME_ACCESSIBILITY, "1")
  assert.match(firefox.reason, /GNOME_ACCESSIBILITY/)
  const gtk = needsFor("gtk3")
  assert.match(gtk.env.GTK_MODULES, /atk-bridge/)
  const qt = needsFor("qt6")
  assert.equal(qt.env.QT_LINUX_ACCESSIBILITY_ALWAYS_ON, "1")
  assert.equal(needsFor("nope"), null)
  assert.ok(TOOLKIT_ENV.firefox.reason.includes("relaunch"))
})
