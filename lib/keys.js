/**
 * The user own keybinds, read from the Hyprland Lua config.
 *
 * hyprctl only exports bound keys, and a Lua dispatcher keeps its arguments in
 * closure upvalues, so the config file is the only place that knows what a bind
 * does. This parses hl.bind() calls (including simple for loops and the locals
 * they use), describes them, and replays the exact expression a key press would
 * execute.
 * @module dsh-hyprland/keys
 */
import { readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { Code, fail } from "./errors.js"
import { luaQuote } from "./hypr/lua.js"

const CLOSE = {
  "hl.dsp.window.close()": "Close the focused window",
  "hl.dsp.window.drag()": "Drag a window with the mouse",
  "hl.dsp.window.resize()": "Resize a window with the mouse",
  "hl.dsp.window.center()": "Center the focused window",
  "hl.dsp.window.pseudo()": "Toggle pseudo-tiling",
  "hl.dsp.window.pin()": "Pin or unpin the window",
  "hl.dsp.window.float()": "Toggle floating",
  "hl.dsp.group.toggle()": "Toggle a window group",
  "hl.dsp.exit()": "Quit Hyprland",
  "hl.dsp.reload_config()": "Reload the configuration",
}

const PATTERNS = [
  [/^hl\.dsp\.exec_cmd\((.+)\)$/, "Run $1"],
  [/^hl\.dsp\.exec_raw\((.+)\)$/, "Run $1"],
  [/^hl\.dsp\.window\.fullscreen\(\{ [^}]*mode = "maximized"/, "Toggle maximized"],
  [/^hl\.dsp\.window\.fullscreen\(/, "Toggle fullscreen"],
  [/^hl\.dsp\.focus\(\{ direction = "([a-z]+)"/, "Focus the $1 window"],
  [/^hl\.dsp\.focus\(\{ workspace = "e([+-])1"/, "Focus the next workspace"],
  [/^hl\.dsp\.focus\(\{ workspace = "([^"]+)/, "Switch to workspace $1"],
  [/^hl\.dsp\.window\.move\(\{ direction = "([a-z]+)"/, "Move the window $1"],
  [/^hl\.dsp\.window\.move\(\{ workspace = "special"/, "Move the window to a special workspace"],
  [/^hl\.dsp\.window\.move\(\{ [^}]*follow = false/, "Send the window to a workspace without following"],
  [/^hl\.dsp\.window\.move\(\{ workspace = "([^"]+)/, "Move the window to workspace $1"],
  [/^hl\.dsp\.window\.resize\(\{ x = ([0-9-]+)/, "Resize the window horizontally"],
  [/^hl\.dsp\.window\.resize\(\{ y = ([0-9-]+)/, "Resize the window vertically"],
  [/^hl\.dsp\.layout\("colresize \+/, "Widen the focused column"],
  [/^hl\.dsp\.layout\("colresize -/, "Narrow the focused column"],
  [/^hl\.dsp\.layout\("move \+col"\)/, "Scroll the tape forward"],
  [/^hl\.dsp\.layout\("move -col"\)/, "Scroll the tape back"],
  [/^hl\.dsp\.workspace\.toggle_special\("([^"]*)"/, "Toggle the special workspace $1"],
  [/^hl\.dsp\.window\.move\(\{ workspace = "([^"]+)/, "Move the window to workspace $1"],
]

/** Split a Lua argument list at top-level commas. */
export function splitArguments(text) {
  const parts = []
  let depth = 0
  let quote = null
  let current = ""
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (quote) {
      current += char
      if (char === quote) quote = null
      continue
    }
    if (char === String.fromCharCode(34) || char === String.fromCharCode(39)) {
      quote = char
      current += char
      continue
    }
    if (char === "(" || char === "{" || char === "[") depth += 1
    if (char === ")" || char === "}" || char === "]") depth -= 1
    if (char === "," && depth === 0) {
      parts.push(current.trim())
      current = ""
      continue
    }
    current += char
  }
  if (current.trim() !== "") parts.push(current.trim())
  return parts
}

function unquote(text) {
  const match = String(text).trim().match(/^"([\s\S]*)"$/) || String(text).trim().match(/^'([\s\S]*)'$/)
  return match ? match[1] : null
}

/** Resolve one Lua expression that only concatenates strings, numbers and locals. */
export function resolveValue(text, scope) {
  const literal = unquote(text)
  if (literal !== null) return literal
  const trimmed = String(text).trim()
  const parts = splitConcat(trimmed)
  if (parts.length > 1) {
    let value = ""
    for (const part of parts) {
      const piece = resolveValue(part, scope)
      if (piece === null) return null
      value += piece
    }
    return value
  }
  if (/^[0-9]+$/.test(trimmed)) return trimmed
  if (scope[trimmed] !== undefined) return String(scope[trimmed])
  const tostring = trimmed.match(/^tostring\((.+)\)$/)
  if (tostring) return resolveValue(tostring[1], scope)
  const sum = trimmed.match(/^([0-9]+) \+ ([0-9]+)$/)
  if (sum) return String(Number(sum[1]) + Number(sum[2]))
  const mixed = trimmed.match(/^([0-9]+) \+ ([A-Za-z_][A-Za-z0-9_]*)$/)
  if (mixed && scope[mixed[2]] !== undefined) return String(Number(mixed[1]) + Number(scope[mixed[2]]))
  const envHome = trimmed.match(/^os\.getenv\("HOME"\)$/)
  if (envHome) return homedir()
  return null
}

function splitConcat(text) {
  const parts = []
  let depth = 0
  let quote = null
  let current = ""
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    const next = text[index + 1]
    if (quote) {
      current += char
      if (char === quote) quote = null
      continue
    }
    if (char === String.fromCharCode(34) || char === String.fromCharCode(39)) {
      quote = char
      current += char
      continue
    }
    if (char === "(" || char === "{" || char === "[") depth += 1
    if (char === ")" || char === "}" || char === "]") depth -= 1
    if (char === "." && next === "." && depth === 0) {
      parts.push(current.trim())
      current = ""
      index += 1
      continue
    }
    current += char
  }
  parts.push(current.trim())
  return parts
}

/** Replace loop locals inside an expression so it becomes concrete. */
export function expandExpression(expression, scope) {
  let out = String(expression)
  for (const [name, value] of Object.entries(scope)) {
    out = out.split("tostring(" + name + ")").join(JSON.stringify(String(value)))
  }
  return out
}

/** Turn a resolved expression into a human description. */
export function describe(expression, scope = {}) {
  let compact = String(expression).replace(/\s+/g, " ").trim()
  const command = compact.match(/^hl\.dsp\.exec_(?:cmd|raw)\(([\s\S]+)\)$/)
  if (command) {
    const resolved = resolveValue(command[1], scope)
    if (resolved !== null) return "Run " + resolved
  }
  const exact = CLOSE[compact]
  if (exact) return exact
  for (const [pattern, template] of PATTERNS) {
    const match = compact.match(pattern)
    if (!match) continue
    return template.replace("$1", match[1])
  }
  if (compact.startsWith("function")) return "Custom Lua action"
  return compact.slice(0, 100)
}

/** Collect local <name> = <expr> assignments visible to a line range. */
function collectLocals(lines, scope) {
  const next = { ...scope }
  for (const raw of lines) {
    const line = raw.trim()
    const match = line.match(/^local\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+)$/)
    if (!match) continue
    const value = resolveValue(match[2].replace(/;+$/, ""), next)
    if (value !== null) next[match[1]] = value
  }
  return next
}

/** Find the line index of the end that closes the block opened at startIndex. */
function findBlockEnd(lines, startIndex) {
  let depth = 0
  for (let index = startIndex; index < lines.length; index += 1) {
    const line = lines[index].trim()
    if (/^(if|for|while)\b[\s\S]*\bdo$/.test(line)) depth += 1
    if (/^end\b/.test(line)) {
      depth -= 1
      if (depth === 0) return index
    }
  }
  return lines.length - 1
}

/** Parse the config text into bind rows. */
export function parseBinds(source) {
  const lines = source.split("\n")
  const variables = collectLocals(lines, {})
  const loops = []
  for (let index = 0; index < lines.length; index += 1) {
    const match = lines[index].trim().match(/^for\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*([0-9]+)\s*,\s*([0-9]+)\s+do$/)
    if (!match) continue
    loops.push({ name: match[1], from: Number(match[2]), to: Number(match[3]), start: index, end: findBlockEnd(lines, index) })
  }
  const rows = []
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    const column = line.indexOf("hl.bind(")
    if (column < 0) continue
    const call = readCall(lines, index, column + "hl.bind(".length - 1)
    if (!call) continue
    const args = splitArguments(call.text.slice(1, call.text.length - 1))
    if (args.length < 2) continue
    const expression = args[1]
    const options = args.length > 2 ? args.slice(2).join(", ") : null
    const owner = loops.find((loop) => index > loop.start && index < loop.end)
    if (!owner) {
      const combo = resolveValue(args[0], variables) ?? args[0].replace(/"/g, "")
      const resolvedExpression = resolveValue(expression, variables)
      const finalExpression = resolvedExpression === null ? expression : JSON.stringify(resolvedExpression).replace(/^"(.*)"$/, (whole, inner) => (inner.startsWith("hl.dsp.") ? inner : whole))
      rows.push({
        combo,
        expression: finalExpression,
        description: describe(resolvedExpression ?? expression, variables),
        line: index + 1,
        ...(options ? { options } : {}),
      })
      continue
    }
    const body = lines.slice(owner.start + 1, owner.end)
    for (let value = owner.from; value <= owner.to; value += 1) {
      const scope = collectLocals(body, { ...variables, [owner.name]: value })
      const combo = resolveValue(args[0], scope)
      const resolvedExpression = resolveValue(expression, scope)
      const finalExpression = expandExpression(resolvedExpression === null ? expression : resolvedExpression, scope)
      rows.push({
        combo: combo ?? args[0],
        expression: finalExpression,
        description: describe(finalExpression, scope),
        line: index + 1,
        ...(options ? { options } : {}),
        loop: { [owner.name]: value },
      })
    }
  }
  return { binds: rows, variables }
}

/** Read one hl.bind( ... ) call, balancing parentheses across lines. */
function readCall(lines, startIndex, startColumn) {
  let text = ""
  let depth = 0
  let quote = null
  let line = startIndex
  let column = startColumn
  while (line < lines.length) {
    const source = lines[line]
    while (column < source.length) {
      const char = source[column]
      if (quote) {
        text += char
        if (char === quote) quote = null
        column += 1
        continue
      }
      if (char === String.fromCharCode(34) || char === String.fromCharCode(39)) {
        quote = char
        text += char
        column += 1
        continue
      }
      if (char === "(") depth += 1
      if (char === ")") {
        depth -= 1
        text += char
        column += 1
        if (depth === 0) return { text, line, endLine: line }
        continue
      }
      text += char
      column += 1
    }
    text += " "
    line += 1
    column = 0
  }
  return null
}

/** Locate the user config file. */
export async function configPath(service) {
  const explicit = service.config.keys?.config
  if (typeof explicit === "string" && explicit !== "") return explicit.replace(/^~/, homedir())
  for (const candidate of [join(homedir(), ".config", "hypr", "hyprland.lua"), join(homedir(), ".config", "hypr", "hyprland.conf")]) {
    try {
      await readFile(candidate, "utf8")
      return candidate
    } catch {
      continue
    }
  }
  fail(Code.NOT_SUPPORTED, "No Hyprland config file was found (looked for hyprland.lua and hyprland.conf).")
}

/** Read every bind from the user config. */
export async function readKeybinds(service, options = {}) {
  const path = await configPath(service)
  const source = await readFile(path, "utf8").catch((error) => {
    fail(Code.INVALID_ARGUMENT, "Could not read " + path + ": " + String(error?.message ?? error))
  })
  const parsed = parseBinds(source)
  const query = String(options.query ?? "").toLowerCase()
  const binds =
    query === ""
      ? parsed.binds
      : parsed.binds.filter((row) => (row.combo + " " + row.description).toLowerCase().includes(query))
  return { path, variables: parsed.variables, binds, total: parsed.binds.length }
}

/** Re-create the variables a bind expression references. */
export function preamble(variables) {
  const lines = ["local home = os.getenv(\"HOME\")"]
  for (const [name, value] of Object.entries(variables)) {
    if (name === "home") continue
    lines.push("local " + name + " = " + luaQuote(value))
  }
  return lines.join("\n")
}

/** Run one bind expression exactly as the key press would. */
export async function runBind(service, row, options = {}) {
  const head = preamble(options.variables ?? {})
  const body = /^function\b/.test(row.expression.trim()) ? "(" + row.expression + ")()" : "hl.dispatch(" + row.expression + ")"
  const reply = await service.lua(head + "\n" + body + "\nreturn { ok = true }", { signal: options.signal })
  if (reply.ok !== true) fail(Code.HYPRLAND_ACTION_FAILED, reply.error ?? "The bind expression failed.")
  return { combo: row.combo, description: row.description, expression: row.expression.slice(0, 200) }
}
