/**
 * Name a compositor failure with the code a caller can act on.
 *
 * Hyprland answers a dispatcher with the Lua error it hit, e.g.
 * "=[C]:-1: hl.focus: window not found", which says nothing a caller can branch
 * on. The messages that have a stable meaning are mapped here, once, so every
 * tool reports WINDOW_NOT_FOUND instead of leaking the chunk's own location.
 * @module dsh-hyprland/hypr/errors
 */
import { Code } from '../core/errors.js'

/** Patterns a dispatcher failure is recognised by, in order. */
const RULES = [
  [/window not found|no window matched|could not find.*window/i, Code.WINDOW_NOT_FOUND],
  [/monitor not found|no monitor/i, Code.WINDOW_NOT_FOUND],
  [/workspace.*not found|no workspace/i, Code.WINDOW_NOT_FOUND],
  [/unknown (dispatcher|command|request|option)/i, Code.HYPRLAND_UNKNOWN_COMMAND],
  [/not supported|unsupported|not implemented/i, Code.NOT_SUPPORTED],
]

/**
 * The code a dispatcher failure should be reported as.
 * @param {string} message
 * @returns {string} one of `Code`
 */
export function actionFailureCode(message) {
  const text = String(message ?? '')
  for (const [pattern, code] of RULES) if (pattern.test(text)) return code
  return Code.HYPRLAND_ACTION_FAILED
}

/** Strip the chunk location Hyprland prefixes onto a Lua error. */
export function cleanActionError(message) {
  return String(message ?? '')
    .replace(/^=\[C\]:-?\d+:\s*/, '')
    .replace(/^\[C\]:-?\d+:\s*/, '')
    .replace(/^hl\.[a-z_.]+:\s*/i, '')
    .trim()
}
