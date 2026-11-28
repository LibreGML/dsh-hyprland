import test from "node:test"
import assert from "node:assert/strict"
import { describe, expandExpression, parseBinds, resolveValue, splitArguments } from "../lib/desktop/keys.js"

const CONFIG = [
  "local home = os.getenv(\"HOME\")",
  "local scriptsDir = home .. \"/.config/hypr/scripts\"",
  "local term = \"kitty\"",
  "",
  "hl.bind(\"SUPER + C\", hl.dsp.window.close())",
  "hl.bind(\"SUPER + T\", hl.dsp.exec_cmd(term))",
  "hl.bind(\"SUPER + S\", hl.dsp.exec_cmd(scriptsDir .. \"/Shot.sh\"), { repeating = true })",
  "for i = 1, 3 do",
  "    local code = 9 + i",
  "    hl.bind(\"SUPER + code:\" .. code, hl.dsp.focus({ workspace = tostring(i) }))",
  "end",
].join(String.fromCharCode(10))

test("splitArguments respects nested calls and strings", () => {
  const parts = splitArguments("\"SUPER + C\", hl.dsp.window.move({ workspace = \"1\", follow = false }), { repeating = true }")
  assert.equal(parts.length, 3)
  assert.equal(parts[1], "hl.dsp.window.move({ workspace = \"1\", follow = false })")
})

test("resolveValue follows concatenation and locals", () => {
  const scope = { home: "/home/x", scriptsDir: "/home/x/.config/hypr/scripts", i: 2 }
  assert.equal(resolveValue("scriptsDir .. \"/Shot.sh\"", scope), "/home/x/.config/hypr/scripts/Shot.sh")
  assert.equal(resolveValue("tostring(i)", scope), "2")
  assert.equal(resolveValue("9 + i", scope), "11")
  assert.equal(resolveValue("\"plain\"", scope), "plain")
  assert.equal(resolveValue("unknownThing", scope), null)
})

test("describe names the action, not the code", () => {
  assert.equal(describe("hl.dsp.window.close()"), "Close the focused window")
  assert.equal(describe("hl.dsp.exec_cmd(\"kitty\")"), "Run kitty")
  assert.equal(describe("hl.dsp.focus({ workspace = \"3\" })"), "Switch to workspace 3")
  assert.equal(describe("hl.dsp.layout(\"move +col\")"), "Scroll the tape forward")
  assert.equal(describe("hl.dsp.workspace.toggle_special(\"magic\")"), "Toggle the special workspace magic")
})

test("parseBinds expands loops and keeps the source line", () => {
  const parsed = parseBinds(CONFIG)
  assert.ok(parsed.variables.scriptsDir.endsWith("/.config/hypr/scripts"))
  const combos = parsed.binds.map((row) => row.combo)
  assert.ok(combos.includes("SUPER + C"))
  assert.ok(combos.includes("SUPER + T"))
  assert.ok(combos.includes("SUPER + code:10"))
  assert.ok(combos.includes("SUPER + code:12"))
  const workspace = parsed.binds.find((row) => row.combo === "SUPER + code:11")
  assert.equal(workspace.expression, "hl.dsp.focus({ workspace = \"2\" })")
  assert.equal(workspace.description, "Switch to workspace 2")
  assert.equal(workspace.line, 10)
  const repeating = parsed.binds.find((row) => row.combo === "SUPER + S")
  assert.equal(repeating.expression, "hl.dsp.exec_cmd(scriptsDir .. \"/Shot.sh\")")
  assert.equal(repeating.options, "{ repeating = true }")
})

test("expandExpression rewrites loop locals into literals", () => {
  assert.equal(expandExpression("hl.dsp.focus({ workspace = tostring(i) })", { i: 4 }), "hl.dsp.focus({ workspace = \"4\" })")
})
