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
  // A camera that exists but cannot be used (held by another program, refused
  // by the driver, or answering no frame) is different from a machine without
  // one: the first is CAMERA_UNAVAILABLE, the second is NOT_SUPPORTED.
  CAMERA_UNAVAILABLE: 'CAMERA_UNAVAILABLE',
  CAMERA_FAILED: 'CAMERA_FAILED',
  AUDIO_UNAVAILABLE: 'AUDIO_UNAVAILABLE',
  AUDIO_FAILED: 'AUDIO_FAILED',
  // An input device node that cannot be opened is a permission or a missing
  // device, and both are reported before a read is attempted.
  EVDEV_UNAVAILABLE: 'EVDEV_UNAVAILABLE',
  EVDEV_FAILED: 'EVDEV_FAILED',
  INVALID_ARGUMENT: 'INVALID_ARGUMENT',
  WINDOW_NOT_FOUND: 'WINDOW_NOT_FOUND',
  NOT_SUPPORTED: 'NOT_SUPPORTED',
  DRY_RUN: 'DRY_RUN',
  // A caller that cancelled is NOT a broken device: reporting "the camera could
  // not be read" for an abort sends it looking for a fault that does not exist
  // and retrying a call it cancelled on purpose.
  ABORTED: 'ABORTED',
  BLOCKED: 'BLOCKED',
  BROWSER_NOT_ATTACHED: 'BROWSER_NOT_ATTACHED',
  BROWSER_UNAVAILABLE: 'BROWSER_UNAVAILABLE',
  BROWSER_FAILED: 'BROWSER_FAILED',
  BROWSER_TIMEOUT: 'BROWSER_TIMEOUT',
  BROWSER_BUSY: 'BROWSER_BUSY',
  STALE_ELEMENT: 'STALE_ELEMENT',
  DEVTOOLS_UNAVAILABLE: 'DEVTOOLS_UNAVAILABLE',
  DEVTOOLS_DISCONNECTED: 'DEVTOOLS_DISCONNECTED',
  DEVTOOLS_TIMEOUT: 'DEVTOOLS_TIMEOUT',
  DEVTOOLS_PROTOCOL: 'DEVTOOLS_PROTOCOL',
  DEVTOOLS_NOT_ATTACHED: 'DEVTOOLS_NOT_ATTACHED',
  DEVTOOLS_TOO_LARGE: 'DEVTOOLS_TOO_LARGE',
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
