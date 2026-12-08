/**
 * Plugin configuration: defaults, validation, and deployment discovery.
 *
 * The exported `Config` object implements the Standard Schema contract Cordis
 * calls before `apply`, so a bad row fails the plugin load with an actionable
 * issue instead of breaking a tool later. The plugin stays dependency-free:
 * no schemastery import is needed for a handful of scalar options.
 * @module dsh-hyprland/core/config
 */
import { homedir } from 'node:os'
import { join } from 'node:path'

/** Default capture byte ceiling (8 MiB). */
export const DEFAULT_MAX_CAPTURE_BYTES = 8 * 1024 * 1024

/** @typedef {ReturnType<typeof normalizeConfig>} NormalizedConfig */

function str(value, fallback) {
  return typeof value === 'string' ? value : fallback
}

function bool(value, fallback) {
  return typeof value === 'boolean' ? value : fallback
}

function num(value, fallback, min, max) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, value))
}

function int(value, fallback, min, max) {
  return Math.round(num(value, fallback, min, max))
}

/**
 * One optional path, with a non-string value reported as an issue.
 *
 * Folding a number into "empty" made a typo look like the default, which is the
 * same failure capture.format is refused for; the row is a single expression
 * because the docs derive their key list by reading this object's shape.
 * @param {unknown} value
 * @param {Array<{ message: string, path?: Array<string | number> }>} issues
 */
function pathOption(value, issues) {
  if (value !== undefined && typeof value !== 'string') {
    issues.push({ message: 'the path must be a string', path: ['snapshot', 'dir'] })
  }
  return str(value, '')
}

/**
 * Coerce one raw config object into the normalized shape while collecting
 * Standard Schema issues for values that cannot be coerced.
 * @param {unknown} raw
 * @param {Array<{ message: string, path?: Array<string | number> }>} issues
 */
export function normalizeConfig(raw, issues = []) {
  const source = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const t = source.timeouts ?? {}
  const e = source.events ?? {}
  const i = source.input ?? {}
  const c = source.capture ?? {}
  const v = source.viewer ?? {}
  const s = source.safety ?? {}

  const format = ['jpeg', 'png', 'webp'].includes(c.format) ? c.format : 'jpeg'
  if (c.format !== undefined && !['jpeg', 'png', 'webp'].includes(c.format)) {
    issues.push({ message: 'capture.format must be one of jpeg, png, webp', path: ['capture', 'format'] })
  }
  const attach = ['auto', 'always', 'never'].includes(c.attach) ? c.attach : 'auto'

  return {
    /** Hyprland instance signature override (empty means auto-detect). */
    instance: str(source.instance, ''),
    /** Runtime directory override (empty means XDG_RUNTIME_DIR or /run/user/<uid>). */
    runtimeDir: str(source.runtimeDir, ''),
    /** Wayland display override (empty means discovery). */
    waylandDisplay: str(source.waylandDisplay, ''),
    timeouts: {
      socket: int(t.socket, 2000, 100, 60000),
      lua: int(t.lua, 3000, 250, 60000),
      capture: int(t.capture, 6000, 500, 60000),
      spawn: int(t.spawn, 10000, 1000, 120000),
    },
    events: {
      buffer: int(e.buffer, 500, 50, 5000),
      reconnectMinMs: int(e.reconnectMinMs, 250, 50, 60000),
      reconnectMaxMs: int(e.reconnectMaxMs, 5000, 250, 120000),
    },
    input: {
      enabled: bool(i.enabled, true),
    },
    capture: {
      format,
      quality: int(c.quality, 80, 1, 100),
      scale: num(c.scale, 1, 0.05, 1),
      dir: str(c.dir, ''),
      maxBytes: int(c.maxBytes, DEFAULT_MAX_CAPTURE_BYTES, 1024, 64 * 1024 * 1024),
      attach,
      keepFiles: int(c.keepFiles, 50, 0, 1000),
    },
    record: {
      enabled: bool(source.record?.enabled, true),
      dir: str(source.record?.dir, ''),
      format: ['mp4', 'mkv', 'webm'].includes(source.record?.format) ? source.record.format : 'mp4',
      framerate: int(source.record?.framerate, 60, 1, 240),
      codec: str(source.record?.codec, 'auto'),
      audio: bool(source.record?.audio, false),
      audioDevice: str(source.record?.audioDevice, ''),
      maxDurationMs: int(source.record?.maxDurationMs, 0, 0, 86400000),
      maxBytes: int(source.record?.maxBytes, 0, 0, 64 * 1024 * 1024 * 1024),
      stopTimeoutMs: int(source.record?.stopTimeoutMs, 10000, 1000, 60000),
      recordWarnMs: int(source.record?.recordWarnMs, 5000, 1000, 60000),
    },
    viewer: {
      enabled: bool(v.enabled, true),
      fps: int(v.fps, 5, 1, 30),
      scale: num(v.scale, 0.5, 0.1, 1),
      quality: int(v.quality, 60, 1, 100),
    },
    keys: {
      config: str(source.keys?.config, ""),
    },
    a11y: {
      allowWrite: bool(source.a11y?.allowWrite, true),
      allowRelaunch: bool(source.a11y?.allowRelaunch, true),
      autoEnable: bool(source.a11y?.autoEnable, true),
      enabled: bool(source.a11y?.enabled, true),
      python: str(source.a11y?.python, 'python3'),
      timeoutMs: int(source.a11y?.timeoutMs, 8000, 500, 60000),
    },
    safety: {
      allowExit: bool(s.allowExit, false),
      allowKill: bool(s.allowKill, false),
      allowUnlock: bool(s.allowUnlock, false),
      allowPower: bool(s.allowPower, false),
      // Selecting every row is refused by default: that is how a bulk delete
      // becomes possible in one click.
      allowBulkSelect: bool(s.allowBulkSelect, false),
      restoreOnStart: bool(source.safety?.restoreOnStart, true),
    },
    browser: {
      enabled: bool(source.browser?.enabled, true),
      port: int(source.browser?.port, 9222, 1024, 65535),
      profile: str(source.browser?.profile, ''),
      allowRestart: bool(source.browser?.allowRestart, true),
      // On by default: evaluate is how a page that the typed tools cannot
      // express is still reachable. Set it to false to forbid page JavaScript.
      allowEval: bool(source.browser?.allowEval, true),
      timeoutMs: int(source.browser?.timeoutMs, 15000, 1000, 120000),
      settleMs: int(source.browser?.settleMs, 500, 100, 5000),
    },
    snapshot: {
      // Empty means the plugin cache directory, like the ledger and the captures.
      dir: pathOption(source.snapshot?.dir, issues),
      max: int(source.snapshot?.max, 20, 1, 200),
      restoreTimeoutMs: int(source.snapshot?.restoreTimeoutMs, 10000, 1000, 120000),
    },
    devtools: {
      // Off by default: it needs a Firefox started with a debugging server, and
      // a plugin that asked for one on load would fail on every machine.
      enabled: bool(source.devtools?.enabled, true),
      port: int(source.devtools?.port, 6000, 1024, 65535),
      // Starting its own instance is what makes the channel usable without
      // changing how the browser in use was started.
      allowLaunch: bool(source.devtools?.allowLaunch, true),
      allowEval: bool(source.devtools?.allowEval, true),
      profile: str(source.devtools?.profile, ''),
      binary: str(source.devtools?.binary, 'firefox'),
      dir: pathOption(source.devtools?.dir, issues),
      harDir: pathOption(source.devtools?.harDir, issues),
      bodyLimitBytes: int(source.devtools?.bodyLimitBytes, 8388608, 1024, 268435456),
      keepRequests: int(source.devtools?.keepRequests, 500, 1, 10000),
      requestTimeoutMs: int(source.devtools?.requestTimeoutMs, 10000, 200, 120000),
    },
    perf: {
      stateCacheMs: int(source.perf?.stateCacheMs, 150, 0, 5000),
      captureCacheMs: int(source.perf?.captureCacheMs, 200, 0, 5000),
      rssWarnMb: int(source.perf?.rssWarnMb, 120, 32, 4096),
    },
    dryRun: bool(source.dryRun, false),
  }
}

/** Standard Schema entry consumed by Cordis before `apply`. */
export const Config = {
  '~standard': {
    version: 1,
    vendor: 'dsh-hyprland',
    /**
     * @param {unknown} value
     * @returns {{ value: NormalizedConfig } | { issues: Array<{ message: string, path?: Array<string | number> }> }}
     */
    validate(value) {
      const issues = []
      const normalized = normalizeConfig(value, issues)
      return issues.length > 0 ? { issues } : { value: normalized }
    },
  },
}

/** Runtime directory root for Hyprland instances. */
export function resolveRuntimeRoot(config, env = process.env) {
  if (config?.runtimeDir) return config.runtimeDir
  if (env.XDG_RUNTIME_DIR) return env.XDG_RUNTIME_DIR
  const uid = typeof process.getuid === 'function' ? process.getuid() : 1000
  return `/run/user/${uid}`
}

/** Cache directory owned by this plugin. */
export function cacheDir(env = process.env) {
  const cacheRoot = env.XDG_CACHE_HOME || join(homedir(), '.cache')
  return join(cacheRoot, 'dsh-hyprland')
}

/** Directory used for capture files. */
export function captureDir(config, env = process.env) {
  return config?.capture?.dir || join(cacheDir(env), 'captures')
}
