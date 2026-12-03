/**
 * Which toolkit an application is built with, and which channel can drive it.
 *
 * An accessibility tree is not equally reachable on every toolkit: a Qt Widgets
 * program exposes its widgets, a WebKitGTK page exposes its DOM, and a CEF page
 * exposes nothing until Chromium's accessibility mode is switched on. Guessing
 * the stack produces a silent empty tree, which reads like "the app has no
 * controls". The stack is therefore derived from what the process actually
 * loaded (/proc/<pid>/maps, plus the toolkit the accessibility bus reports),
 * and every stack names the one channel that works for it.
 * @module dsh-hyprland/core/app-stack
 */
import { readFile } from 'node:fs/promises'

/** The stacks this plugin distinguishes. */
export const STACK = {
  QT_WIDGETS: 'qt-widgets',
  QML: 'qml',
  GTK3: 'gtk3',
  GTK4: 'gtk4',
  TAURI: 'tauri',
  ELECTRON: 'electron',
  UNKNOWN: 'unknown',
}

/** The channel that can actually drive a stack. */
export const CHANNEL = {
  /** The resident AT-SPI bridge reads the whole tree. */
  ATSPI: 'atspi',
  /** Only the GTK chrome is exposed; the page needs pixels. */
  GTK_CHROME_PIXELS: 'gtk-chrome+pixels',
  /** CEF exposes nothing until Chromium accessibility is switched on. */
  CEF_ATSPI: 'cef-atspi',
  /** Nothing was identified: read pixels, do not pretend. */
  PIXELS: 'pixels',
}

/** One library prefix per stack, as it appears in /proc/<pid>/maps. */
// Order matters: a Qt Widgets program can embed a CEF browser source (OBS
// does), so the Qt Widgets link decides before the embedded CEF one, or the main
// window is reported as an Electron page that exposes no tree.
const SIGNATURES = [
  { stack: STACK.QT_WIDGETS, channel: CHANNEL.ATSPI, pattern: /libQt[56]Widgets\.so/ },
  { stack: STACK.ELECTRON, channel: CHANNEL.CEF_ATSPI, pattern: /libcef\.so/ },
  { stack: STACK.TAURI, channel: CHANNEL.GTK_CHROME_PIXELS, pattern: /libwebkit2gtk-/ },
  { stack: STACK.GTK4, channel: CHANNEL.ATSPI, pattern: /libgtk-4\.so/ },
  { stack: STACK.GTK3, channel: CHANNEL.ATSPI, pattern: /libgtk-3\.so/ },
]

/**
 * Read the shared libraries a process has mapped.
 *
 * A process must be running: a pid that is gone answers an empty list, which is
 * a normal answer rather than an error. /proc/<pid>/maps is preferred over ldd
 * because ldd spawns a process (an entire extra load) for a question the kernel
 * already answers.
 * @param {number} pid
 * @returns {Promise<string[]>}
 */
export async function mappedLibraries(pid) {
  const id = Number(pid)
  if (!Number.isInteger(id) || id <= 0) return []
  try {
    const text = await readFile('/proc/' + id + '/maps', 'utf8')
    const names = new Set()
    for (const line of text.split('\n')) {
      const parts = line.trim().split(/\s+/)
      if (parts.length < 6) continue
      const file = parts[5]
      if (file.startsWith('/')) names.add(file)
    }
    return [...names]
  } catch {
    return []
  }
}

/**
 * Derive the stack of one application from the libraries it loaded.
 *
 * The loads decide first (they are what the program is actually built with);
 * the accessibility bus toolkit only confirms a case the loads could not settle.
 * An unresolved stack stays UNKNOWN with a reason, never a guess.
 * @param {{toolkit?: string|null, toolkitVersion?: string|null, pid?: number, libraries?: string[]}} app
 * @returns {{stack: string, channel: string, reason: string}}
 */
export function stackOf(app) {
  const libraries = Array.isArray(app?.libraries) ? app.libraries : []
  for (const signature of SIGNATURES) {
    const hit = libraries.find((library) => signature.pattern.test(library))
    if (hit) {
      return { stack: signature.stack, channel: signature.channel, reason: 'loaded ' + hit.split('/').pop() }
    }
  }
  const toolkit = String(app?.toolkit ?? '')
  const version = String(app?.toolkitVersion ?? '')
  const major = Number.parseInt(version, 10)
  if (/^qt/i.test(toolkit)) {
    // A QML program links Qt Quick; the loads usually decide, and the toolkit
    // only confirms it when they were unreadable.
    return { stack: STACK.QT_WIDGETS, channel: CHANNEL.ATSPI, reason: 'toolkit ' + toolkit + ' ' + version }
  }
  if (/gtk/i.test(toolkit)) {
    if (major === 4) return { stack: STACK.GTK4, channel: CHANNEL.ATSPI, reason: 'toolkit ' + toolkit + ' ' + version }
    if (major === 3) return { stack: STACK.GTK3, channel: CHANNEL.ATSPI, reason: 'toolkit ' + toolkit + ' ' + version }
  }
  return {
    stack: STACK.UNKNOWN,
    channel: CHANNEL.PIXELS,
    reason:
      'No library decided the stack' +
      (toolkit ? ' and the toolkit "' + toolkit + ' ' + version + '" is not one this plugin knows' : ' and the bus reports no toolkit') +
      '; read it by pixels instead of claiming a channel.',
  }
}

/** Whether a channel can produce a real tree. */
export function channelReadsTree(channel) {
  return channel === CHANNEL.ATSPI || channel === CHANNEL.CEF_ATSPI
}

/** The hint for a stack whose page cannot be read as a tree. */
export function channelHint(stack, channel) {
  if (channel === CHANNEL.GTK_CHROME_PIXELS) {
    return 'Only the GTK chrome of this ' + stack + ' window is exposed: the page itself has no accessibility tree, so read it with hypr_capture and act with hypr_input, or sample hypr_pixel.'
  }
  if (channel === CHANNEL.CEF_ATSPI) {
    return 'This ' + stack + ' window exposes no tree until Chromium accessibility is on: restart it with hypr_app action:"relaunch" and a11y:true, then read again.'
  }
  if (channel === CHANNEL.PIXELS) {
    return 'The stack of this window could not be identified from what it loaded, so no tree is promised: read it with hypr_capture and act with hypr_input.'
  }
  return null
}
