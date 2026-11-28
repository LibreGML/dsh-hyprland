/**
 * The desktop layer: what this plugin can do to a running session, expressed as
 * plain functions the tools call.
 *
 * | Module | Responsibility |
 * | --- | --- |
 * | act.js | volume, media, brightness, radios, touchpad, notifications, wallpaper, launcher, power |
 * | keys.js | reading the owner's Hyprland config, binds and user scripts |
 * | shell.js | bars (Wayland layer surfaces), lock state, clipboard across the shell |
 * | capture.js | one grim capture, its size, and the files it leaves behind |
 * | look.js | a labelled, magnified view of a region with a pixel-origin mapping |
 * | overview.js | every visible window as one labelled contact sheet |
 * | pixel.js | the composited colour at points or over a rectangle |
 *
 * Every module here may import from lib/core, lib/hypr, lib/a11y, lib/browser and
 * lib/safety; nothing here imports from lib/tools.
 * @module dsh-hyprland/desktop
 */
export { ACTIONS, act, capabilities as actCapabilities } from './act.js'
export { readKeybinds, listScripts, runScript } from './keys.js'
export { readBars, barsVisible, signalBars, lockStatus, BAR_SIGNAL_TOGGLE, BAR_SIGNAL_RELOAD } from './shell.js'
export { capture, imageSize, saveCapture, pruneCaptures } from './capture.js'
export { inspectRegion, targetFrame, mapPoint, tileFrames, gridSpacingFor, gridLabels } from './look.js'
export { overview } from './overview.js'
export { samplePixel, samplePixels, sampleImage, parsePixel } from './pixel.js'
