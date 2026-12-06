/**
 * Session snapshots: what the desktop held, and what has to change to get it back.
 *
 * Everything here is a pure function of the windows Hyprland reports and the
 * snapshot file: no socket, no clock, no service. That is what lets the whole
 * decision — which window an entry means, and what actually differs — be tested
 * without a compositor.
 *
 * The scope is deliberately narrow: a snapshot puts the windows that still exist
 * back where they were. It does not reopen a window that was closed, and it does
 * not restore what an application holds inside itself, because neither is
 * reachable from the compositor.
 * @module dsh-hyprland/desktop/snapshot
 */

/** The snapshot format this build writes and can read. */
export const SNAPSHOT_VERSION = 1

/** How many tiers a window identity is matched through. */
const TIERS = [
  ['stableId', (entry, window) => entry.stableId !== null && entry.stableId !== undefined && window.stableId !== null && window.stableId !== undefined && String(window.stableId) === String(entry.stableId)],
  ['address', (entry, window) => entry.address !== null && entry.address !== undefined && window.address !== null && window.address !== undefined && String(window.address) === String(entry.address)],
  ['pid', (entry, window) => Number.isFinite(entry.pid) && entry.pid > 0 && Number(window.pid) === entry.pid && (window.class ?? null) === (entry.class ?? null)],
  ['class', (entry, window) => entry.class !== null && window.class === entry.class && (window.title ?? null) === (entry.title ?? null)],
]

/** One point, with a number or 0 instead of undefined. */
function point(at) {
  return { x: Number(at?.x) || 0, y: Number(at?.y) || 0 }
}

/** One size, with a number or 0 instead of undefined. */
function size(value) {
  return { w: Number(value?.w ?? value?.x) || 0, h: Number(value?.h ?? value?.y) || 0 }
}

/** The fullscreen mode of one window as a number. */
function fullscreenMode(window) {
  const mode = window?.fullscreen?.mode ?? window?.fullscreen
  const number = Number(mode)
  return Number.isFinite(number) ? number : 0
}

/** The workspace name of one window, or null. */
function workspaceName(window) {
  const name = window?.workspace?.name ?? window?.workspace
  return name === null || name === undefined || name === '' ? null : String(name)
}

/**
 * The state of the desktop, as JSON.
 *
 * Every field is copied, not referenced, so a later read of the desktop does
 * not mutate a snapshot that is already on disk. A hidden window on a special
 * workspace is kept: it still exists, and its workspace is part of what has to
 * be put back.
 * @param {any[]} windows the windows Hyprland reports
 * @param {{ at?: string, monitors?: any[] }} [options]
 */
export function captureState(windows, options = {}) {
  const entries = []
  for (const window of windows ?? []) {
    if (!window) continue
    // A window without an address cannot be acted on at all, so it is not
    // part of a snapshot: restoring it would report a window that can never
    // be matched by anything but its title.
    if (window.address === undefined || window.address === null || window.address === '') continue
    if (window.mapped === false) continue
    entries.push({
      stableId: window.stableId === undefined ? null : window.stableId,
      address: String(window.address),
      pid: Number.isFinite(Number(window.pid)) && Number(window.pid) > 0 ? Number(window.pid) : null,
      class: window.class === undefined ? null : window.class,
      initialClass: window.initialClass === undefined ? null : window.initialClass,
      title: window.title === undefined ? null : window.title,
      workspace: workspaceName(window),
      monitor: window.monitor === undefined ? null : window.monitor,
      floating: window.floating === true,
      pinned: window.pinned === true,
      fullscreen: fullscreenMode(window),
      tags: Array.isArray(window.tags) ? [...window.tags] : [],
      at: point(window.at),
      size: size(window.size),
    })
  }
  // Sorted by address, so two captures of the same desktop produce the same
  // file: an order that depended on the compositor's list made a diff of two
  // identical snapshots report every window as moved.
  entries.sort((left, right) => (left.address < right.address ? -1 : left.address > right.address ? 1 : 0))
  const monitors = (options.monitors ?? []).map((monitor) => ({
    name: monitor?.name ?? null,
    focused: monitor?.focused === true,
    box: { x: Number(monitor?.box?.x) || 0, y: Number(monitor?.box?.y) || 0, w: Number(monitor?.box?.w) || 0, h: Number(monitor?.box?.h) || 0 },
  }))
  return {
    version: SNAPSHOT_VERSION,
    at: options.at ?? new Date().toISOString(),
    monitors,
    windows: entries,
  }
}

/**
 * Which window one snapshot entry means.
 *
 * The tiers go from the identity that survives a rename to the one that
 * survives a restart. A tier that matches exactly one window answers; a tier
 * that matches several is reported as ambiguous instead of falling through to a
 * looser tier, because the looser tier would pick one of them by luck.
 * @param {any} entry
 * @param {any[]} windows
 * @returns {{ window: any, by: string } | { missing: true } | { ambiguous: true, by: string, candidates: any[] }}
 */
export function matchWindow(entry, windows) {
  if (!entry) return { missing: true }
  const list = Array.isArray(windows) ? windows.filter(Boolean) : []
  for (const [by, test] of TIERS) {
    let found
    try {
      found = list.filter((window) => test(entry, window))
    } catch {
      found = []
    }
    if (found.length === 1) return { window: found[0], by }
    if (found.length > 1) {
      return {
        ambiguous: true,
        by,
        candidates: found.map((window) => ({ address: window.address ?? null, stableId: window.stableId ?? null, class: window.class ?? null, title: window.title ?? null })),
      }
    }
  }
  return { missing: true }
}

/**
 * What has to change to put a snapshot back.
 *
 * A window that no longer exists is reported as missing and the rest is
 * planned: one closed window must not stop the others from being placed. A
 * tiled window's geometry belongs to the layout, so a position change is only
 * planned for a window that is (or is about to be) floating.
 * @param {any} snapshot
 * @param {any[]} windows
 */
export function diff(snapshot, windows) {
  const entries = Array.isArray(snapshot?.windows) ? snapshot.windows : []
  const changes = []
  const unchanged = []
  const missing = []
  const ambiguous = []
  for (const entry of entries) {
    const match = matchWindow(entry, windows)
    if (match.missing === true) {
      missing.push({ stableId: entry.stableId ?? null, address: entry.address ?? null, class: entry.class ?? null, title: entry.title ?? null })
      continue
    }
    if (match.ambiguous === true) {
      ambiguous.push({
        stableId: entry.stableId ?? null,
        address: entry.address ?? null,
        class: entry.class ?? null,
        title: entry.title ?? null,
        by: match.by,
        candidates: match.candidates,
      })
      continue
    }
    const window = match.window
    const wanted = []
    const nowWorkspace = workspaceName(window)
    const nowMonitor = window.monitor === undefined ? null : window.monitor
    const movesWorkspace = entry.workspace !== null && entry.workspace !== nowWorkspace
    const movesMonitor = entry.monitor !== null && entry.monitor !== nowMonitor
    if (movesWorkspace) wanted.push({ action: 'workspace', to: entry.workspace, from: nowWorkspace })
    else if (movesMonitor) wanted.push({ action: 'monitor', to: entry.monitor, from: nowMonitor })
    if (entry.floating !== (window.floating === true)) wanted.push({ action: 'float', to: entry.floating })
    if (entry.pinned !== (window.pinned === true)) wanted.push({ action: 'pin', to: entry.pinned })
    const mode = fullscreenMode(window)
    if (entry.fullscreen !== mode) wanted.push({ action: 'fullscreen', to: entry.fullscreen, from: mode })
    // A window that is moving workspace or monitor follows its own placement,
    // so its pixel origin is a consequence and not a second change.
    if (!movesWorkspace && !movesMonitor && entry.floating === true && entry.at) {
      const now = point(window.at)
      if (Math.abs(now.x - entry.at.x) >= 1 || Math.abs(now.y - entry.at.y) >= 1) {
        wanted.push({ action: 'position', to: { ...entry.at }, from: now })
      }
    }
    const base = {
      stableId: entry.stableId ?? null,
      address: window.address ?? null,
      class: window.class ?? null,
      title: window.title ?? null,
      matchedBy: match.by,
    }
    if (wanted.length === 0) unchanged.push(base)
    else changes.push({ ...base, changes: wanted })
  }
  return {
    version: snapshot?.version ?? null,
    at: snapshot?.at ?? null,
    checked: entries.length,
    changes,
    unchanged,
    missing,
    ambiguous,
  }
}

/**
 * Validate a snapshot document read from disk.
 *
 * A file that was truncated by a killed process, or edited by hand, is refused
 * with the reason instead of being applied half way: a half-applied snapshot
 * moves windows and reports success.
 * @param {unknown} value
 */
export function validateSnapshot(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false, reason: 'the snapshot is not an object' }
  const version = Number(value.version)
  if (!Number.isFinite(version)) return { ok: false, reason: 'the snapshot has no version' }
  if (version !== SNAPSHOT_VERSION) {
    return { ok: false, reason: 'snapshot version ' + version + ' is not supported by ' + SNAPSHOT_VERSION }
  }
  if (!Array.isArray(value.windows)) return { ok: false, reason: 'the snapshot has no window list' }
  for (const [index, entry] of value.windows.entries()) {
    if (!entry || typeof entry !== 'object') return { ok: false, reason: 'window ' + index + ' is not an object' }
    if (entry.address === undefined || entry.address === null) return { ok: false, reason: 'window ' + index + ' has no address' }
    if (entry.at && !Number.isFinite(Number(entry.at.x))) return { ok: false, reason: 'window ' + index + ' has an unreadable position' }
  }
  return { ok: true, snapshot: value }
}
