/**
 * Device state the plugin applied itself.
 *
 * Hyprland does not report a touchpad flag back, so the only record of "this
 * plugin disabled it" is the one kept here. It lives in the core layer because
 * both the action layer (which sets the device) and the recovery layer (which
 * puts it back after a crash) need it.
 * @module dsh-hyprland/core/device-note
 */

const TOUCHPAD_STATE = new Map()

/** Remember the state the plugin applied, so a later read can report it. */
export function noteDeviceState(name, enabled) {
  TOUCHPAD_STATE.set(String(name), enabled === true)
}

/** The state the plugin applied for a device, or undefined when it never did. */
export function knownDeviceState(name) {
  return TOUCHPAD_STATE.get(String(name))
}

/** Every device the plugin has touched. */
export function knownDevices() {
  return [...TOUCHPAD_STATE.entries()].map(([name, enabled]) => ({ name, enabled }))
}
