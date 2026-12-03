/**
 * Desktop actions, independent of anyone keybinds.
 *
 * A keybinding is personal: XF86AudioRaiseVolume may call pamixer, wpctl or a
 * script, and another user has none of them. What the action means is universal
 * (raise the volume, next track, brighter screen), so this module implements the
 * meaning against whatever backend the machine actually has: wpctl or pamixer for
 * audio, playerctl for media, brightnessctl for backlights, rfkill for radios,
 * awww for wallpapers, swaync for notifications, Hyprland itself for touchpads,
 * zoom and scratchpads. No keybind is ever required or read.
 * @module dsh-hyprland/desktop/act
 */
import { access, readdir } from "node:fs/promises"
import { constants } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { Code, fail } from "../core/errors.js"
import { dependencyMessage, missingDependencies } from "../core/dependency.js"
import { knownDeviceState, knownDevices, noteDeviceState } from "../core/device-note.js"
import { record } from "../hypr/ledger.js"
import { luaValue } from "../hypr/lua.js"
import { changeAudioVolume, listAudioDevices, setDefaultAudioDevice } from "./audio.js"

/** A device selector, which a caller has to name for the device actions. */
function requireDevice(device) {
  if (typeof device !== "string" || device.trim() === "") {
    fail(Code.INVALID_ARGUMENT, "An audio device selector (id, name or description) is required.")
  }
  return device.trim()
}

/**
 * Sleep for a fixed time, cancellable.
 *
 * A launcher opens, a screenshot is delayed, a window is given time to map: each
 * waits a fixed moment. A plain setTimeout cannot be cancelled, so a caller that
 * aborted kept the whole action alive to the end of its own timeout. An abort is
 * reported as AbortError, which the tool guard turns back into the cancellation
 * the caller asked for instead of a Hyprland failure.
 * @param {number} ms
 * @param {AbortSignal} [signal]
 */
export function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const abortError = () => Object.assign(new Error("The operation was aborted."), { name: "AbortError" })
    if (signal?.aborted) {
      reject(abortError())
      return
    }
    const onAbort = () => {
      clearTimeout(timer)
      reject(abortError())
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    signal?.addEventListener("abort", onAbort, { once: true })
  })
}

/** Run one helper and collect its output. */
export async function run(command, args, { input, env, timeoutMs = 8000 } = {}) {
  const { spawn } = await import("node:child_process")
  return new Promise((resolve) => {
    let child
    try {
      child = spawn(command, args, { env, stdio: ["pipe", "pipe", "pipe"] })
    } catch (error) {
      resolve({ ok: false, code: null, stdout: "", stderr: String(error?.message ?? error) })
      return
    }
    const out = []
    const err = []
    let settled = false
    const finish = (result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }
    const timer = setTimeout(() => {
      child.kill("SIGKILL")
      finish({ ok: false, code: null, stdout: "", stderr: "timed out after " + timeoutMs + "ms" })
    }, timeoutMs)
    child.stdout.on("data", (chunk) => out.push(chunk))
    child.stderr.on("data", (chunk) => err.push(chunk))
    child.on("error", (error) => finish({ ok: false, code: null, stdout: "", stderr: String(error?.message ?? error) }))
    child.on("close", (code) =>
      finish({ ok: code === 0, code, stdout: Buffer.concat(out).toString("utf8"), stderr: Buffer.concat(err).toString("utf8") }),
    )
    child.stdin.end(input)
  })
}

/** Resolve a binary through PATH without spawning a shell. */
export async function which(name, env = process.env) {
  const path = String(env.PATH ?? "/usr/local/bin:/usr/bin:/bin")
  for (const directory of path.split(":")) {
    if (directory === "") continue
    const candidate = join(directory, name)
    try {
      await access(candidate, constants.X_OK)
      return candidate
    } catch {
      continue
    }
  }
  return null
}

/** Read a number out of text, or null. */
export function number(text) {
  const match = String(text).match(/-?[0-9]+(?:[.][0-9]+)?/)
  return match ? Number(match[0]) : null
}

/** Parse "Volume: 0.53" and "[MUTED]" from wpctl output. */
export function parseWpctlVolume(text) {
  const source = String(text)
  const muted = source.toUpperCase().includes("[MUTED]")
  const match = source.match(/Volume:[ ]*([0-9.]+)/)
  const level = match ? Number(match[1]) : null
  return { percent: level === null ? null : Math.round(level * 100), muted }
}

/** Parse pamixer --get-volume / --get-mute output. */
export function parsePamixer(volumeText, muteText) {
  const percent = number(volumeText)
  const muted = String(muteText).trim().toLowerCase() === "true"
  return { percent: percent === null ? null : Math.round(percent), muted }
}

/** Parse one brightnessctl -m line: device,class,current,percent,max. */
export function parseBrightness(text) {
  const line = String(text).trim().split(String.fromCharCode(10))[0] ?? ""
  const fields = line.split(",")
  if (fields.length < 4) return null
  return {
    device: fields[0],
    percent: number(fields[3]),
    current: number(fields[2]),
    max: fields.length > 4 ? number(fields[4]) : null,
  }
}

/** Parse rfkill list output into per-radio blocked flags. */
export function parseRfkill(text) {
  const radios = []
  let current = null
  for (const raw of String(text).split(String.fromCharCode(10))) {
    const line = raw.trim()
    if (line === "") continue
    if (/^[0-9]+:/.test(line)) {
      const parts = line.split(":")
      current = { id: number(parts[0]), name: (parts[1] ?? "").trim(), type: (parts[2] ?? "").trim(), soft: null, hard: null }
      radios.push(current)
      continue
    }
    if (!current) continue
    if (line.startsWith("Soft blocked:")) current.soft = line.endsWith("yes")
    if (line.startsWith("Hard blocked:")) current.hard = line.endsWith("yes")
  }
  return radios
}

/** Parse awww query output into monitor/path pairs. */
export function parseAwww(text) {
  const entries = []
  for (const raw of String(text).split(String.fromCharCode(10))) {
    const line = raw.trim()
    if (line === "") continue
    const monitorMatch = line.match(/([A-Za-z0-9._-]+):[ ]*[0-9]+x[0-9]+/);
    const imageIndex = line.indexOf("image: ")
    if (imageIndex >= 0) {
      entries.push({
        monitor: monitorMatch ? monitorMatch[1] : null,
        path: line.slice(imageIndex + "image: ".length).trim(),
      })
      continue
    }
    const match = line.match(/^([^:]+):[ ]*(.*)$/)
    if (match) entries.push({ monitor: match[1].trim(), path: match[2].trim() })
    else entries.push({ monitor: null, path: line })
  }
  return entries
}

/** Clamp a percentage into 0..100. */
export function clampPercent(value) {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return null
  return Math.max(0, Math.min(100, Math.round(parsed)))
}

/** The actions this plugin implements without any keybinding. */
export const ACTIONS = [
  "capabilities",
  "history",
  "undo",
  // volume-unmute is not volume-mute twice: mute is a tri-state, and a caller
  // that wants the sound back should not have to know the current state.
  "volume-status", "volume-up", "volume-down", "volume-set", "volume-mute", "volume-unmute", "volume-toggle",
  "mic-status", "mic-mute", "mic-unmute",
  "media-status", "play-pause", "media-next", "media-previous", "media-stop",
  "brightness-status", "brightness-up", "brightness-down", "brightness-set",
  "kbd-brightness-status", "kbd-brightness-up", "kbd-brightness-down", "kbd-brightness-set",
  "airplane-status", "airplane-toggle",
  "touchpad-status", "touchpad-toggle", "touchpad-enable", "touchpad-disable",
  "keyboard-layout-status", "keyboard-layout",
  "dismiss-notification",
  "audio-sinks", "audio-sources", "audio-set-default",
  "notify", "notification-status", "notification-panel-toggle", "dnd-toggle",
  "wallpaper-status", "wallpaper-set", "wallpaper-random",
  "color-pick",
  "screenshot",
  "launcher", "launcher-close",
  "zoom-toggle",
  "screen-lock", "suspend", "poweroff", "reboot",
]

/** Report which backends exist, so an action never pretends to work. */
export async function capabilities(env = process.env) {
  const wanted = {
    audio: ["wpctl", "pamixer"],
    media: ["playerctl"],
    brightness: ["brightnessctl"],
    radio: ["rfkill"],
    notifications: ["notify-send", "swaync-client"],
    wallpaper: ["awww", "awww-daemon"],
    launcher: ["rofi", "wofi", "fuzzel"],
    capture: ["grim", "slurp"],
    clipboard: ["wl-copy"],
    screenshot: ["hyprshot"],
    shutdown: ["systemctl"],
  }
  const found = {}
  for (const [group, binaries] of Object.entries(wanted)) {
    const available = []
    for (const binary of binaries) if ((await which(binary, env)) !== null) available.push(binary)
    found[group] = available
  }
  // A machine that lacks a program cannot run the action that needs it, and a
  // reader that only sees "audio: []" has no next step: every missing program
  // is listed with the command that installs it.
  const missing = await missingDependencies(env)
  return {
    backends: found,
    missing,
    // One line a caller can act on without reading the array.
    installHint: missing.length === 0
      ? null
      : missing.map((entry) => entry.name + ' => ' + entry.install).join('; '),
    native: {
      touchpad: true,
      zoom: true,
      scratchpad: true,
      window: true,
      workspace: true,
      layout: true,
      input: true,
      capture: true,
    },
    note: "Actions are implemented against the system backends, so no keybinding is needed or read. hypr_keys only lists what the user config happens to bind.",
  }
}

/** Read the audio state through whichever backend exists. */
export async function volumeStatus(env = process.env, device) {
  // A device the caller names is addressed by its wpctl id: `@DEFAULT_AUDIO_SINK@`
  // is the only target the plain call can reach.
  if (typeof device === "string" && device.trim() !== "") {
    const listed = await listAudioDevices(env, "sink")
    if (listed.available !== true) return { available: false, backend: listed.backend, error: listed.error }
    const wanted = device.trim()
    const match =
      listed.devices.find((entry) => String(entry.id) === wanted) ??
      listed.devices.find((entry) => entry.name === wanted) ??
      listed.devices.find((entry) => entry.description === wanted) ??
      listed.devices.find((entry) => String(entry.name).includes(wanted) || String(entry.description).includes(wanted))
    if (!match) {
      fail(Code.INVALID_ARGUMENT, 'No audio sink matched "' + wanted + '". Available: ' + listed.devices.map((entry) => entry.id + " (" + entry.description + ")").join(", ") + ".")
    }
    return { available: true, backend: listed.backend, id: match.id, name: match.name, description: match.description, percent: match.percent, muted: match.muted }
  }
  if (await which("wpctl", env)) {
    const result = await run("wpctl", ["get-volume", "@DEFAULT_AUDIO_SINK@"], { env })
    if (!result.ok) return { available: false, backend: "wpctl", error: result.stderr.trim().slice(0, 120) }
    return { available: true, backend: "wpctl", ...parseWpctlVolume(result.stdout) }
  }
  if (await which("pamixer", env)) {
    const volume = await run("pamixer", ["--get-volume"], { env })
    const mute = await run("pamixer", ["--get-mute"], { env })
    if (!volume.ok) return { available: false, backend: "pamixer", error: volume.stderr.trim().slice(0, 120) }
    return { available: true, backend: "pamixer", ...parsePamixer(volume.stdout, mute.stdout) }
  }
  return { available: false, backend: null, error: "Neither wpctl nor pamixer is installed." }
}

/** Raise, lower or set the output volume. */
export async function changeVolume(env, { delta, percent, mute, device } = {}) {
  // A named device is changed through the device module: the plain path below
  // can only reach @DEFAULT_AUDIO_SINK@.
  if (typeof device === "string" && device.trim() !== "") {
    return { ...(await changeAudioVolume(env, "sink", device.trim(), { delta, percent, mute })) }
  }
  if (await which("wpctl", env)) {
    // mute is a tri-state: true mutes, false unmutes, and omitting it
    // leaves the mute alone. toggle made mute:true unmute a sink that
    // was already muted, and mute:false fell through to the volume.
    if (mute === true || mute === false) {
      const result = await run("wpctl", ["set-mute", "@DEFAULT_AUDIO_SINK@", mute === true ? "1" : "0"], { env })
      if (!result.ok) fail(Code.HYPRLAND_ACTION_FAILED, "wpctl set-mute failed: " + result.stderr.trim())
    } else if (percent !== undefined) {
      const value = clampPercent(percent)
      if (value === null) fail(Code.INVALID_ARGUMENT, "percent must be a number 0-100.")
      const result = await run("wpctl", ["set-volume", "@DEFAULT_AUDIO_SINK@", String(value / 100)], { env })
      if (!result.ok) fail(Code.HYPRLAND_ACTION_FAILED, "wpctl set-volume failed: " + result.stderr.trim())
    } else {
      // A relative step is resolved against the current level and clamped,
      // like percent: %+200 from 50% reached 250%.
      const current = (await volumeStatus(env)).percent ?? 0
      const step = delta === undefined ? 5 : Number(delta)
      if (!Number.isFinite(step)) fail(Code.INVALID_ARGUMENT, "delta must be a number.")
      const wanted = Math.max(0, Math.min(100, Math.round(current + step)))
      const result = await run("wpctl", ["set-volume", "@DEFAULT_AUDIO_SINK@", String(wanted / 100)], { env })
      if (!result.ok) fail(Code.HYPRLAND_ACTION_FAILED, "wpctl set-volume failed: " + result.stderr.trim())
    }
    return { backend: "wpctl", ...(await volumeStatus(env)) }
  }
  if (await which("pamixer", env)) {
    // pamixer names mute and unmute apart, so the tri-state maps onto
    // --mute and --unmute instead of a toggle that inverts a muted sink.
    // A relative step is resolved and clamped like the wpctl path.
    let args
    if (mute === true) {
      args = ["--mute"]
    } else if (mute === false) {
      args = ["--unmute"]
    } else if (percent !== undefined) {
      const value = clampPercent(percent)
      if (value === null) fail(Code.INVALID_ARGUMENT, "percent must be a number 0-100.")
      args = ["--set-volume", String(value)]
    } else {
      const current = (await volumeStatus(env)).percent ?? 0
      const step = delta === undefined ? 5 : Number(delta)
      if (!Number.isFinite(step)) fail(Code.INVALID_ARGUMENT, "delta must be a number.")
      const wanted = Math.max(0, Math.min(100, Math.round(current + step)))
      args = ["--set-volume", String(wanted)]
    }
    const result = await run("pamixer", args, { env })
    if (!result.ok) fail(Code.HYPRLAND_ACTION_FAILED, "pamixer failed: " + result.stderr.trim())
    return { backend: "pamixer", ...(await volumeStatus(env)) }
  }
  fail(Code.INPUT_UNAVAILABLE, dependencyMessage('wpctl'))
}

/** Mute or unmute the microphone. */
export async function toggleMic(env, device, { mute } = {}) {
  // mute is a tri-state now: true mutes, false unmutes, and omitting it is the
  // flip this function was named for.
  const wanted = mute === true ? "1" : mute === false ? "0" : "toggle"
  if (typeof device === "string" && device.trim() !== "") {
    return { ...(await changeAudioVolume(env, "source", device.trim(), { mute: mute === undefined ? true : mute })) }
  }
  if (await which("wpctl", env)) {
    const result = await run("wpctl", ["set-mute", "@DEFAULT_AUDIO_SOURCE@", wanted], { env })
    if (!result.ok) fail(Code.HYPRLAND_ACTION_FAILED, "wpctl set-mute failed: " + result.stderr.trim())
    const status = await run("wpctl", ["get-volume", "@DEFAULT_AUDIO_SOURCE@"], { env })
    return { backend: "wpctl", available: status.ok, ...parseWpctlVolume(status.stdout) }
  }
  if (await which("pamixer", env)) {
    const result = await run("pamixer", ["--default-source", "--toggle-mute"], { env })
    if (!result.ok) fail(Code.HYPRLAND_ACTION_FAILED, "pamixer failed: " + result.stderr.trim())
    const volume = await run("pamixer", ["--default-source", "--get-volume"], { env })
    const mute = await run("pamixer", ["--default-source", "--get-mute"], { env })
    return { backend: "pamixer", available: true, ...parsePamixer(volume.stdout, mute.stdout) }
  }
  fail(Code.INPUT_UNAVAILABLE, dependencyMessage('wpctl'))
}

/** Read the media player state. */
export async function mediaStatus(env) {
  if (!(await which("playerctl", env))) return { available: false, error: dependencyMessage('playerctl') }
  const status = await run("playerctl", ["status"], { env })
  if (!status.ok) return { available: false, error: status.stderr.trim().slice(0, 120) }
  const value = { available: true, status: status.stdout.trim() }
  if (value.status === "") return value
  const meta = await run("playerctl", ["metadata", "--format", "{{title}}|{{artist}}|{{album}}"], { env })
  if (meta.ok) {
    const [title, artist, album] = meta.stdout.trim().split("|")
    value.title = title || null
    value.artist = artist || null
    value.album = album || null
  }
  return value
}

/** Drive the media player. */
export async function media(env, command) {
  if (!(await which("playerctl", env))) fail(Code.INPUT_UNAVAILABLE, dependencyMessage('playerctl'))
  const result = await run("playerctl", [command], { env })
  if (!result.ok) fail(Code.HYPRLAND_ACTION_FAILED, "playerctl " + command + " failed: " + result.stderr.trim())
  return { command, ...(await mediaStatus(env)) }
}

/** Read a backlight through brightnessctl. */
export async function brightnessStatus(env, device) {
  if (!(await which("brightnessctl", env))) return { available: false, error: dependencyMessage('brightnessctl') }
  const args = device ? ["-d", device, "-m"] : ["-m"]
  const result = await run("brightnessctl", args, { env })
  if (!result.ok) return { available: false, error: result.stderr.trim().slice(0, 120) }
  const parsed = parseBrightness(result.stdout)
  if (!parsed) return { available: false, error: "Unparseable brightnessctl output." }
  return { available: true, device: parsed.device, percent: parsed.percent }
}

/** Change a backlight, in percent or by a step. */
export async function changeBrightness(env, { device, delta, percent } = {}) {
  if (!(await which("brightnessctl", env))) fail(Code.INPUT_UNAVAILABLE, dependencyMessage('brightnessctl'))
  const base = device ? ["-d", device] : []
  const amount =
    percent !== undefined
      ? String(clampPercent(percent)) + "%"
      : String(Math.abs(Number(delta) || 10)) + "%" + (Number(delta) >= 0 ? "+" : "-")
  const result = await run("brightnessctl", [...base, "set", amount], { env })
  if (!result.ok) fail(Code.HYPRLAND_ACTION_FAILED, "brightnessctl failed: " + result.stderr.trim())
  return { ...(await brightnessStatus(env, device)), changed: amount }
}

/** Read the radios through rfkill. */
export async function radioStatus(env) {
  if (!(await which("rfkill", env))) return { available: false, error: dependencyMessage('rfkill') }
  const result = await run("rfkill", ["list"], { env })
  if (!result.ok) return { available: false, error: result.stderr.trim().slice(0, 120) }
  const radios = parseRfkill(result.stdout)
  const wifi = radios.filter((radio) => radio.type.toLowerCase().indexOf("wlan") >= 0 || radio.name.toLowerCase().indexOf("wlan") >= 0 || radio.name.toLowerCase().indexOf("wi-fi") >= 0)
  const airplane = wifi.length > 0 && wifi.every((radio) => radio.soft === true)
  return { available: true, airplane, wifi }
}

/** Switch aeroplane mode by blocking or unblocking Wi-Fi. */
export async function toggleAirplane(env) {
  const status = await radioStatus(env)
  if (status.available !== true) fail(Code.INPUT_UNAVAILABLE, status.error ?? dependencyMessage('rfkill'))
  const result = await run("rfkill", [status.airplane ? "unblock" : "block", "wifi"], { env })
  if (!result.ok) fail(Code.HYPRLAND_ACTION_FAILED, "rfkill failed: " + result.stderr.trim())
  return { ...(await radioStatus(env)), toggled: !status.airplane }
}

/** Find touchpads by device name; Hyprland reports them under mice. */
export async function touchpads(service) {
  const devices = await service.json("j/devices")
  const mice = Array.isArray(devices?.mice) ? devices.mice : []
  const found = mice
    .map((mouse) => String(mouse.name ?? ""))
    .filter((name) => name.toLowerCase().indexOf("touchpad") >= 0 || name.toLowerCase().indexOf("touchpad") >= 0 || name.toLowerCase().indexOf("trackpad") >= 0 || name.toLowerCase().indexOf("touch") >= 0)
  return found
}

/** Touchpad state this plugin applied; Hyprland does not report it back. */

/** Read the touchpad state, from this plugin memory when known. */
export async function touchpadStatus(service) {
  const names = await touchpads(service)
  if (names.length === 0) return { available: false, error: "No touchpad device is attached." }
  const devices = names.map((name) => ({
    name,
    enabled: knownDevices().some((entry) => entry.name === name) ? knownDeviceState(name) : null,
  }))
  const known = devices.filter((device) => device.enabled !== null)
  return {
    available: true,
    devices,
    enabled: known.length === devices.length ? devices.every((device) => device.enabled === true) : null,
    source: known.length === 0 ? "unknown" : "plugin",
    note:
      known.length < devices.length
        ? "Hyprland does not report the per-device enabled flag back, so this shows what this plugin last applied (unknown until then)."
        : undefined,
  }
}

/** Enable or disable every touchpad through Hyprland itself. */

export async function setTouchpad(service, enabled) {
  const names = await touchpads(service)
  if (names.length === 0) fail(Code.INPUT_UNAVAILABLE, "No touchpad device is attached, so there is nothing to toggle.")
  const result = await service.lua(
    names.map((name) => "hl.device({ name = " + JSON.stringify(name) + ", enabled = " + (enabled ? "true" : "false") + " })").join(String.fromCharCode(10)) +
      String.fromCharCode(10) + "return { ok = true }",
    {},
  )
  if (result.ok !== true) fail(Code.HYPRLAND_ACTION_FAILED, result.error ?? "Hyprland refused the device change.")
  const before = names.map((name) => ({ name, enabled: knownDevices().some((entry) => entry.name === name) ? knownDeviceState(name) : null }))
  for (const name of names) noteDeviceState(name, enabled)
  // hl.device() changes the live device only; a restart reloads it from the
  // config, so this undo (and the ledger) mirror what a restart would do.
  record({
    kind: 'device',
    detail: names.join(",") + " enabled=" + enabled,
    // recovery puts back the PREVIOUS state; Hyprland does not report it, so
    // an unknown previous value is recorded as enabled: a touchpad left off is
    // never the sane default (that is how it stayed disabled once)
    state: { type: 'device', changes: before.map((entry) => ({ name: entry.name, enabled: entry.enabled === null ? true : entry.enabled })) },
    undo: async () => {
      for (const entry of before) {
        // Hyprland does not report the per-device flag back, so the previous
        // value is often unknown. Skipping it left the touchpad disabled after
        // a restore, which is exactly what happened here: an unknown previous
        // state is put back as enabled, because off is never the sane default.
        const enabled = entry.enabled === null ? true : entry.enabled === true
        await service.lua(
          "hl.device({ name = " + JSON.stringify(entry.name) + ", enabled = " + (enabled ? "true" : "false") + " }) return { ok = true }",
          {},
        )
        noteDeviceState(entry.name, enabled)
      }
    },
  })
  return { applied: true, enabled, devices: names, note: "The device config was applied through hl.device(); Hyprland keeps this flag per device internally and does not report it back." }
}

/** Send a notification, through Hyprland overlay or notify-send. */
export async function notify(service, { text, title, icon, timeout, command } = {}) {
  const body = String(text ?? command ?? "dsh-hyprland")
  const payload = { text: title ? String(title) + ": " + body : body, timeout: Math.max(500, Number(timeout) || 3000) }
  if (typeof icon === "string" && icon !== "") payload.icon = icon
  const viaHyprland = await service.lua("local n = hl.notification.create(" + luaValue(payload) + ") return { ok = n ~= nil }", {}).catch(() => ({ ok: false }))
  if (viaHyprland?.ok === true) return { sent: true, backend: "hyprland", ...payload }
  if (await which("notify-send")) {
    const args = ["-u", "low", ...(title ? [String(title)] : []), body]
    const result = await run("notify-send", args, { env: service.env })
    if (!result.ok) fail(Code.HYPRLAND_ACTION_FAILED, "notify-send failed: " + result.stderr.trim())
    return { sent: true, backend: "notify-send", title: title ?? null, text: body }
  }
  fail(Code.INPUT_UNAVAILABLE, "Neither the Hyprland notification overlay nor notify-send is available.")
}

/** Read the swaync panel state. */
export async function notificationStatus(env) {
  if (!(await which("swaync-client", env))) return { available: false, error: dependencyMessage('swaync-client') }
  const dnd = await run("swaync-client", ["-D"], { env })
  const inhibited = await run("swaync-client", ["-I"], { env })
  const layers = await run("pgrep", ["-x", "swaync"], { env }).catch(() => ({ ok: false }))
  return {
    available: true,
    dnd: dnd.ok ? dnd.stdout.trim() : null,
    inhibited: inhibited.ok ? inhibited.stdout.trim() : null,
    running: layers.ok === true,
  }
}

/** Toggle the notification panel (swaync). */
export async function toggleNotificationPanel(env) {
  if (!(await which("swaync-client", env))) fail(Code.INPUT_UNAVAILABLE, dependencyMessage('swaync-client'))
  const result = await run("swaync-client", ["-t", "-sw"], { env })
  if (!result.ok) fail(Code.HYPRLAND_ACTION_FAILED, "swaync-client failed: " + result.stderr.trim())
  return { toggled: true }
}

/** Toggle do-not-disturb. */
export async function toggleDnd(env) {
  if (!(await which("swaync-client", env))) fail(Code.INPUT_UNAVAILABLE, dependencyMessage('swaync-client'))
  const result = await run("swaync-client", ["-d", "-sw"], { env })
  if (!result.ok) fail(Code.HYPRLAND_ACTION_FAILED, "swaync-client failed: " + result.stderr.trim())
  return { dnd: result.stdout.trim() }
}

/** Read the current wallpaper from awww. */
export async function wallpaperStatus(env) {
  if (!(await which("awww", env))) return { available: false, error: dependencyMessage('awww') }
  const result = await run("awww", ["query"], { env })
  if (!result.ok) return { available: false, error: result.stderr.trim().slice(0, 120) }
  return { available: true, wallpapers: parseAwww(result.stdout) }
}

/** Set a wallpaper through awww, with its transition. */
export async function setWallpaper(env, path) {
  if (!(await which("awww", env))) fail(Code.INPUT_UNAVAILABLE, dependencyMessage('awww'))
  const result = await run(
    "awww",
    ["img", path, "--transition-fps", "60", "--transition-type", "any", "--transition-duration", "2"],
    { env, timeoutMs: 15000 },
  )
  if (!result.ok) fail(Code.HYPRLAND_ACTION_FAILED, "awww could not set " + path + ": " + result.stderr.trim())
  return { set: path }
}

/** Choose a random image from a directory of wallpapers. */
export async function randomWallpaper(env, directory) {
  const dir = String(directory ?? join(homedir(), "Pictures", "wallpapers"))
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch (error) {
    fail(Code.INVALID_ARGUMENT, "Cannot read " + dir + ": " + String(error?.message ?? error))
  }
  const images = entries
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .filter((name) => {
      const lower = name.toLowerCase()
      return lower.endsWith(".png") || lower.endsWith(".jpg") || lower.endsWith(".jpeg") || lower.endsWith(".gif") || lower.endsWith(".webp")
    })
  if (images.length === 0) fail(Code.INVALID_ARGUMENT, "No image found in " + dir + ".")
  const chosen = join(dir, images[Math.floor(Math.random() * images.length)])
  await setWallpaper(env, chosen)
  return { set: chosen, candidates: images.length }
}

/** Pick the colour under the pointer and copy it. */
export async function colorPick(service, options = {}) {
  const { samplePixel } = await import("./pixel.js")
  const { writeClipboard, waylandEnv } = await import("../hypr/text.js")
  const cursor = await service.cursorPos({ signal: options.signal })
  if (!cursor) fail(Code.INPUT_UNAVAILABLE, "The cursor position is unavailable.")
  const colour = await samplePixel(service, {
    x: Math.round(cursor.x),
    y: Math.round(cursor.y),
    w: Number(options.sample) > 1 ? Number(options.sample) : undefined,
    signal: options.signal,
  })
  const written = await writeClipboard(colour.hex, waylandEnv(service.env))
  const copied = written.ok === true
  if (options.notify !== false) {
    await notify(service, { text: colour.hex + (copied ? " copied" : ""), timeout: 2000 }).catch(() => null)
  }
  return { hex: colour.hex, rgb: colour.rgb, at: { x: Math.round(cursor.x), y: Math.round(cursor.y) }, copied }
}

/** Capture the screen into the clipboard, and optionally a file. */
export async function screenshot(service, options = {}) {
  const { capture } = await import("./capture.js")
  const { resolveWaylandSocket } = await import("../hypr/instance.js")
  const { writeClipboard, waylandEnv } = await import("../hypr/text.js")
  const mode = String(options.mode ?? "full")
  const destination = String(options.destination ?? "clipboard")
  const delaySeconds = Math.max(0, Math.min(30, Number(options.delay) || 0))
  if (delaySeconds > 0) await sleep(delaySeconds * 1000, options.signal)
  const waylandSocket = await resolveWaylandSocket(service.config, service.env)
  let region = null
  if (mode === "region" || mode === "active") {
    if (mode === "region") {
      if (!(await which("slurp", service.env))) fail(Code.INPUT_UNAVAILABLE, dependencyMessage('slurp'))
      const chosen = await run("slurp", [], { env: service.env, timeoutMs: 60000 })
      if (!chosen.ok || chosen.stdout.trim() === "") fail(Code.CAPTURE_FAILED, "No region was selected.")
      const box = chosen.stdout.trim().match(/^([0-9]+),([0-9]+)[ ]+([0-9]+)x([0-9]+)$/)
      if (!box) fail(Code.CAPTURE_FAILED, "slurp returned an unreadable geometry: " + chosen.stdout.trim())
      region = { x: Number(box[1]), y: Number(box[2]), w: Number(box[3]), h: Number(box[4]) }
    } else {
      const window = await service.activeWindow({ signal: options.signal })
      if (!window) fail(Code.WINDOW_NOT_FOUND, "There is no active window to capture.")
      region = { x: window.at.x, y: window.at.y, w: window.size.w, h: window.size.h }
    }
  }
  const shot = await capture({
    waylandSocket,
    env: service.env,
    region,
    scale: mode === "region" ? 1 : 1,
    format: "png",
    timeoutMs: service.config.timeouts.capture,
    signal: options.signal,
  })
  const value = { mode, bytes: shot.data.length, width: shot.width, height: shot.height, region }
  if (destination === "clipboard" || destination === "both") {
    const copied = await writeClipboard(shot.data, waylandEnv(service.env), 8000)
    value.copied = copied.ok === true
  }
  if (destination === "file" || destination === "both") {
    if (typeof options.path === "string" && options.path !== "") {
      // A caller that names a path gets that file: the argument used to be
      // dropped and the image went to the plugin cache, so the file the caller
      // asked for was never written.
      const { writeFile, mkdir } = await import("node:fs/promises")
      const { dirname, resolve } = await import("node:path")
      const target = resolve(String(options.path))
      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, shot.data, { mode: 0o600 })
      value.path = target
    } else {
      const { saveCapture } = await import("./capture.js")
      const { captureDir } = await import("../core/config.js")
      value.path = await saveCapture(captureDir(service.config, service.env), { data: shot.data, format: "png" })
    }
  }
  if (options.notify !== false) await notify(service, { text: "Screenshot taken", timeout: 1800 }).catch(() => null)
  return value
}

/** The launcher layer names this project knows how to drive. */
export const LAUNCHER_NAMES = ["rofi", "wofi", "fuzzel", "anyrun", "vicinae"]

/** Find the running launcher process and its layer. */
export async function findLauncher(service, timeoutMs = 6000, options = {}) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const layers = await service.layers({ signal: options.signal }).catch(() => ({}))
    for (const [monitor, info] of Object.entries(layers ?? {})) {
      for (const [level, items] of Object.entries(info?.levels ?? {})) {
        for (const item of items ?? []) {
          const namespace = String(item.namespace ?? "").toLowerCase()
          if (LAUNCHER_NAMES.includes(namespace)) return { namespace, monitor, level, ...item }
        }
      }
    }
    await sleep(120, options.signal)
  }
  return null
}

/** Open a launcher, optionally filter it and confirm one entry. */
export async function launcher(service, options = {}) {
  const mode = String(options.mode ?? "drun")
  const query = typeof options.query === "string" ? options.query : null
  const close = options.close === true
  const binary = (await which("rofi", service.env)) ?? (await which("wofi", service.env)) ?? (await which("fuzzel", service.env))
  if (!binary) fail(Code.INPUT_UNAVAILABLE, "No launcher is installed (looked for rofi, wofi and fuzzel).")
  const existing = await findLauncher(service, 200, options)
  if (existing) {
    const killed = await run("pkill", ["-x", existing.namespace], { env: service.env })
    if (close !== true) return { closed: killed.ok === true, closedExisting: true, launcher: existing.namespace }
  }
  if (close === true) return { closed: existing !== null }
  const { spawn } = await import("node:child_process")
  const args = binary.endsWith("rofi") ? ["-show", mode] : ["--show", mode]
  const child = spawn(binary, args, { env: service.env, stdio: ["pipe", "pipe", "pipe"], detached: true })
  let output = ""
  child.stdout.on("data", (chunk) => (output += chunk.toString()))
  child.stdin.end()
  child.unref()
  const layer = await findLauncher(service, 8000, options)
  if (!layer) fail(Code.CAPTURE_FAILED, "The launcher did not open a layer surface.")
  const value = { opened: true, launcher: layer.namespace, mode, layer: { monitor: layer.monitor, x: layer.x, y: layer.y, w: layer.w, h: layer.h } }
  if (query !== null && query !== "") {
    const { typeText, pressKeys } = await import("../hypr/text.js")
    await sleep(260, options.signal)
    const typed = await typeText(service, query, { method: "keys" }, { signal: options.signal })
    await sleep(300, options.signal)
    const confirmed = options.pick === true
    if (confirmed) {
      const before = await snapshotWindows(service, options)
      const key = await pressKeys(service.client, "Return", "tap", undefined, {})
      const deadline = Date.now() + 4000
      let stillOpen = null
      while (Date.now() < deadline) {
        stillOpen = await findLauncher(service, 100, options)
        if (!stillOpen) break
        await sleep(120, options.signal)
      }
      value.selection = output.trim() || null
      value.closed = true
      value.accepted = key.ok === true && stillOpen === null
      // Return on a launcher proves nothing: when the filter matched nothing,
      // rofi runs whatever happens to be highlighted; and an entry whose program
      // opens no window (a daemon, a tray icon, an app already running) leaves
      // the desktop unchanged. Both look identical from here, so report what was
      // observed instead of claiming the entry ran.
      const appeared = await waitForNewWindow(service, before, options.waitMs ?? 4000, options)
      value.launched = appeared !== null
      if (appeared) value.window = appeared
      else {
        value.note =
          (stillOpen
            ? "The launcher is still open after Return: the filter matched nothing, so the entry was not run. "
            : "The launcher closed but no new window appeared: the entry may open no window, or may already have been running. ") +
          "Verify with hypr_state or hypr_read instead of trusting the filter."
      }
    } else {
      value.typed = typed.typed ?? query.length
    }
  }
  return value
}

/** The windows that exist right now. */
async function snapshotWindows(service, options = {}) {
  return service.windows({ signal: options.signal }).catch(() => [])
}

/** Wait for a window that was not in the snapshot; null on timeout. */
async function waitForNewWindow(service, before, timeoutMs = 4000, options = {}) {
  const known = new Set((before ?? []).map((window) => window.address))
  const deadline = Date.now() + Math.max(200, timeoutMs)
  while (Date.now() < deadline) {
    const windows = await snapshotWindows(service, options)
    const fresh = (windows ?? []).find((window) => !known.has(window.address))
    if (fresh) return fresh
    await sleep(150, options.signal)
  }
  return null
}
const ZOOMED = new Map()

/** Toggle a centred, 80% floating zoom of the focused window. */
export async function zoomToggle(service, options = {}) {
  const window = await service.activeWindow({ signal: options.signal })
  if (!window) fail(Code.WINDOW_NOT_FOUND, "There is no focused window to zoom.")
  const key = String(window.address ?? "")
  if (key === "") fail(Code.WINDOW_NOT_FOUND, "The focused window has no address.")
  const selector = "address:" + key
  const saved = ZOOMED.get(key)
  const dispatch = async (expression) => {
    const result = await service.dispatchExpression(expression, { signal: options.signal })
    if (result.ok !== true) fail(Code.HYPRLAND_ACTION_FAILED, result.error ?? "The zoom step was rejected.")
    return result
  }
  if (saved) {
    if (saved.floating === false) await dispatch("hl.dsp.window.float(" + luaValue({ window: selector, action: "disable" }) + ")")
    await dispatch("hl.dsp.window.resize(" + luaValue({ window: selector, x: saved.w, y: saved.h, relative: false }) + ")")
    if (saved.floating === true) {
      await dispatch("hl.dsp.window.move(" + luaValue({ window: selector, x: saved.x, y: saved.y, relative: false }) + ")")
    }
    ZOOMED.delete(key)
    return { zoomed: false, restored: saved, window: { class: window.class, address: key } }
  }
  const { monitors } = await service.monitors({ signal: options.signal })
  const monitor =
    monitors.find((entry) => {
      const box = entry.box ?? { x: 0, y: 0, w: 0, h: 0 }
      return window.at.x >= box.x && window.at.y >= box.y && window.at.x < box.x + box.w && window.at.y < box.y + box.h
    }) ?? monitors[0]
  if (!monitor) fail(Code.INVALID_ARGUMENT, "No monitor was found for the window.")
  const box = monitor.box
  const width = Math.round(box.w * 0.8)
  const height = Math.round(box.h * 0.8)
  const x = Math.round(box.x + (box.w - width) / 2)
  const y = Math.round(box.y + (box.h - height) / 2)
  ZOOMED.set(key, { x: window.at.x, y: window.at.y, w: window.size.w, h: window.size.h, floating: window.floating === true })
  if (window.floating !== true) await dispatch("hl.dsp.window.float(" + luaValue({ window: selector, action: "enable" }) + ")")
  await dispatch("hl.dsp.window.resize(" + luaValue({ window: selector, x: width, y: height, relative: false }) + ")")
  await dispatch("hl.dsp.window.move(" + luaValue({ window: selector, x, y, relative: false }) + ")")
  const after = await service.findWindow(selector).catch(() => null)
  return {
    zoomed: true,
    geometry: { x, y, w: width, h: height },
    window: { class: window.class, address: key },
    actual: after ? { at: after.at, size: after.size, floating: after.floating } : null,
  }
}

/** Lock, suspend, power off or reboot, behind the safety switches. */
export async function power(service, action, options = {}) {
  const env = service.env
  if (action === "screen-lock") {
    const { lockSession } = await import("./shell.js")
    return { ...(await lockSession(service, { grace: options.grace }, options)), locked: true }
  }
  const commands = {
    suspend: ["systemctl", ["suspend"]],
    poweroff: ["systemctl", ["poweroff"]],
    reboot: ["systemctl", ["reboot"]],
  }
  const command = commands[action]
  if (!command) fail(Code.INVALID_ARGUMENT, "Unknown power action " + action + ".")
  if (service.config.safety.allowPower !== true) {
    fail(Code.BLOCKED, "Refusing to " + action + ": set safety.allowPower to permit it.")
  }
  const child = (await import("node:child_process")).spawn(command[0], command[1], { env, stdio: "ignore", detached: true })
  child.unref()
  return { requested: action }
}

/**
 * Run one desktop action against the backend that exists on this machine.
 * @param {any} service
 * @param {string} action
 * @param {Record<string, any>} [options]
 * @param {{ signal?: AbortSignal }} [exec]
 */
export async function act(service, action, options = {}, exec = {}) {
  const env = service.env ?? process.env
  const step = Number(options.step) || 5
  const brightnessStep = Number(options.step) || 10
  const name = String(action ?? "")
  if (name === "capabilities") return capabilities(env)
  if (name === "history") {
    const log = service.actionLog
    if (!log) return { count: 0, total: 0, entries: [], note: "the action log is only kept by the running plugin" }
    return { ...log.history({
      limit: options.limit,
      action: options.only,
      status: options.status,
      seq: options.seq,
      sinceSeq: options.sinceSeq,
      snapshot: options.snapshot !== false,
    }), undoable: log.undoableCount }
  }
  if (name === "undo") {
    const log = service.actionLog
    if (!log) fail(Code.INTERNAL, "The action log is not available, so nothing can be undone.")
    return log.undo({ dryRun: options.dry === true })
  }
  // Hyprland owns the keyboard layout: switchxkblayout is the only way to
  // change it, and the layout a keyboard reports is the only way to read it
  // back. Reading devices through the compositor keeps this action free of any
  // xkb tool.
  if (name === "keyboard-layout-status") {
    const devices = await service.devices({ signal: exec.signal }).catch(() => ({}))
    const keyboards = (devices.keyboards ?? []).map((keyboard) => ({
      name: keyboard.name,
      layout: keyboard.layout ?? null,
      activeLayout: keyboard.active_layout ?? null,
      activeIndex: Number(keyboard.active_layout_index) || 0,
      layouts: keyboard.layout_names ?? null,
    }))
    return { count: keyboards.length, keyboards }
  }
  if (name === "keyboard-layout") {
    const devices = await service.devices({ signal: exec.signal }).catch(() => ({}))
    const keyboards = devices.keyboards ?? []
    if (keyboards.length === 0) fail(Code.NOT_SUPPORTED, "Hyprland reports no keyboard, so there is no layout to switch.")
    // The device is picked by its name; without one the first keyboard is used,
    // because a layout switch has to name a device at all.
    const wanted = typeof options.device === "string" && options.device !== "" ? options.device : keyboards[0].name
    const keyboard = keyboards.find((item) => item.name === wanted)
    if (!keyboard) {
      fail(Code.INVALID_ARGUMENT, "No keyboard named " + wanted + ". Use: " + keyboards.map((item) => item.name).join(", ") + ".")
    }
    const target = options.layout === undefined || options.layout === "" ? "next" : String(options.layout)
    const reply = await service.request("switchxkblayout " + wanted + " " + target, { signal: exec.signal, allowUnknown: true })
    const after = await service.devices({ signal: exec.signal }).catch(() => ({}))
    const now = (after.keyboards ?? []).find((item) => item.name === wanted) ?? {}
    return {
      applied: "keyboard-layout",
      device: wanted,
      requested: target,
      layout: now.layout ?? null,
      activeLayout: now.active_layout ?? null,
      activeIndex: Number(now.active_layout_index) || 0,
      reply: String(reply ?? "").trim(),
    }
  }
  if (name === "dismiss-notification") {
    // dismissnotify takes an optional count: no argument dismisses every
    // notification, a number dismisses that many of the newest.
    const amount = options.amount === undefined ? "" : " " + Math.max(1, Number(options.amount) || 1)
    const reply = await service.request("dismissnotify" + amount, { signal: exec.signal, allowUnknown: true })
    return { applied: "dismiss-notification", dismissed: options.amount === undefined ? "all" : Number(options.amount) || 1, reply: String(reply ?? "").trim() }
  }
  // The audio *devices*, not just the default one: a machine with a headset
  // and an HDMI output can only reach the headset by naming it.
  if (name === "audio-sinks" || name === "audio-sources") {
    const kind = name === "audio-sinks" ? "sink" : "source"
    const listed = await listAudioDevices(env, kind)
    if (listed.available !== true) fail(Code.INPUT_UNAVAILABLE, listed.error ?? "No audio backend is installed.")
    return { kind, backend: listed.backend, count: listed.count, [kind + "s"]: listed.devices }
  }
  if (name === "audio-set-default") {
    const kind = options.kind === "source" ? "source" : "sink"
    return setDefaultAudioDevice(env, kind, requireDevice(options.device))
  }
  if (name === "volume-status") return volumeStatus(env, options.device)
  if (name === "volume-up") return changeVolume(env, { delta: step })
  if (name === "volume-down") return changeVolume(env, { delta: -step })
  if (name === "volume-set") return changeVolume(env, { percent: options.percent })
  if (name === "volume-mute") return changeVolume(env, { mute: true })
  if (name === "volume-unmute") return changeVolume(env, { mute: false })
  // toggle is the explicit "flip it" the old volume-mute implied, so a caller
  // that wants a flip still has a name for it.
  if (name === "volume-toggle") {
    const status = await volumeStatus(env, options.device)
    if (status.available === false) fail(Code.INPUT_UNAVAILABLE, status.error ?? dependencyMessage('wpctl'))
    return changeVolume(env, { mute: status.muted !== true, device: options.device })
  }
  if (name === "mic-mute") return toggleMic(env)
  // mic-unmute is not mic-mute twice: the tri-state is what lets a caller
  // ask for the sound back without knowing the current state.
  if (name === "mic-unmute") return toggleMic(env, undefined, { mute: false })
  if (name === "mic-status") {
    if (await which("wpctl", env)) {
      const result = await run("wpctl", ["get-volume", "@DEFAULT_AUDIO_SOURCE@"], { env })
      return { backend: "wpctl", available: result.ok, ...parseWpctlVolume(result.stdout) }
    }
    if (await which("pamixer", env)) {
      const volume = await run("pamixer", ["--default-source", "--get-volume"], { env })
      const mute = await run("pamixer", ["--default-source", "--get-mute"], { env })
      return { backend: "pamixer", available: true, ...parsePamixer(volume.stdout, mute.stdout) }
    }
    return { available: false, error: "Neither wpctl nor pamixer is installed." }
  }
  if (name === "media-status") return mediaStatus(env)
  if (name === "play-pause") return media(env, "play-pause")
  if (name === "media-next") return media(env, "next")
  if (name === "media-previous") return media(env, "previous")
  if (name === "media-stop") return media(env, "stop")
  if (name === "brightness-status") return brightnessStatus(env)
  if (name === "brightness-up") return changeBrightness(env, { delta: brightnessStep })
  if (name === "brightness-down") return changeBrightness(env, { delta: -brightnessStep })
  if (name === "brightness-set") return changeBrightness(env, { percent: options.percent })
  if (name === "kbd-brightness-status") return brightnessStatus(env, "*::kbd_backlight")
  if (name === "kbd-brightness-up") return changeBrightness(env, { device: "*::kbd_backlight", delta: brightnessStep })
  if (name === "kbd-brightness-down") return changeBrightness(env, { device: "*::kbd_backlight", delta: -brightnessStep })
  if (name === "kbd-brightness-set") return changeBrightness(env, { device: "*::kbd_backlight", percent: options.percent })
  if (name === "airplane-status") return radioStatus(env)
  if (name === "airplane-toggle") return toggleAirplane(env)
  if (name === "touchpad-status") return touchpadStatus(service)
  if (name === "touchpad-toggle") {
    const status = await touchpadStatus(service)
    if (status.available !== true) fail(Code.INPUT_UNAVAILABLE, status.error ?? "No touchpad is attached.")
    const next = status.enabled === null ? false : status.enabled !== true
    return setTouchpad(service, next)
  }
  if (name === "touchpad-enable") return setTouchpad(service, true)
  if (name === "touchpad-disable") return setTouchpad(service, false)
  if (name === "notify") return notify(service, { text: options.text, title: options.title, icon: options.icon, timeout: options.timeout })
  if (name === "notification-status") return notificationStatus(env)
  if (name === "notification-panel-toggle") return toggleNotificationPanel(env)
  if (name === "dnd-toggle") return toggleDnd(env)
  if (name === "wallpaper-status") return wallpaperStatus(env)
  if (name === "wallpaper-set") {
    const path = String(options.path ?? "")
    if (path === "") fail(Code.INVALID_ARGUMENT, "wallpaper-set needs an absolute path.")
    return { ...(await setWallpaper(env, path)), ...(await wallpaperStatus(env).catch(() => ({}))) }
  }
  if (name === "wallpaper-random") return randomWallpaper(env, options.path)
  if (name === "color-pick") return colorPick(service, { ...options, signal: exec.signal })
  if (name === "screenshot") return screenshot(service, { ...options, signal: exec.signal })
  if (name === "launcher") return launcher(service, { mode: options.launcher ?? options.mode, query: options.query, pick: options.pick })
  if (name === "launcher-close") return launcher(service, { close: true })
  if (name === "zoom-toggle") return zoomToggle(service, { signal: exec.signal })
  if (name === "screen-lock" || name === "suspend" || name === "poweroff" || name === "reboot") {
    return power(service, name, options)
  }
  fail(Code.INVALID_ARGUMENT, "Unknown action " + name + ".")
}
