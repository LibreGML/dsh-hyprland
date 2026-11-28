/**
 * Read caching for Hyprland state.
 *
 * Every tool used to spawn its own `hyprctl` round trip for monitors, windows,
 * workspaces and layers, and one read of the desktop could cost six of them.
 * Hyprland publishes an event socket that already says when those change, so a
 * read is cached against a *generation counter* instead of a wall clock only:
 * any event that can change the shape of the desktop bumps the generation and
 * the next read is fresh. A short TTL bounds staleness when no subscription is
 * active, and `fresh: true` bypasses both.
 *
 * A cache entry holds a promise, not a value, so ten concurrent tools awaiting
 * the same read share one socket request instead of ten.
 * @module dsh-hyprland/core/state-cache
 */

/** Events that change what a state read returns. */
const SHAPE_EVENTS = new Set([
  'openwindow',
  'closewindow',
  'movewindow',
  'movewindowv2',
  'activewindow',
  'activewindowv2',
  'windowtitle',
  'windowtitlev2',
  'fullscreen',
  'changefloatingmode',
  'pin',
  'workspace',
  'workspacev2',
  'createworkspace',
  'createworkspacev2',
  'destroyworkspace',
  'destroyworkspacev2',
  'moveworkspace',
  'moveworkspacev2',
  'renameworkspace',
  'activespecial',
  'activelayout',
  'focusedmon',
  'focusedmonv2',
  'monitoradded',
  'monitoraddedv2',
  'monitorremoved',
  'monitorremovedv2',
  'openlayer',
  'closelayer',
  'submap',
  'urgent',
  'changefloatingmodev2',
])

/** A cache keyed by name, invalidated by generation or by age. */
export class StateCache {
  #ttlMs
  #generation = 0
  #entries = new Map()

  constructor({ ttlMs = 150 } = {}) {
    this.#ttlMs = Math.max(0, Number(ttlMs) || 0)
  }

  /** Bumped by every event that can change a read. */
  get generation() {
    return this.#generation
  }

  /** Invalidate everything (an event arrived, or the compositor restarted). */
  invalidate() {
    this.#generation += 1
    this.#entries.clear()
  }

  /** Whether a Hyprland event name invalidates cached reads. */
  static changesShape(name) {
    return SHAPE_EVENTS.has(String(name ?? "").toLowerCase())
  }

  /**
   * Read through the cache.
   *
   * `load` runs at most once per (key, generation) window, so concurrent
   * callers share one request. A rejected promise is dropped so the next call
   * retries instead of caching the failure.
   * @template T
   * @param {string} key
   * @param {() => Promise<T>} load
   * @param {{ fresh?: boolean, ttlMs?: number }} [options]
   * @returns {Promise<{ value: T, cached: boolean }>}
   */
  async read(key, load, options = {}) {
    const ttl = Math.max(0, Number(options.ttlMs ?? this.#ttlMs) || 0)
    const now = Date.now()
    const hit = this.#entries.get(key)
    if (options.fresh !== true && hit) {
      const alive = hit.generation === this.#generation && now - hit.at <= ttl
      if (alive) return { value: await hit.promise, cached: true }
    }
    const entry = { generation: this.#generation, at: now, promise: null }
    entry.promise = Promise.resolve()
      .then(load)
      .catch((error) => {
        if (this.#entries.get(key) === entry) this.#entries.delete(key)
        throw error
      })
    this.#entries.set(key, entry)
    const value = await entry.promise
    // An empty answer is cheap to repeat and dangerous to keep: "no active
    // window" or "no layer" becomes true again the moment focus or a surface
    // changes, and an event that does not name that change would leave the
    // caller reading a stale absence.
    if (value === null || value === undefined || (Array.isArray(value) && value.length === 0)) {
      this.#entries.delete(key)
    }
    return { value, cached: false }
  }

  /** Drop one key (used after a mutation this plugin performed itself). */
  drop(key) {
    this.#entries.delete(key)
  }

  /** Number of live entries, for the bench and the tests. */
  get size() {
    return this.#entries.size
  }
}