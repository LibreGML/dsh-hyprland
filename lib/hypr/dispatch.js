/**
 * hl.dsp expression builders.
 *
 * Every mutating operation in Hyprland 0.57 is a dispatcher table fed to
 * hl.dispatch(). Hyprland returns a table { ok = true, pass_event } or
 * { ok = false, error, code, level }, which luaDispatch normalizes so tools can
 * surface the compositor's own error code.
 * @module dsh-hyprland/hypr/dispatch
 */
import { luaDispatch, luaQuote, luaValue } from './lua.js'

/**
 * Build one dispatcher call expression.
 * @param {string} path dotted path below hl.dsp, e.g. "window.move"
 * @param {unknown} [args] table/object, scalar (quoted string), or undefined
 */
export function dspCall(path, args) {
  const target = 'hl.dsp.' + path
  if (args === undefined) return target + '()'
  if (typeof args === 'string') return target + '(' + luaQuote(args) + ')'
  return target + '(' + luaValue(args) + ')'
}

/** Run one dispatcher expression. */
export async function runDispatch(client, expression, options = {}) {
  return luaDispatch(client, expression, options)
}

/** Run one dispatcher call and return Hyprland's result. */
export async function dispatch(client, path, args, options = {}) {
  return luaDispatch(client, dspCall(path, args), options)
}

/** Format one dispatch result for tool values. */
export function dispatchReport(result) {
  if (result.ok) return { ok: true, passEvent: result.result?.pass_event === true }
  return { ok: false, error: result.error, code: result.code, level: result.level }
}
