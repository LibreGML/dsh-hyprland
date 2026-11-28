/**
 * Lua bridge: chunk generation and structured reply parsing.
 *
 * Hyprland evaluates a chunk through the "repl" S1 command inside its
 * persistent Lua state. The chunk ships the embedded JSON encoder and marks its
 * payload with "__DSH_" so prints, warnings and multi-value replies can never
 * corrupt it.
 * @module dsh-hyprland/hypr/lua
 */
import { Code, fail } from '../core/errors.js'
import { ENCODER_LUA } from './encoder.js'

/** Marker prefix of the plugin's structured reply. */
export const REPLY_MARKER = '__DSH_'

const BACKSLASH = String.fromCharCode(92)
const QUOTE = String.fromCharCode(34)

/** Quote one JavaScript string as a Lua string literal. */
export function luaQuote(value) {
  const text = String(value)
  let out = QUOTE
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    const code = text.charCodeAt(i)
    if (ch === BACKSLASH) out += BACKSLASH + BACKSLASH
    else if (ch === QUOTE) out += BACKSLASH + QUOTE
    else if (ch === '\n') out += BACKSLASH + 'n'
    else if (ch === '\r') out += BACKSLASH + 'r'
    else if (ch === '\t') out += BACKSLASH + 't'
    else if (code < 32) out += BACKSLASH + String(code).padStart(3, '0')
    else out += ch
  }
  return out + QUOTE
}

/** Serialize one JSON value as a Lua literal. */
export function luaValue(value) {
  if (value === null || value === undefined) return 'nil'
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return 'nil'
    return Number.isInteger(value) ? String(value) : String(value)
  }
  if (typeof value === 'string') return luaQuote(value)
  if (Array.isArray(value)) return '{' + value.map((item) => luaValue(item)).join(', ') + '}'
  if (typeof value === 'object') {
    const entries = Object.entries(value).map(
      ([key, item]) => '[' + luaQuote(key) + '] = ' + luaValue(item),
    )
    return '{' + entries.join(', ') + '}'
  }
  return 'nil'
}

/** Wrap one user-supplied function body in the encoder/pcall harness. */
export function wrapCode(code) {
  const body = typeof code === 'string' ? code : ''
  return (
    ENCODER_LUA +
    '\nlocal __dsh_ok, __dsh_res = pcall(function()\n' +
    body +
    '\nend)\n' +
    'local __dsh_value = __dsh_ok and __dsh_res or nil\n' +
    "if __dsh_ok and type(__dsh_res) == 'userdata' then __dsh_value = __dsh_ud(__dsh_res) end\n" +
    "return '__DSH_' .. __dsh_enc({ ok = __dsh_ok, value = __dsh_value, err = (not __dsh_ok) and tostring(__dsh_res) or nil })\n"
  )
}

/** Wrap one dispatcher expression so its result table is encoded directly. */
export function wrapDispatch(expression) {
  return (
    ENCODER_LUA +
    '\nlocal __dsh_ok, __dsh_res = pcall(function() return hl.dispatch(' +
    expression +
    ') end)\n' +
    "return '__DSH_' .. __dsh_enc(__dsh_ok and __dsh_res or { ok = false, error = tostring(__dsh_res) })\n"
  )
}

/** Strip the chunk source prefix Hyprland adds to Lua errors. */
export function cleanLuaError(message) {
  return String(message)
    .replace(/^[0-9]* ?\[string "[\s\S]*?"\]:[0-9]+: /, "")
    .replace(/^\[string "[\s\S]*?"\]:[0-9]+: /, "")
    .trim()
}

/** Split a raw S1 reply into prints plus the structured payload. */
export function parseReply(reply) {
  const index = reply.lastIndexOf(REPLY_MARKER)
  if (index < 0) {
    const trimmed = reply.trim()
    const detail = trimmed.startsWith('error:') ? trimmed.slice('error:'.length).trim() : trimmed
    return { found: false, error: detail, prints: '', raw: reply }
  }
  const prints = reply.slice(0, index).trim()
  const json = reply.slice(index + REPLY_MARKER.length).trim()
  try {
    return { found: true, value: JSON.parse(json), prints, raw: reply }
  } catch {
    return { found: false, error: 'Malformed plugin reply: ' + json.slice(0, 200), prints, raw: reply }
  }
}

/**
 * Run one Lua function body inside Hyprland's state.
 * @param {import('./client.js').HyprClient} client
 * @param {string} code
 * @param {{ timeoutMs?: number, signal?: AbortSignal }} [options]
 * @returns {Promise<{ ok: boolean, value: any, prints: string, error?: string }>}
 */
export async function runLua(client, code, options = {}) {
  if (typeof code !== 'string' || code.trim() === '') {
    fail(Code.INVALID_ARGUMENT, 'hypr_lua requires a non-empty "code" string.')
  }
  const reply = await client.request('/repl ' + wrapCode(code), {
    timeoutMs: options.timeoutMs,
    signal: options.signal,
    allowErrors: true,
    maxBytes: 16 * 1024 * 1024,
  })
  const parsed = parseReply(reply)
  if (!parsed.found) {
    return {
      ok: false,
      value: null,
      prints: parsed.prints ?? '',
      error: cleanLuaError(parsed.error ?? 'Hyprland returned no structured reply.'),
    }
  }
  const payload = parsed.value ?? {}
  return {
    ok: payload.ok === true,
    value: payload.ok === true ? payload.value ?? null : null,
    prints: parsed.prints ?? '',
    error: payload.ok === true ? undefined : cleanLuaError(payload.err ?? 'Lua chunk failed.'),
  }
}

/**
 * Execute one hl.dsp expression and normalize Hyprland's own result table.
 * @param {import('./client.js').HyprClient} client
 * @param {string} expression
 * @param {{ timeoutMs?: number, signal?: AbortSignal }} [options]
 * @returns {Promise<{ ok: boolean, error?: string, code?: string, level?: string, result?: any }>}
 */
export async function luaDispatch(client, expression, options = {}) {
  const reply = await client.request('/repl ' + wrapDispatch(expression), {
    timeoutMs: options.timeoutMs,
    signal: options.signal,
    allowErrors: true,
    maxBytes: 16 * 1024 * 1024,
  })
  const parsed = parseReply(reply)
  if (!parsed.found) {
    return { ok: false, error: parsed.error ?? 'Hyprland returned no structured reply.' }
  }
  const payload = parsed.value
  if (!payload || payload.ok !== true) {
    return {
      ok: false,
      error: String(payload?.error ?? 'Hyprland rejected the dispatch.'),
      code: payload?.code,
      level: payload?.level,
    }
  }
  return { ok: true, result: payload }
}