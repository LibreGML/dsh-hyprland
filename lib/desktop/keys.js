/**
 * The user own keybinds, read from the Hyprland Lua config.
 *
 * hyprctl only exports bound keys, and a Lua dispatcher keeps its arguments in
 * closure upvalues, so the config file is the only place that knows what a bind
 * does. This parses hl.bind() calls (including simple for loops and the locals
 * they use), describes them, and replays the exact expression a key press would
 * execute.
 * @module dsh-hyprland/desktop/keys
 */
import { readFile, readdir } from "node:fs/promises"
import { spawn } from "node:child_process"
import { homedir } from "node:os"
import { join } from "node:path"
import { Code, fail } from "../core/errors.js"
import { luaQuote } from "../hypr/lua.js"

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

/** Read every bind from every readable configuration, merged. */
export async function readKeybinds(service, options = {}) {
  const configs = await discoverConfigs(service.env ?? process.env)
  const readable = configs.filter((config) => config.readable === true)
  const rows = []
  const variables = {}
  let primary = null
  for (const config of readable) {
    const text = await readFile(config.path, "utf8").catch(() => null)
    if (text === null) continue
    if (config.kind === "lua") {
      const parsed = parseBinds(text)
      Object.assign(variables, parsed.variables)
      if (primary === null) primary = config.path
      for (const row of parsed.binds) rows.push({ ...row, config: config.path, kind: "lua" })
    } else {
      for (const row of parseHyprlangBinds(text)) rows.push({ ...row, config: config.path, kind: "conf" })
    }
  }
  if (primary === null) fail(Code.NOT_SUPPORTED, "No readable Hyprland configuration was found.")
  // A bind added at runtime (hl.bind) never reaches a config file, so a list
  // built only from the files said "this does not exist" about a bind the
  // compositor was already honouring. Runtime binds that the files do not
  // declare are merged in with source:"runtime".
  const runtime = await readRuntimeBinds(service, options).catch(() => [])
  const declared = new Set(rows.map((row) => String(row.key ?? row.expression ?? "").toLowerCase() + "|" + String(row.combo ?? "").toLowerCase()))
  for (const row of runtime) {
    if (declared.has(row.key.toLowerCase() + "|" + row.combo.toLowerCase())) continue
    if (rows.some((existing) => String(existing.combo).toLowerCase().replace(/\s+/g, "") === row.combo.toLowerCase().replace(/\s+/g, ""))) continue
    rows.push(row)
  }
  const query = String(options.query ?? "").toLowerCase()
  const binds =
    query === ""
      ? rows
      : rows.filter((row) => (String(row.combo) + " " + String(row.description)).toLowerCase().includes(query))
  return { path: primary, configs, variables, runtime: runtime.length, binds, total: rows.length }
}

/** Binds the compositor is honouring right now, as combos. */
const MOD_NAMES = [
  [64, "SUPER"],
  [4, "CTRL"],
  [8, "ALT"],
  [1, "SHIFT"],
]
async function readRuntimeBinds(service, options = {}) {
  const raw = await service.request("j/binds", { signal: options.signal })
  const parsed = JSON.parse(raw)
  if (!Array.isArray(parsed)) return []
  return parsed
    .filter((bind) => !bind.mouse && bind.key && bind.dispatcher)
    .map((bind) => {
      const mods = MOD_NAMES.filter(([bit]) => (bind.modmask & bit) === bit).map(([, name]) => name)
      const combo = [...mods, String(bind.key)].join(" + ")
      // hyprctl names the dispatcher as "HL.Dispatcher(exec_cmd)": the bare
      // name is what the Lua table and hyprctl dispatch both expect.
      const raw = String(bind.dispatcher ?? "")
      const name = (/HL\.Dispatcher\(([^)]+)\)/.exec(raw)?.[1] ?? raw).trim()
      // hyprctl reports only an index into the compositor's argument pool, not
      // the argument itself ("arg": "116"), so a runtime bind can be listed but
      // not replayed: pretending otherwise returned ok while nothing ran.
      return {
        combo,
        description: bind.description || name + " (added at runtime)",
        expression: null,
        key: String(bind.key),
        dispatcher: name,
        replayable: false,
        config: null,
        kind: "runtime",
        source: "runtime",
        line: 0,
      }
    })
}

/**
 * A combination as a comparable key: modifiers are sorted, so "ALT + SUPER + F17"
 * and "SUPER + ALT + F17" name the same binding.
 * @param {string} combo
 * @returns {string}
 */
export function comboKey(combo) {
  const parts = String(combo ?? "")
    .split("+")
    .map((part) => part.trim().toUpperCase())
    .filter(Boolean)
  if (parts.length === 0) return ""
  const key = parts[parts.length - 1]
  const mods = parts.slice(0, -1).sort()
  return [...mods, key].join("+")
}

/** Dispatch expressions that destroy, lock or power off the session. */
const DESTRUCTIVE = [
  /hl\.dsp\.window\.(close|kill)\(/,
  /hl\.dsp\.exit\(/,
  /window\.signal\(/,
  /hl\.dsp\.dpms\(/,
  /hl\.dsp\.force_idle\(/,
]

/** Commands a bind may run that destroy, lock or end the session. */
const DESTRUCTIVE_EXEC =
  /\b(pkill|killall|kill|hyprlock|swaylock|gtklock|reboot|poweroff|shutdown|hyprshutdown|wlogout)\b|systemctl\s+(poweroff|reboot|suspend|hibernate)|loginctl\s+(lock|unlock)/

/**
 * Commands that cut connectivity, power or the session rather than a window.
 *
 * A user script is opaque to the dispatcher classifier, so these are matched on
 * the script's own text: rfkill block, nmcli radio off, a network interface
 * going down, a suspend or a power change. Running one to "see whether it works"
 * takes the machine offline, which is exactly what happened with AirplaneMode.sh.
 */
const DESTRUCTIVE_SCRIPT =
  /\brfkill\s+(block|unblock)\b|\bnmcli\s+radio\s+(wifi|wwan|all)?\s*off\b|\bnmcli\s+(device|dev)\s+(disconnect|down)\b|\bip\s+link\s+set\s+\S+\s+down\b|\bsystemctl\s+(suspend|hibernate|poweroff|reboot|halt)\b|\bloginctl\s+(lock|unlock|suspend|hibernate)\b|\bshutdown\b|\bpoweroff\b|\breboot\b|\bhyprshutdown\b|\bkill(all)?\b|\bpkill\b/i

/** Whether a user script would cut connectivity, power or the session. */
export function isDestructiveScript(text) {
  return DESTRUCTIVE_SCRIPT.test(String(text ?? ''))
}

/**
 * Whether replaying a bind can destroy something that cannot be undone.
 *
 * Only clear, provable cases are refused: a close/kill/exit dispatcher, DPMS
 * off, or an exec that runs a kill/lock/power command. A harmless custom
 * script is never blocked, and confirm:true overrides it deliberately.
 */
export function isDestructive(row) {
  const expression = String(row?.expression ?? "")
  if (DESTRUCTIVE.some((pattern) => pattern.test(expression))) return true
  const exec = expression.match(/hl\.dsp\.exec_(?:cmd|raw)\(([\s\S]+)\)$/)
  if (exec && DESTRUCTIVE_EXEC.test(exec[1])) return true
  return false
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
  // A runtime bind has no config line to re-evaluate: its dispatcher and
  // argument are what the compositor stored, so that is what is replayed.
  // Synthesising a Lua call from them produced "attempt to index a nil value
  // (field 'HL')" because hyprctl names the dispatcher HL.Dispatcher(exec_cmd).
  // Every runtime bind is refused: the row carries replayable:false because the
  // compositor stores only a dispatcher name and an argument index. The guard
  // keys on the source alone, so a runtime row that lost that flag is still
  // refused instead of being replayed from a guess.
  if (row.source === "runtime") {
    fail(
      Code.NOT_SUPPORTED,
      "The bind " + row.combo + " was added at runtime: the compositor records only the dispatcher name (" +
        String(row.dispatcher) + ") and an argument index, so it cannot be replayed from here. " +
        "Declare it in the configuration file, or run hl.dsp." + String(row.dispatcher) + " through hypr_lua with the arguments you meant.",
    )
  }
  const head = preamble(options.variables ?? {})
  const body = /^function\b/.test(row.expression.trim()) ? "(" + row.expression + ")()" : "hl.dispatch(" + row.expression + ")"
  const reply = await service.lua(head + "\n" + body + "\nreturn { ok = true }", { signal: options.signal })
  if (reply.ok !== true) fail(Code.HYPRLAND_ACTION_FAILED, reply.error ?? "The bind expression failed.")
  return { combo: row.combo, description: row.description, expression: row.expression.slice(0, 200) }
}

/** Directories that may hold a Hyprland configuration. */
export function configCandidates(env = process.env) {
  const homes = []
  if (env.HOME) homes.push(env.HOME)
  if (env.XDG_CONFIG_HOME) homes.push(join(env.XDG_CONFIG_HOME, ".."))
  return homes.map((home) => join(home, ".config", "hypr"))
}

/** Config files this module can explain, by extension. */
const CONFIG_FILES = [".lua", ".conf"]

/** Read the first description comment of a config file. */
function describeConfig(text, fallback) {
  for (const raw of text.split(String.fromCharCode(10)).slice(0, 40)) {
    const line = raw.trim()
    if (line === "" || line.startsWith("#!") || !line.startsWith("#") && !line.startsWith("--")) continue
    const body = line.replace(/^#+/, "").replace(/^--+/, "").replace(/^-+/, "").trim()
    if (body.length < 4) continue
    const letters = (body.match(/[A-Za-z\u4e00-\u9fff]/g) ?? []).length
    if (letters < 3) continue
    return body.slice(0, 120)
  }
  return fallback
}

/**
 * Discover every readable Hyprland configuration on this machine.
 * Another user configuration is included when its files can be read.
 */
export async function discoverConfigs(env = process.env) {
  const directories = new Set(configCandidates(env))
  if (env.HOME) {
    const users = join(env.HOME, "..")
    try {
      for (const entry of await readdir(users, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue
        directories.add(join(users, entry.name, ".config", "hypr"))
      }
    } catch {
      /* a home parent that cannot be listed simply yields no extra users */
    }
  }
  const found = []
  for (const directory of directories) {
    let entries
    try {
      entries = await readdir(directory, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (!entry.isFile()) continue
      const path = join(directory, entry.name)
      const lower = entry.name.toLowerCase()
      if (!CONFIG_FILES.some((extension) => lower.endsWith(extension))) continue
      let text
      try {
        text = await readFile(path, "utf8")
      } catch (error) {
        found.push({ path, name: entry.name, readable: false, error: String(error?.message ?? error).slice(0, 80) })
      }
      if (text === undefined) continue
      const isLua = lower.endsWith(".lua") || text.includes("hl.bind(")
      const parsed = isLua ? { binds: parseBinds(text).binds } : { binds: parseHyprlangBinds(text) }
      found.push({
        path,
        name: entry.name,
        kind: isLua ? "lua" : "conf",
        readable: true,
        description: describeConfig(text, isLua ? "Hyprland Lua config" : "Hyprland config"),
        binds: parsed.binds.length,
        bytes: text.length,
        scripts: isLua ? undefined : undefined,
      })
    }
    // scripts next to the configuration, which is how user-defined actions live
    try {
      const scripts = await listScripts(join(directory, "scripts"))
      if (scripts.length > 0) {
        const owner = found.find((entry) => entry.path.startsWith(directory))
        if (owner) owner.scriptCount = scripts.length
      }
    } catch {
      continue
    }
  }
  return found
}

/**
 * Parse a hyprlang (non-Lua) configuration into bind rows.
 * Supports $variables, bind/bindr/bindl, exec-once and source includes.
 */
export function parseHyprlangBinds(source) {
  const lines = String(source).split(String.fromCharCode(10))
  const variables = collectHyprlangVariables(lines)
  const rows = []
  for (const raw of lines) {
    const line = raw.trim()
    if (line === "" || line.startsWith("#")) continue
    const match = line.match(/^(bind[a-z]*)[ ]*=[ ]*(.+)$/)
    if (match) {
      const [, keyword, body] = match
      const parts = splitHyprlangArguments(body)
      if (parts.length < 3) continue
      const mods = expandHyprlang(parts[0], variables).trim()
      const key = expandHyprlang(parts[1], variables).trim()
      const dispatcher = parts[2].trim()
      const argument = expandHyprlang(parts.slice(3).join(","), variables).trim()
      const combo = (mods === "" ? "" : mods + " + ") + key
      const description = describeHyprlang(dispatcher, argument)
      rows.push({
        combo,
        expression: "hyprlang:" + keyword + " " + dispatcher + (argument === "" ? "" : " " + argument),
        description,
        dispatcher,
        argument,
        options: keyword === "bind" ? undefined : keyword,
      })
      continue
    }
    const exec = line.match(/^exec(-once)?[ ]*=[ ]*(.+)$/)
    if (exec) {
      rows.push({
        combo: exec[1] === "-once" ? "exec-once" : "exec",
        expression: "hyprlang:exec " + expandHyprlang(exec[2], variables).trim(),
        description: "Run at startup: " + expandHyprlang(exec[2], variables).trim().slice(0, 90),
      })
    }
  }
  return rows
}

function collectHyprlangVariables(lines) {
  const variables = {}
  for (const raw of lines) {
    const line = raw.trim()
    if (!line.startsWith("$")) continue
    const match = line.match(/^[$]([A-Za-z0-9_]+)[ ]*=[ ]*(.+)$/)
    if (!match) continue
    variables[match[1]] = match[2].trim()
  }
  return variables
}

function expandHyprlang(text, variables) {
  let value = String(text)
  for (let round = 0; round < 8; round += 1) {
    let changed = false
    for (const [name, replacement] of Object.entries(variables)) {
      const token = "$" + name
      if (!value.includes(token)) continue
      value = value.split(token).join(replacement)
      changed = true
    }
    if (!changed) break
  }
  return value.split("$HOME").join(homedir())
}

function splitHyprlangArguments(body) {
  const parts = []
  let current = ""
  for (const char of String(body)) {
    if (char === ",") {
      parts.push(current.trim())
      current = ""
      continue
    }
    current += char
  }
  parts.push(current.trim())
  return parts
}

const HYPRLANG_DESCRIPTIONS = {
  killactive: "Close the focused window",
  closewindow: "Close a window",
  exit: "Quit Hyprland",
  togglefloating: "Toggle floating",
  pseudo: "Toggle pseudo-tiling",
  pin: "Pin or unpin the window",
  fullscreen: "Toggle fullscreen",
  togglespecialworkspace: "Toggle the special workspace",
  workspace: "Switch workspace",
  movetoworkspace: "Move the window to a workspace",
  movetoworkspacesilent: "Send the window to a workspace without following",
  movefocus: "Move focus in a direction",
  movewindow: "Move the window in a direction",
  resizeactive: "Resize the focused window",
  focusmonitor: "Focus a monitor",
  submap: "Enter a submap",
  dpms: "Toggle monitor power",
  pass: "Pass the key to a window",
}

function describeHyprlang(dispatcher, argument) {
  if (dispatcher === "exec" || dispatcher === "execr") return "Run " + argument
  if (dispatcher === "fullscreen") {
    if (argument === "1") return "Maximize the focused window"
    return "Toggle fullscreen"
  }
  if (dispatcher === "workspace" || dispatcher === "movetoworkspace") {
    return (dispatcher === "workspace" ? "Switch to workspace " : "Move the window to workspace ") + argument
  }
  if (dispatcher === "resizeactive") return "Resize the focused window " + argument
  const known = HYPRLANG_DESCRIPTIONS[dispatcher]
  if (known) return argument === "" ? known : known + " " + argument
  return dispatcher + (argument === "" ? "" : " " + argument)
}

/** Binaries a user script may drive; reported so the model knows the tooling. */
const SCRIPT_TOOLS = ["pamixer", "wpctl", "playerctl", "brightnessctl", "rfkill", "awww", "hyprpaper", "cliphist", "rofi", "wofi", "fuzzel", "notify-send", "swaync-client", "hyprlock", "hypridle", "systemctl", "loginctl", "wl-copy", "wl-paste", "grim", "slurp", "hyprshot", "swappy", "xdg-open", "jq", "hyprctl", "kitty", "wlogout", "pypr"]

/** List the user scripts of a directory with their purpose and tooling. */
export async function listScripts(directory) {
  const dir = String(directory ?? join(homedir(), ".config", "hypr", "scripts"))
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return []
  }
  const scripts = []
  for (const entry of entries) {
    if (!entry.isFile()) continue
    const path = join(dir, entry.name)
    let text
    try {
      text = await readFile(path, "utf8")
    } catch {
      continue
    }
    const firstLine = String(text).split(String.fromCharCode(10))[0] ?? ""
    const executable = firstLine.startsWith("#!") || entry.name.endsWith(".sh")
    if (!executable) continue
    const tools = SCRIPT_TOOLS.filter((tool) => new RegExp("(^|[^A-Za-z0-9_-])" + tool + "([^A-Za-z0-9_-]|$)").test(text))
    scripts.push({
      name: entry.name,
      path,
      description: describeConfig(text, entry.name.replace(/[.][a-z]+$/, "")),
      tools,
      bytes: text.length,
    })
  }
  return scripts.sort((a, b) => a.name.localeCompare(b.name))
}

/** Run one user script with arguments and return what it did. */
export async function runScript(path, args = [], options = {}) {
  const argv = Array.isArray(args) ? args.map(String) : String(args).split(" ").filter(Boolean)
  const result = await runFile(path, argv, { env: options.env, timeoutMs: options.timeoutMs ?? 15000 })
  return {
    path,
    args: argv,
    exitCode: result.code,
    ok: result.ok,
    stdout: String(result.stdout ?? "").slice(0, 4000),
    stderr: String(result.stderr ?? "").slice(0, 2000),
  }
}

/** Run one file directly, without a shell. */
function runFile(command, args, { env = process.env, timeoutMs = 15000 } = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { env, stdio: ["ignore", "pipe", "pipe"] })
    const out = []
    const err = []
    let settled = false
    const finish = (result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }
    const timer = setTimeout(() => {
      child.kill("SIGTERM")
      finish({ ok: false, code: null, stdout: Buffer.concat(out).toString("utf8"), stderr: "timed out after " + timeoutMs + "ms" })
    }, timeoutMs)
    child.stdout.on("data", (chunk) => out.push(chunk))
    child.stderr.on("data", (chunk) => err.push(chunk))
    child.on("error", (error) => finish({ ok: false, code: null, stdout: "", stderr: String(error?.message ?? error) }))
    child.on("close", (code) => finish({ ok: code === 0, code, stdout: Buffer.concat(out).toString("utf8"), stderr: Buffer.concat(err).toString("utf8") }))
  })
}
