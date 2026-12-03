/**
 * Audio devices, independent of anyone keybinds.
 *
 * The default sink is not the only one: a machine with an internal card, a USB
 * headset and an HDMI output has four, and a caller that can only reach
 * `@DEFAULT_AUDIO_SINK@` cannot route a call to the headset. This module lists
 * them, switches the default, and changes one device by name.
 *
 * Backends: wpctl first, pactl second, the same shape as the volume actions.
 * @module dsh-hyprland/desktop/audio
 */
import { Code, fail } from "../core/errors.js"
import { run, which } from "./act.js"

/** Parse one "wpctl list audio sinks|sources" line: id, name, class, [*]. */
export function parseWpctlList(text) {
  const devices = []
  for (const line of String(text ?? "").split(String.fromCharCode(10))) {
    const fields = line.trim().split(String.fromCharCode(9))
    if (fields.length < 3) continue
    const id = Number(fields[0])
    if (!Number.isInteger(id) || id <= 0) continue
    devices.push({
      id,
      name: fields[1],
      class: fields[2],
      // The asterisk marks the default, which is the only way "list" reports it.
      default: fields.slice(3).some((field) => field.trim() === "*"),
    })
  }
  return devices
}

/** Parse "node.description = "..."" and "device.description = ".."" from inspect. */
export function parseWpctlInspect(text) {
  const value = {}
  for (const line of String(text ?? "").split(String.fromCharCode(10))) {
    // wpctl marks every line it prints with "* ", so a strict head rejected
    // them all and every device came back without a description.
    const match = /^\s*\*?\s*([a-z0-9.]+)\s*=\s*"(.*)"\s*$/.exec(line)
    if (!match) continue
    value[match[1]] = match[2]
  }
  // node.description is the human name; device.description is the card it
  // belongs to, which is a worse label for an output.
  const description = value["node.description"] ?? value["device.description"] ?? null
  return { description, properties: value }
}

/** Parse "wpctl get-volume <id>": "Volume: 0.53 [MUTED]". */
export function parseWpctlVolumeLine(text) {
  const source = String(text ?? "")
  const muted = source.toUpperCase().includes("[MUTED]")
  const match = /Volume:\s*([0-9.]+)/.exec(source)
  const level = match ? Number(match[1]) : null
  return { percent: level === null ? null : Math.round(level * 100), muted }
}

/** Parse "pactl list short sinks": id, name, driver, spec, state. */
export function parsePactlShort(text, kind) {
  const devices = []
  for (const line of String(text ?? "").split(String.fromCharCode(10))) {
    const fields = line.trim().split(String.fromCharCode(9))
    if (fields.length < 2) continue
    const index = Number(fields[0])
    if (!Number.isInteger(index) || index < 0) continue
    devices.push({ id: index, name: fields[1], class: "audio/" + (kind === "source" ? "source" : "sink"), default: false })
  }
  return devices
}

/** Parse "pactl list sinks" blocks for Description and Volume. */
export function parsePactlDetail(text) {
  const value = new Map()
  let index = null
  for (const line of String(text ?? "").split(String.fromCharCode(10))) {
    const head = /^Sink #(\d+)$/.exec(line) ?? /^Source #(\d+)$/.exec(line)
    if (head) {
      index = Number(head[1])
      value.set(index, {})
      continue
    }
    if (index === null) continue
    const entry = value.get(index)
    const description = /^\s*Description:\s*(.*)$/.exec(line)
    if (description) entry.description = description[1].trim()
    const volume = /^\s*Volume:.*?(\d+)%/.exec(line)
    if (volume && entry.percent === undefined) entry.percent = Number(volume[1])
    const mute = /^\s*Mute:\s*(yes|no)$/.exec(line)
    if (mute) entry.muted = mute[1] === "yes"
  }
  return value
}

/**
 * The default device pactl reports, or null when it does not say.
 *
 * pactl prints the default apart from the list: get-default-sink names the
 * node, and list contains no marker at all.
 */
async function pactlDefaultName(run, env, kind, timeoutMs) {
  const command = kind === "source" ? "get-default-source" : "get-default-sink"
  const result = await run("pactl", [command], { env, timeoutMs })
  if (!result.ok) return null
  const name = String(result.stdout ?? "").trim()
  return name === "" ? null : name
}

/** Which audio backend exists, with pactl second. */
export async function audioBackend(env = process.env) {
  if (await which("wpctl", env)) return "wpctl"
  if (await which("pactl", env)) return "pactl"
  return null
}

/**
 * Every output or input device this machine has.
 *
 * wpctl lists id, name and the default marker in one call; the volume, the mute
 * flag and the human description need two more per device (get-volume, inspect),
 * which run in parallel so a machine with six devices is one round trip.
 * @param {Record<string,string>} env
 * @param {"sink"|"source"} kind
 */
export async function listAudioDevices(env, kind, options = {}) {
  const backend = await audioBackend(env)
  if (backend === null) {
    return { available: false, backend: null, error: "Neither wpctl nor pactl is installed." }
  }
  const timeoutMs = options.timeoutMs ?? 4000
  if (backend === "wpctl") {
    const list = await run("wpctl", ["list", "audio", kind === "source" ? "sources" : "sinks"], { env, timeoutMs })
    if (!list.ok) return { available: false, backend, error: list.stderr.trim().slice(0, 160) }
    const devices = parseWpctlList(list.stdout)
    const details = await Promise.all(
      devices.map(async (device) => {
        const [volume, inspect] = await Promise.all([
          run("wpctl", ["get-volume", String(device.id)], { env, timeoutMs }).catch(() => ({ ok: false, stdout: "" })),
          run("wpctl", ["inspect", String(device.id)], { env, timeoutMs }).catch(() => ({ ok: false, stdout: "" })),
        ])
        const level = volume.ok ? parseWpctlVolumeLine(volume.stdout) : { percent: null, muted: null }
        // A description that cannot be read falls back to the node name: an
        // unlabelled device is still usable, so this never fails the list.
        const description = inspect.ok ? parseWpctlInspect(inspect.stdout).description : null
        return { ...device, description: description ?? device.name, ...level }
      }),
    )
    // The enriched list, not the bare parse: returning `devices` dropped the
    // description, the level and the mute flag that were just read.
    return { available: true, backend, count: details.length, devices: details }
  }
  const short = await run("pactl", ["list", "short", kind === "source" ? "sources" : "sinks"], { env, timeoutMs })
  // pactl names the default apart from the list, so every device came back
  // as not default and a caller could not tell which one was in use.
  const defaultName = await pactlDefaultName(run, env, kind, timeoutMs)
  if (!short.ok) return { available: false, backend, error: short.stderr.trim().slice(0, 160) }
  const detail = await run("pactl", ["list", kind === "source" ? "sources" : "sinks"], { env, timeoutMs })
  const described = detail.ok ? parsePactlDetail(detail.stdout) : new Map()
  const devices = parsePactlShort(short.stdout, kind).map((device) => {
    const entry = described.get(device.id) ?? {}
    return {
      ...device,
      description: entry.description ?? device.name,
      percent: entry.percent ?? null,
      muted: entry.muted ?? null,
      default: defaultName !== null && device.name === defaultName,
    }
  })
  return { available: true, backend, count: devices.length, devices }
}

/**
 * Resolve one device selector to a device.
 *
 * Matching order is the same as the window selector, because a caller that has
 * just read "57" or "alsa_output.pci-…" should be able to pass either: an exact
 * id, an exact node name, an exact description, then a case-insensitive
 * substring of the two. Two matches are an error with the candidates, never a
 * guess at the first one.
 */
export function resolveAudioDevice(devices, selector) {
  const wanted = String(selector ?? "").trim()
  if (wanted === "") fail(Code.INVALID_ARGUMENT, "An audio device selector is required (id, name or description).")
  const exactId = devices.filter((device) => String(device.id) === wanted)
  if (exactId.length === 1) return exactId[0]
  const byName = devices.filter((device) => device.name === wanted)
  if (byName.length === 1) return byName[0]
  const byDescription = devices.filter((device) => device.description === wanted)
  if (byDescription.length === 1) return byDescription[0]
  const lower = wanted.toLowerCase()
  const partial = devices.filter(
    (device) =>
      String(device.name).toLowerCase().includes(lower) || String(device.description ?? "").toLowerCase().includes(lower),
  )
  if (partial.length === 1) return partial[0]
  const describe = (device) => device.id + " (" + String(device.description ?? device.name) + ")"
  if (partial.length > 1) {
    fail(
      Code.INVALID_ARGUMENT,
      'The device selector "' + wanted + '" matches ' + partial.length + " devices: " + partial.map(describe).join(", ") + ". Pass an id.",
    )
  }
  const available = devices.map(describe).join(", ")
  fail(
    Code.INVALID_ARGUMENT,
    'No audio device matched "' + wanted + '". Available: ' + (available === "" ? "none" : available) + ".",
  )
}

/** Switch the default output or input. */
export async function setDefaultAudioDevice(env, kind, selector) {
  const kindName = kind === "source" ? "source" : "sink"
  const listed = await listAudioDevices(env, kindName)
  if (listed.available !== true) fail(Code.INPUT_UNAVAILABLE, listed.error ?? "No audio backend is installed.")
  const device = resolveAudioDevice(listed.devices, selector)
  if (listed.backend === "wpctl") {
    const result = await run("wpctl", ["set-default", String(device.id)], { env })
    if (!result.ok) fail(Code.HYPRLAND_ACTION_FAILED, "wpctl set-default failed: " + result.stderr.trim().slice(0, 160))
    return { backend: listed.backend, id: device.id, name: device.name, description: device.description }
  }
  const command = kindName === "source" ? "set-default-source" : "set-default-sink"
  const result = await run("pactl", [command, String(device.id)], { env })
  if (!result.ok) fail(Code.HYPRLAND_ACTION_FAILED, "pactl " + command + " failed: " + result.stderr.trim().slice(0, 160))
  return { backend: listed.backend, id: device.id, name: device.name, description: device.description }
}

/** Read one device, or the default one when no selector is given. */
export async function audioStatus(env, kind, selector) {
  const kindName = kind === "source" ? "source" : "sink"
  const listed = await listAudioDevices(env, kindName)
  if (listed.available !== true) return { available: false, error: listed.error }
  if (selector === undefined || String(selector).trim() === "") {
    const fallback = listed.devices.find((device) => device.default === true) ?? listed.devices[0]
    if (!fallback) return { available: false, backend: listed.backend, error: "No audio " + kindName + " is attached." }
    return { available: true, backend: listed.backend, ...fallback }
  }
  const device = resolveAudioDevice(listed.devices, selector)
  return { available: true, backend: listed.backend, ...device }
}

/** Change one device: raise, lower, set or toggle its mute. */
export async function changeAudioVolume(env, kind, selector, { delta, percent, mute } = {}) {
  const kindName = kind === "source" ? "source" : "sink"
  const listed = await listAudioDevices(env, kindName)
  if (listed.available !== true) fail(Code.INPUT_UNAVAILABLE, listed.error ?? "No audio backend is installed.")
  const device =
    selector === undefined || String(selector).trim() === ""
      ? (listed.devices.find((entry) => entry.default === true) ?? listed.devices[0])
      : resolveAudioDevice(listed.devices, selector)
  if (!device) fail(Code.INPUT_UNAVAILABLE, "No audio " + kindName + " is attached.")
  if (listed.backend === "wpctl") {
    const target = String(device.id)
    // mute is a tri-state: true mutes, false unmutes, and omitting it leaves
    // the mute alone. 'toggle' was used for both, so asking to mute a sink
    // that was already muted turned the sound back on.
    if (mute === true || mute === false) {
      const result = await run("wpctl", ["set-mute", target, mute === true ? "1" : "0"], { env })
      if (!result.ok) fail(Code.HYPRLAND_ACTION_FAILED, "wpctl set-mute failed: " + result.stderr.trim().slice(0, 160))
    } else if (percent !== undefined) {
      const value = Math.max(0, Math.min(100, Math.round(Number(percent))))
      if (!Number.isFinite(value)) fail(Code.INVALID_ARGUMENT, "percent must be a number 0-100.")
      const result = await run("wpctl", ["set-volume", target, String(value / 100)], { env })
      if (!result.ok) fail(Code.HYPRLAND_ACTION_FAILED, "wpctl set-volume failed: " + result.stderr.trim().slice(0, 160))
    } else {
      // A relative step is clamped like an absolute one: measured, 50% with
      // delta 200 reached 250%, while percent 150 was clamped to 100. Both
      // paths have to end inside 0-100, so the delta is resolved against
      // the current level first.
      const current = Number(device.percent ?? 0)
      // An unreadable delta is refused like an unreadable percent: the
      // fallback to 5 turned a typo into a volume change of 5%.
      const step = delta === undefined ? 5 : Number(delta)
      if (!Number.isFinite(step)) fail(Code.INVALID_ARGUMENT, 'delta must be a number.')   
      const wanted = Math.max(0, Math.min(100, Math.round(current + step)))
      const result = await run("wpctl", ["set-volume", target, String(wanted / 100)], { env })
      if (!result.ok) fail(Code.HYPRLAND_ACTION_FAILED, "wpctl set-volume failed: " + result.stderr.trim().slice(0, 160))
    }
    const volume = await run("wpctl", ["get-volume", target], { env })
    return {
      backend: listed.backend,
      id: device.id,
      name: device.name,
      description: device.description,
      ...(volume.ok ? parseWpctlVolumeLine(volume.stdout) : { percent: null, muted: null }),
    }
  }
  // pactl names the operation, not the direction: set-sink-volume takes a value
  // with its sign ("+5%", "50%"), and set-sink-mute takes "toggle".
  const noun = kindName === "source" ? "source" : "sink"
  let args
  // The same tri-state as wpctl: false unmutes instead of falling through to
  // the volume branch, and true does not toggle a device already muted.
  if (mute === true || mute === false) {
    args = ["set-" + noun + "-mute", String(device.id), mute === true ? "1" : "0"]
  } else if (percent !== undefined) {
    const value = Math.max(0, Math.min(100, Math.round(Number(percent))))
    if (!Number.isFinite(value)) fail(Code.INVALID_ARGUMENT, "percent must be a number 0-100.")
    args = ["set-" + noun + "-volume", String(device.id), String(value) + "%"]
  } else {
    // pactl takes a signed value, which is a relative step and clamped the
    // same way: the level has to stay inside 0-100 on both backends.
    const current = Number(device.percent ?? 0)
    const step = delta === undefined ? 5 : Number(delta)
    if (!Number.isFinite(step)) fail(Code.INVALID_ARGUMENT, 'delta must be a number.')   
    const wanted = Math.max(0, Math.min(100, Math.round(current + step)))
    args = ["set-" + noun + "-volume", String(device.id), String(wanted) + "%"]
  }
  const result = await run("pactl", args, { env })
  if (!result.ok) fail(Code.HYPRLAND_ACTION_FAILED, "pactl " + args[0] + " failed: " + result.stderr.trim().slice(0, 160))
  const detail = await run("pactl", ["list", kindName === "source" ? "sources" : "sinks"], { env })
  const described = detail.ok ? parsePactlDetail(detail.stdout) : new Map()
  return { backend: listed.backend, id: device.id, name: device.name, description: device.description, ...(described.get(device.id) ?? {}) }
}
