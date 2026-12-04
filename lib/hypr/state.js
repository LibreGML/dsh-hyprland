/**
 * Desktop state readers.
 *
 * Hyprland answers most read queries as JSON on the S1 socket ("j/<command>").
 * These helpers normalize the raw payloads into the stable shape the tools
 * expose: every rectangle is a logical-layout rectangle, monitor boxes are
 * derived from the physical size and scale, and windows carry their monitor
 * name instead of an opaque id.
 * @module dsh-hyprland/hypr/state
 */
import { Code, fail } from '../core/errors.js'

/** Whether a transform rotates the logical box by 90/270 degrees. */
export function isTransposed(transform) {
  return transform === 1 || transform === 3 || transform === 5 || transform === 7
}

/** Logical layout box of one monitor from its JSON payload. */
export function monitorLogicalBox(monitor) {
  const scale = typeof monitor.scale === 'number' && monitor.scale > 0 ? monitor.scale : 1
  const physicalWidth = Number(monitor.width) || 0
  const physicalHeight = Number(monitor.height) || 0
  const logicalWidth = Math.round(physicalWidth / scale)
  const logicalHeight = Math.round(physicalHeight / scale)
  const box = {
    x: Number(monitor.x) || 0,
    y: Number(monitor.y) || 0,
    w: isTransposed(monitor.transform) ? logicalHeight : logicalWidth,
    h: isTransposed(monitor.transform) ? logicalWidth : logicalHeight,
  }
  return { box, physical: { w: physicalWidth, h: physicalHeight }, logical: { w: box.w, h: box.h } }
}

/** Union of every enabled monitor's logical box. */
export function layoutBox(monitors) {
  const enabled = monitors.filter((monitor) => !monitor.disabled)
  if (enabled.length === 0) return { x: 0, y: 0, w: 0, h: 0 }
  let left = Infinity
  let top = Infinity
  let right = -Infinity
  let bottom = -Infinity
  for (const monitor of enabled) {
    const box = monitor.box ?? monitorLogicalBox(monitor).box
    left = Math.min(left, box.x)
    top = Math.min(top, box.y)
    right = Math.max(right, box.x + box.w)
    bottom = Math.max(bottom, box.y + box.h)
  }
  return { x: left, y: top, w: right - left, h: bottom - top }
}

function asPoint(value, fallback = { x: 0, y: 0 }) {
  if (Array.isArray(value)) return { x: Number(value[0]) || 0, y: Number(value[1]) || 0 }
  if (value && typeof value === 'object') return { x: Number(value.x) || 0, y: Number(value.y) || 0 }
  return fallback
}

function asSize(value, fallback = { w: 0, h: 0 }) {
  if (Array.isArray(value)) return { w: Number(value[0]) || 0, h: Number(value[1]) || 0 }
  if (value && typeof value === 'object') {
    return { w: Number(value.w ?? value.width) || 0, h: Number(value.h ?? value.height) || 0 }
  }
  return fallback
}

/** Normalize one monitor JSON payload. */
export function normalizeMonitor(monitor, focusedName) {
  const { box, physical, logical } = monitorLogicalBox(monitor)
  return {
    id: monitor.id,
    name: monitor.name,
    description: monitor.description,
    make: monitor.make,
    model: monitor.model,
    serial: monitor.serial,
    focused: monitor.focused === true || monitor.name === focusedName,
    disabled: monitor.disabled === true,
    dpms: monitor.dpmsStatus === true,
    vrr: monitor.vrr === true,
    scale: monitor.scale,
    transform: monitor.transform,
    refreshRate: monitor.refreshRate,
    physical,
    logical,
    box,
    x: box.x,
    y: box.y,
    width: box.w,
    height: box.h,
    activeWorkspace: monitor.activeWorkspace ?? null,
    specialWorkspace: monitor.specialWorkspace ?? null,
    reserved: Array.isArray(monitor.reserved) ? monitor.reserved : [0, 0, 0, 0],
    availableModes: Array.isArray(monitor.availableModes) ? monitor.availableModes : [],
  }
}

/** Normalize one workspace JSON payload. */
export function normalizeWorkspace(workspace, monitorNames) {
  return {
    id: workspace.id,
    name: workspace.name,
    address: workspace.address,
    type: workspace.type,
    monitor: monitorNames?.get(workspace.monitorID) ?? workspace.monitor,
    monitorID: workspace.monitorID,
    windows: workspace.windows,
    hasFullscreen: workspace.hasfullscreen,
    lastWindow: workspace.lastwindow,
    lastWindowTitle: workspace.lastwindowtitle,
    persistent: workspace.ispersistent,
    tiledLayout: workspace.tiledLayout,
  }
}

/** Normalize one window JSON payload. */
export function normalizeWindow(window, monitors, activeAddress) {
  const at = asPoint(window.at)
  const size = asSize(window.size)
  const monitorId = Number(window.monitor)
  const monitor = Array.isArray(monitors) ? monitors.find((item) => item.id === monitorId) : undefined
  return {
    address: window.address,
    stableId: window.stableId,
    id: window.address,
    class: window.class,
    initialClass: window.initialClass,
    title: window.title,
    initialTitle: window.initialTitle,
    pid: window.pid,
    xwayland: window.xwayland === true,
    mapped: window.mapped === true,
    hidden: window.hidden === true,
    visible: window.visible === true,
    acceptsInput: window.acceptsInput === true,
    floating: window.floating === true,
    pinned: window.pinned === true,
    pinFullscreened: window.pinFullscreened === true,
    fullscreen: {
      mode: Number(window.fullscreen) || 0,
      client: Number(window.fullscreenClient) || 0,
      handler: window.fullscreenHandler ?? 'default',
    },
    at,
    size,
    box: { x: at.x, y: at.y, w: size.w, h: size.h },
    workspace: window.workspace
      ? {
          id: window.workspace.id,
          name: window.workspace.name,
          address: window.workspace.address,
          type: window.workspace.type,
        }
      : null,
    monitor: monitor?.name ?? (Number.isFinite(monitorId) ? String(monitorId) : undefined),
    monitorId: Number.isFinite(monitorId) ? monitorId : undefined,
    grouped: Array.isArray(window.grouped) ? window.grouped : [],
    tags: Array.isArray(window.tags) ? window.tags : [],
    focusHistoryID: window.focusHistoryID,
    swallowing: window.swallowing,
    active: window.address === activeAddress,
    tearingHint: window.tearingHint === true,
    inhibitingIdle: window.inhibitingIdle === true,
  }
}

/** Read the compositor version. */
export async function readVersion(client, options) {
  return client.json('j/version', options)
}

/** Read and normalize every monitor. */
export async function readMonitors(client, options = {}) {
  const raw = await client.json(options.all ? 'j/monitors all' : 'j/monitors', options.request)
  const monitors = raw.map((monitor) => normalizeMonitor(monitor))
  const focused = monitors.find((monitor) => monitor.focused) ?? null
  return { monitors, focused }
}

/** Read and normalize every workspace. */
export async function readWorkspaces(client, monitors = [], options = {}) {
  const raw = await client.json('j/workspaces', options.request)
  const monitorNames = new Map(monitors.map((monitor) => [monitor.id, monitor.name]))
  return raw.map((workspace) => normalizeWorkspace(workspace, monitorNames))
}

/** Read and normalize every window. */
export async function readWindows(client, monitors = [], activeAddress, options = {}) {
  const raw = await client.json('j/clients', options.request)
  return raw.map((window) => normalizeWindow(window, monitors, activeAddress))
}

/** Read the active window (or null). */
export async function readActiveWindow(client, monitors = [], options = {}) {
  const raw = await client.json('j/activewindow', options.request)
  if (!raw || raw.address === undefined || raw.address === null) return null
  return normalizeWindow(raw, monitors, raw.address)
}

/** Read the active workspace. */
export async function readActiveWorkspace(client, monitors = [], options = {}) {
  const raw = await client.json('j/activeworkspace', options.request)
  const monitorNames = new Map(monitors.map((monitor) => [monitor.id, monitor.name]))
  return normalizeWorkspace(raw, monitorNames)
}

/** Read the layer surfaces per monitor. */
export async function readLayers(client, options = {}) {
  return client.json('j/layers', options.request)
}

/** Read input devices. */
export async function readDevices(client, options = {}) {
  return client.json('j/devices', options.request)
}

/** Read registered key binds. */
export async function readBinds(client, options = {}) {
  return client.json('j/binds', options.request)
}

/** Read the current submap name. */
export async function readSubmap(client, options = {}) {
  return client.request('j/submap', options.request)
}

/** Read the cursor position in logical layout coordinates. */
export async function readCursorPos(client, options = {}) {
  const raw = await client.json('j/cursorpos', options.request)
  return { x: Number(raw.x) || 0, y: Number(raw.y) || 0 }
}

/** Read config parse errors (Hyprland reports [""] when there are none). */
export async function readConfigErrors(client, options = {}) {
  const raw = await client.json('j/configerrors', options.request)
  if (!Array.isArray(raw)) return []
  return raw.filter((entry) => typeof entry !== 'string' || entry.trim() !== '')
}

/** Read loaded plugins. */
export async function readPlugins(client, options = {}) {
  return client.json('j/plugin list', options.request)
}

/** Read every config option with its metadata. */
export async function readDescriptions(client, options = {}) {
  return client.json('j/descriptions', options.request)
}

/**
 * Read animation configuration.
 *
 * hyprctl answers with one array per animation leaf, so the reply is flattened:
 * a caller that asked for animations got [[{...},{...}]] and read nothing.
 */
export async function readAnimations(client, options = {}) {
  const reply = await client.json('j/animations', options.request)
  const animations = []
  for (const group of Array.isArray(reply) ? reply : []) {
    for (const entry of Array.isArray(group) ? group : [group]) {
      if (!entry || typeof entry !== 'object') continue
      animations.push({
        name: String(entry.name ?? ''),
        enabled: entry.enabled !== false,
        overridden: entry.overridden === true,
        speed: Number(entry.speed ?? 0),
        bezier: String(entry.bezier ?? ''),
        style: String(entry.style ?? ''),
      })
    }
  }
  animations.sort((left, right) => left.name.localeCompare(right.name))
  return {
    animations,
    count: animations.length,
    overridden: animations.filter((entry) => entry.overridden).length,
  }
}

/**
 * Read the workspace rules Hyprland holds now.
 *
 * Measured: hyprctl answers "unknown request" for windowrules and layerrules on
 * 0.57.2, so only workspace rules can be listed, and a rule cannot be removed
 * once it is added.
 */
export async function readWorkspaceRules(client, options = {}) {
  const reply = await client.json('j/workspacerules', options.request)
  const rules = (Array.isArray(reply) ? reply : []).map((rule) => ({
    workspace: String(rule.workspaceString ?? ''),
    enabled: rule.enabled !== false,
    persistent: rule.persistent === true,
    onCreatedEmpty: rule.onCreatedEmpty === undefined ? null : String(rule.onCreatedEmpty),
    defaultName: rule.defaultName === undefined ? null : String(rule.defaultName),
    monitor: rule.monitor === undefined ? null : String(rule.monitor),
  }))
  return { rules, count: rules.length }
}

/**
 * Read window decorations for a window selector.
 *
 * hyprctl answers the bare word "none" for a window that has no decorations,
 * which is not JSON: parsing it blindly turned "no decorations" into a failure.
 */
export async function readDecorations(client, window, options = {}) {
  const reply = await client.request('j/decorations ' + (window ?? '.*'), { ...options.request, allowUnknown: true })
  const text = String(reply ?? '').trim()
  if (text === '' || text === 'none') return []
  try {
    return JSON.parse(text.replace(/^JSON:\s*/i, ''))
  } catch {
    return []
  }
}

/** Read the global shortcuts applications registered. */
export async function readGlobalShortcuts(client, options = {}) {
  return client.json('j/globalshortcuts', options.request)
}

/** Read internal status information. */
export async function readStatus(client, options = {}) {
  return client.json('j/status', options.request)
}

/** Read one config option as hyprctl reports it. */
export async function readOption(client, option, options = {}) {
  return client.json('j/getoption ' + option, options.request)
}

/** Filter windows by the tool-level filter object. */
export function filterWindows(windows, filter) {
  if (!filter || typeof filter !== 'object') return windows
  return windows.filter((window) => {
    if (filter.class !== undefined && window.class !== filter.class && window.initialClass !== filter.class) return false
    if (filter.title !== undefined && window.title !== filter.title && window.initialTitle !== filter.title) return false
    if (filter.workspace !== undefined) {
      const workspace = String(filter.workspace)
      const id = window.workspace?.id
      const name = window.workspace?.name
      if (workspace !== String(id) && workspace !== name) return false
    }
    if (filter.monitor !== undefined) {
      if (String(window.monitor) !== String(filter.monitor) && String(window.monitorId) !== String(filter.monitor)) return false
    }
    if (filter.address !== undefined && window.address !== filter.address) return false
    if (filter.pid !== undefined && window.pid !== filter.pid) return false
    if (filter.floating !== undefined && window.floating !== filter.floating) return false
    return true
  })
}