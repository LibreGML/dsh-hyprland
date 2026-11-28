/**
 * Typed errors shared by every dsh-hyprland module.
 *
 * The model-facing tool layer only sees the message, so every failure message
 * starts with a stable machine code that the skill and the READMEs document.
 * @module dsh-hyprland/core/errors
 */

/** Stable failure codes surfaced in tool errors. */
export const Code = Object.freeze({
  HYPRLAND_NOT_FOUND: 'HYPRLAND_NOT_FOUND',
  HYPRLAND_REFUSED: 'HYPRLAND_REFUSED',
  HYPRLAND_TIMEOUT: 'HYPRLAND_TIMEOUT',
  HYPRLAND_ERROR: 'HYPRLAND_ERROR',
  HYPRLAND_UNKNOWN_COMMAND: 'HYPRLAND_UNKNOWN_COMMAND',
  HYPRLAND_LUA_ERROR: 'HYPRLAND_LUA_ERROR',
  HYPRLAND_ACTION_FAILED: 'HYPRLAND_ACTION_FAILED',
  EVENTS_DISCONNECTED: 'EVENTS_DISCONNECTED',
  INPUT_UNAVAILABLE: 'INPUT_UNAVAILABLE',
  A11Y_UNAVAILABLE: 'A11Y_UNAVAILABLE',
  INPUT_FAILED: 'INPUT_FAILED',
  CAPTURE_FAILED: 'CAPTURE_FAILED',
  CAPTURE_TOO_LARGE: 'CAPTURE_TOO_LARGE',
  INVALID_ARGUMENT: 'INVALID_ARGUMENT',
  WINDOW_NOT_FOUND: 'WINDOW_NOT_FOUND',
  NOT_SUPPORTED: 'NOT_SUPPORTED',
  DRY_RUN: 'DRY_RUN',
  BLOCKED: 'BLOCKED',
  BROWSER_NOT_ATTACHED: 'BROWSER_NOT_ATTACHED',
  BROWSER_UNAVAILABLE: 'BROWSER_UNAVAILABLE',
  BROWSER_FAILED: 'BROWSER_FAILED',
  BROWSER_TIMEOUT: 'BROWSER_TIMEOUT',
  BROWSER_BUSY: 'BROWSER_BUSY',
  STALE_ELEMENT: 'STALE_ELEMENT',
  INTERNAL: 'INTERNAL',
})

/** Error carrying a stable code plus optional diagnostic details. */
export class HyprlandError extends Error {
  /**
   * @param {string} code stable code from {@link Code}.
   * @param {string} message human readable, actionable message.
   * @param {Record<string, unknown>} [details] optional diagnostic payload.
   */
  constructor(code, message, details) {
    super(message)
    this.name = 'HyprlandError'
    this.code = code
    if (details !== undefined) this.details = details
  }
}

/** Throw a {@link HyprlandError}. */
export function fail(code, message, details) {
  throw new HyprlandError(code, message, details)
}

/** Prefix a message with its stable code for the model-facing channel. */
export function formatError(error) {
  if (error instanceof HyprlandError) return `${error.code}: ${error.message}`
  if (error instanceof Error) return error.message
  return String(error)
}
