/**
 * The core layer: the pieces every other layer may use, and which use nothing
 * above themselves.
 *
 * | Module | Responsibility |
 * | --- | --- |
 * | errors.js | the stable failure codes and the typed error they travel in |
 * | config.js | the option defaults, the Standard Schema entry, cache directories |
 * | state-cache.js | desktop reads cached against the compositor's event generation |
 * | change-feed.js | one merged stream of "something changed", for waits |
 * | registry.js | element ids handed out by a read and resolved by a later click |
 * | action-log.js | the semantic history of every UI action, and what undo can put back |
 * | clipboard.js | clipboard MIME types, cliphist history, one decoded entry |
 * | device-note.js | the device state this plugin applied itself |
 *
 * Nothing here imports from lib/hypr, lib/a11y, lib/browser, lib/desktop or
 * lib/tools: the dependency direction is one way only.
 * @module dsh-hyprland/core
 */
export { Code, HyprlandError, fail, formatError } from './errors.js'
export { Config, normalizeConfig, cacheDir, captureDir, resolveRuntimeRoot, DEFAULT_MAX_CAPTURE_BYTES } from './config.js'
export { StateCache } from './state-cache.js'
export { ChangeFeed } from './change-feed.js'
export { ElementRegistry } from './registry.js'
export { ActionLog, snapshotPage, snapshotContext } from './action-log.js'
export { clipboardTypes, readClipboardHistory, decodeClipboardEntry, historyAvailable } from './clipboard.js'
export { noteDeviceState, knownDeviceState, knownDevices } from './device-note.js'
