import test from "node:test"
import assert from "node:assert/strict"
import { discoverConfigs, listScripts, parseHyprlangBinds } from "../lib/desktop/keys.js"

const CONFIG = [
  "# My Hyprland config",
  "$mainMod = SUPER",
  "$term = kitty",
  "bind = $mainMod, Q, killactive,",
  "bind = $mainMod, Return, exec, $term",
  "bind = $mainMod, 1, workspace, 1",
  "bindm = $mainMod, mouse:272, movewindow",
  "exec-once = waybar &",
].join(String.fromCharCode(10))

test("hyprlang binds become combos with descriptions", () => {
  const rows = parseHyprlangBinds(CONFIG)
  const kill = rows.find((row) => row.combo === "SUPER + Q")
  assert.equal(kill.description, "Close the focused window")
  const exec = rows.find((row) => row.combo === "SUPER + Return")
  assert.equal(exec.description, "Run kitty")
  const workspace = rows.find((row) => row.combo === "SUPER + 1")
  assert.equal(workspace.description, "Switch to workspace 1")
  const mouse = rows.find((row) => row.dispatcher === "movewindow")
  assert.equal(mouse.options, "bindm")
})

test("exec-once lines are reported as startup commands", () => {
  const rows = parseHyprlangBinds(CONFIG)
  const startup = rows.find((row) => row.combo === "exec-once")
  assert.match(startup.description, /waybar/)
})

test("hyprlang variables expand before binding", () => {
  const rows = parseHyprlangBinds("$mod = ALT" + String.fromCharCode(10) + "bind = $mod, F, fullscreen, 1")
  assert.equal(rows[0].combo, "ALT + F")
  assert.equal(rows[0].description, "Maximize the focused window")
})

test("discovery finds the lua config and its scripts", async () => {
  const configs = await discoverConfigs(process.env)
  assert.ok(configs.length >= 1)
  const lua = configs.find((config) => config.kind === "lua")
  assert.ok(lua, "no Lua config discovered")
  assert.equal(lua.readable, true)
  assert.ok(lua.binds > 0)
  const scripts = await listScripts()
  assert.ok(scripts.length >= 1)
  for (const script of scripts) {
    assert.ok(script.path.endsWith(script.name))
    assert.ok(typeof script.description === "string")
  }
})
