import test from "node:test"
import assert from "node:assert/strict"
import { encodeText } from "../lib/hypr/text.js"

// Hyprland send_shortcut() resolves a *key* name from the keymap, not a keysym:
// a shifted character is its physical key plus SHIFT. Sending the keysym name of
// a level-two character stopped typing at the first ":" of a URL with
// "send_shortcut: key not found", so those names must never be used.
const LEVEL_TWO_NAMES = [
  "exclam", "quotedbl", "numbersign", "dollar", "percent", "ampersand",
  "parenleft", "parenright", "asterisk", "plus", "colon", "less", "greater",
  "question", "at", "asciicircum", "underscore", "braceleft", "bar",
  "braceright", "asciitilde",
]

const PRINTABLE = Array.from({ length: 95 }, (_, index) => String.fromCharCode(32 + index))

test("every printable character encodes to exactly one payload", () => {
  for (const character of PRINTABLE) {
    const payloads = encodeText(character)
    assert.equal(payloads?.length, 1, "encodeText(" + JSON.stringify(character) + ")")
    assert.equal(typeof payloads[0].key, "string")
  }
})

test("no payload names a level-two keysym", () => {
  for (const character of PRINTABLE) {
    const [payload] = encodeText(character)
    assert.ok(!LEVEL_TWO_NAMES.includes(payload.key), JSON.stringify(character) + " uses " + payload.key)
  }
})

test("shifted characters are a physical key plus SHIFT", () => {
  const expected = {
    ":": ["semicolon", "SHIFT"],
    "<": ["comma", "SHIFT"],
    ">": ["period", "SHIFT"],
    "?": ["slash", "SHIFT"],
    "!": ["1", "SHIFT"],
    "@": ["2", "SHIFT"],
    "{": ["bracketleft", "SHIFT"],
    "}": ["bracketright", "SHIFT"],
    "|": ["backslash", "SHIFT"],
    "~": ["grave", "SHIFT"],
    "+": ["equal", "SHIFT"],
    "_": ["minus", "SHIFT"],
  }
  for (const [character, [key, mods]] of Object.entries(expected)) {
    const [payload] = encodeText(character)
    assert.equal(payload.key, key, JSON.stringify(character))
    assert.equal(payload.mods, mods, JSON.stringify(character))
  }
})

test("unshifted punctuation uses its own key", () => {
  assert.deepEqual(encodeText(";")[0], { mods: "", key: "semicolon" })
  assert.deepEqual(encodeText("/")[0], { mods: "", key: "slash" })
  assert.deepEqual(encodeText(",")[0], { mods: "", key: "comma" })
  assert.deepEqual(encodeText(" ")[0], { mods: "", key: "space" })
})

test("a URL is typed without a failure", () => {
  const url = "data:text/html,<title>DSHControlled</title><h1>Firefox under plugin control</h1><a href=about:blank>OpenBlank</a>"
  assert.equal(encodeText(url).length, url.length)
  assert.equal(encodeText("http://127.0.0.1:3080").length, 21)
})
