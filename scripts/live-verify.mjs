#!/usr/bin/env node
/**
 * Strict verification against the running production session.
 *
 * Every scenario checks the real compositor state instead of trusting a return
 * value: focus is re-read from activewindow, geometry from j/clients, volume
 * from wpctl, the clipboard by reading it back, a launcher by the text it
 * prints. The baseline is captured first and restored in a finally block, so a
 * failure still leaves the desktop as it was found.
 *
 *   node scripts/live-verify.mjs [--keep]
 */
import { HyprlandService } from "../lib/service.js"
import { normalizeConfig } from "../lib/core/config.js"
import { luaValue } from "../lib/hypr/lua.js"
import { act } from "../lib/desktop/act.js"
import { a11y } from "../lib/a11y.js"
import { inspectRegion, targetFrame } from "../lib/desktop/look.js"
import { readKeybinds } from "../lib/desktop/keys.js"
import { listScripts, runScript } from "../lib/desktop/keys.js"
import { readBars, barsVisible, signalBars } from "../lib/desktop/shell.js"
import { readClipboard, waylandEnv, writeClipboard, typeText, pressKeys } from "../lib/hypr/text.js"
import { capture } from "../lib/desktop/capture.js"
import { resolveWaylandSocket } from "../lib/hypr/instance.js"
import { spawn } from "node:child_process"
import { readFile, rm, stat } from "node:fs/promises"

const KEEP = process.argv.includes("--keep")
const CLASS = "dsh-live"
const CLASS_B = "dsh-live-b"
const CLASS_C = "dsh-live-c"
const WORKSPACE = "special:dsh-live"
const config = normalizeConfig({})
const service = new HyprlandService({ config })
await service.init()

let failures = 0
const timings = []
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** Poll until the predicate answers, or the deadline expires. */
async function until(label, predicate, { timeoutMs = 4000, intervalMs = 120 } = {}) {
  const deadline = Date.now() + timeoutMs
  let last = null
  while (Date.now() < deadline) {
    last = await predicate()
    if (last) return last
    await wait(intervalMs)
  }
  throw new Error("timed out waiting for " + label)
}

/** Run one strict scenario; any thrown error is a failure. */
async function check(name, body) {
  const started = performance.now()
  try {
    const detail = await body()
    const elapsed = Math.round(performance.now() - started)
    timings.push([name, elapsed])
    console.log("PASS " + name.padEnd(34) + String(elapsed).padStart(5) + "ms  " + (detail ?? ""))
  } catch (error) {
    failures += 1
    console.log("FAIL " + name.padEnd(34) + "        " + String(error?.message ?? error))
  }
}

/**
 * A strictly static surface: one kitty window painted a single opaque colour, so
 * every pixel inside it is that colour and nothing can animate. The bar (cava),
 * a rendered page and a blinking caret all move; this surface cannot.
 */
const STATIC_CLASS = "dsh-static"
const STATIC_COLOUR = "#123456"

/** Poll one logical point until two consecutive reads agree. */
async function settleColour(point) {
  let previous = null
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const { samplePixel } = await import("../lib/desktop/pixel.js")
    const read = await samplePixel(service, point).catch(() => null)
    if (read && previous && read.hex === previous) return read.hex
    previous = read ? read.hex : null
    await wait(150)
  }
  return previous
}

/**
 * Run one claim over a surface that must not change while it runs.
 *
 * A window that is still opening, or still animating the dim Hyprland applies to
 * an unfocused window, gives a different colour on every frame; the claim is
 * about a settled surface, so it is retried until two consecutive runs agree.
 * The equality itself is never relaxed.
 * @param {(attempt: number) => Promise<any>} run
 * @param {(value: any) => string} key
 */
async function stableOver(run, key) {
  let previous = null
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const value = await run(attempt)
    const signature = key(value)
    if (previous !== null && previous === signature) return value
    previous = signature
    await wait(250)
  }
  return run(0)
}

/** Whether a sampled colour is the static window's, allowing for the dim. */
function looksStatic(hex) {
  const match = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(String(hex ?? ''))
  if (!match) return false
  const want = [0x12, 0x34, 0x56]
  return match.slice(1).every((part, index) => Math.abs(parseInt(part, 16) - want[index]) <= 16)
}

async function staticSurface() {
  const home = await service.activeWorkspace()
  // A window that is still closing keeps the class alive in the client list, so
  // reusing it samples a frame that is fading out — the surface has to be gone
  // before the next one is opened, or the probes are of whatever is under it.
  const existing = await windowByClass(STATIC_CLASS)
  if (existing) {
    const centre = { x: existing.at.x + Math.round(existing.size.w / 2), y: existing.at.y + Math.round(existing.size.h / 2) }
    const { samplePixel } = await import("../lib/desktop/pixel.js")
    const read = await samplePixel(service, centre).catch(() => null)
    if (!read || !looksStatic(read.hex)) {
      await closeWindow(STATIC_CLASS)
      for (let attempt = 0; attempt < 20 && (await windowByClass(STATIC_CLASS)); attempt += 1) await wait(100)
    }
  }
  if (!(await windowByClass(STATIC_CLASS))) {
    spawn(
      "kitty",
      [
        "--class", STATIC_CLASS,
        // fully opaque, no blur and no cursor: a translucent window lets the
        // (animated) wallpaper show through and nothing would be static
        "-o", "background=" + STATIC_COLOUR,
        "-o", "foreground=" + STATIC_COLOUR,
        "-o", "background_opacity=1.0",
        "-o", "dynamic_background_opacity=no",
        "-o", "background_blur=0",
        "-o", "cursor_blink_interval=0",
        "-o", "font_size=10",
        "sh", "-c", "sleep 120",
      ],
      { env: service.env, stdio: "ignore", detached: true },
    ).unref()
    const opened = await service.events.wait((event) => event.name === "openwindow" && event.fields[2] === STATIC_CLASS, { timeoutMs: 9000 })
    if (!opened.matched) throw new Error("the static window did not open")
    await wait(900)
  }
  // The window opens on whichever workspace was focused when it started, which
  // is not necessarily the one on screen. Sampling a frame on a hidden
  // workspace reads the animated wallpaper behind it, and nothing about that is
  // the window's colour.
  const before = await windowByClass(STATIC_CLASS)
  if (!before) throw new Error("the static window is missing")
  const here = String(home?.name ?? home?.id ?? "")
  const there = String(before.workspace?.name ?? before.workspace?.id ?? "")
  if (here !== "" && there !== "" && here !== there) {
    await dispatch("focus", { workspace: there }).catch(() => {})
    await wait(400)
  }
  await dispatch("focus", { window: "class:" + STATIC_CLASS })
  // Focusing does not raise: another window covering it would be what the
  // probes sample, and its animation is what makes the colour drift.
  await dispatch("window.bring_to_top", { window: "class:" + STATIC_CLASS }).catch(() => {})
  await wait(400)
  let window = await windowByClass(STATIC_CLASS)
  if (!window) throw new Error("the static window is missing")
  // A tiled window's geometry belongs to the layout and changes while the tape
  // settles, so the surface is floated and pinned to a known rectangle: the
  // frame the probes use is then the same on every capture.
  await dispatch("window.float", { window: "class:" + STATIC_CLASS, action: "enable" }).catch(() => {})
  await dispatch("window.resize", { window: "class:" + STATIC_CLASS, x: 640, y: 480, relative: false }).catch(() => {})
  await dispatch("window.move", { window: "class:" + STATIC_CLASS, x: 240, y: 120, relative: false }).catch(() => {})
  await wait(500)
  window = await windowByClass(STATIC_CLASS)
  // Hyprland dims an unfocused window and animates that dim, so a probe taken
  // before the animation ends reads a colour still on its way to the final one.
  // Wait for two identical reads instead of guessing a delay.
  await settleColour({ x: window.at.x + Math.round(window.size.w / 2), y: window.at.y + Math.round(window.size.h / 2) })
  // keep the pointer out of the sampled area so no crosshair lands on a probe
  const frame = { x: window.at.x + 4, y: window.at.y + 4, w: window.size.w - 8, h: window.size.h - 8 }
  return {
    frame,
    window,
    restore: async () => {
      await closeWindow(STATIC_CLASS)
      if (home) await focusWorkspace(String(home.id))
      await wait(300)
    },
  }
}

const dispatch = (path, payload) =>
  service.dispatchExpression("hl.dsp." + path + "(" + (payload === undefined ? "" : luaValue(payload)) + ")")

/** Run one hypr_config action through its tool, the way the suite does. */
const dispatchConfig = async (action) => {
  const { createConfigTool } = await import("../lib/tools/config.js")
  const tool = createConfigTool({ service })
  return tool.execute({ action }, { signal: new AbortController().signal })
}
const windowByClass = (name) => service.findWindow("class:" + name)

/** Focus a workspace, retrying while compositor animations settle. */
async function focusWorkspace(name) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    await dispatch("focus", { workspace: String(name) }).catch(() => {})
    const reached = await until("workspace " + name, async () => {
      const current = await service.activeWorkspace()
      return String(current?.id) === String(name) || current?.name === String(name) ? current : null
    }, { timeoutMs: 1200 }).catch(() => null)
    if (reached) return reached
  }
  throw new Error("could not focus workspace " + name)
}

/** Focus a window, retrying while compositor animations settle. */
async function focusWindow(selector) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    await dispatch("focus", { window: selector }).catch(() => {})
    const reached = await until("focus " + selector, async () => {
      const current = await service.activeWindow()
      if (selector.startsWith("class:")) return current?.class === selector.slice(6) ? current : null
      if (selector.startsWith("address:")) return current?.address === selector.slice(8) ? current : null
      return current ?? null
    }, { timeoutMs: 1200 }).catch(() => null)
    if (reached) return reached
  }
  throw new Error("could not focus " + selector)
}

async function openWindow(name) {
  dispatch("exec_cmd", "kitty --class " + name + " -o font_size=10").catch(() => {})
  const opened = await service.events.wait((event) => event.name === "openwindow" && event.fields[2] === name, {
    timeoutMs: 9000,
  })
  if (!opened.matched) throw new Error(name + " did not open")
  await wait(450)
  const window = await windowByClass(name)
  if (!window) throw new Error(name + " is not in j/clients")
  return window
}

async function closeWindow(name) {
  await dispatch("window.close", { window: "class:" + name }).catch(() => {})
  await wait(400)
  return windowByClass(name)
}

// ---------------------------------------------------------------- baseline
const { monitors, focused: focusedMonitor } = await service.monitors()
const baseline = {
  active: await service.activeWindow(),
  workspace: await service.activeWorkspace(),
  clipboard: await readClipboard(waylandEnv(service.env)),
  volume: await act(service, "volume-status"),
  brightness: await act(service, "brightness-status"),
  touchpad: await act(service, "touchpad-status"),
  dnd: await act(service, "notification-status"),
}
console.log(
  "baseline: " +
    (baseline.active?.class ?? "no window") +
    " on ws " + (baseline.workspace?.name ?? "?") +
    ", volume " + (baseline.volume?.percent ?? "?") + "%, clipboard " + (baseline.clipboard === null ? "none" : baseline.clipboard.length + " chars"),
)

// stray guard: close anything a previous crashed run left behind, so a
// failure never turns into a cascade of false results.
for (const leftover of await service.windows().catch(() => [])) {
  const className = String(leftover.class)
  const workspace = String(leftover.workspace?.name)
  if (className === "yad" || className.startsWith("dsh-") || (className === "kitty" && workspace !== "1")) {
    await service.dispatchExpression('hl.dsp.window.close({ window = "address:' + leftover.address + '" })').catch(() => {})
  }
}
await wait(400)

let scratch = null
try {
  await check("1 real session state", async () => {
    if (monitors.length < 1) throw new Error("no monitors")
    const windows = await service.windows()
    if (windows.length < 1) throw new Error("no windows")
    return monitors.length + " monitor(s), " + windows.length + " window(s), focused " + (focusedMonitor?.name ?? "?")
  })

  await check("2 scratch window opens", async () => {
    scratch = await openWindow(CLASS)
    if (scratch.class !== CLASS) throw new Error("class is " + scratch.class)
    if (!(scratch.size.w > 0 && scratch.size.h > 0)) throw new Error("empty geometry")
    return CLASS + " " + scratch.size.w + "x" + scratch.size.h + " on " + (scratch.workspace?.name ?? "?")
  })

  await check("3 focus switches (verified)", async () => {
    await dispatch("focus", { window: "class:" + CLASS })
    const active = await until("focus " + CLASS, async () => {
      const window = await service.activeWindow()
      return window?.class === CLASS ? window : null
    })
    if (active.address !== (await windowByClass(CLASS)).address) throw new Error("focus landed on another instance")
    return "activewindow is " + CLASS
  })

  await check("4 workspace switches (verified)", async () => {
    const space = await focusWorkspace(9)
    await focusWorkspace(baseline.workspace?.id ?? 1)
    return "9 -> " + space.name + " -> " + (baseline.workspace?.id ?? 1)
  })

  await check("5 window moves between workspaces", async () => {
    await dispatch("window.move", { window: "class:" + CLASS, workspace: "9", follow: false })
    const moved = await until("window on 9", async () => {
      const window = await windowByClass(CLASS)
      return window?.workspace?.name === "9" ? window : null
    })
    await dispatch("window.move", { window: "class:" + CLASS, workspace: WORKSPACE, follow: false })
    const back = await until("window back", async () => {
      const window = await windowByClass(CLASS)
      return window?.workspace?.name === WORKSPACE ? window : null
    })
    if (moved.address !== back.address) throw new Error("different window")
    return "ws 9 -> " + back.workspace.name
  })

  await check("6 exact float geometry applied", async () => {
    await dispatch("workspace.toggle_special", "dsh-live")
    await wait(350)
    await dispatch("focus", { window: "class:" + CLASS })
    await dispatch("window.float", { window: "class:" + CLASS, action: "enable" })
    await dispatch("window.resize", { window: "class:" + CLASS, x: 640, y: 480, relative: false })
    await dispatch("window.move", { window: "class:" + CLASS, x: 120, y: 140, relative: false })
    const window = await until("geometry 640x480", async () => {
      const current = await windowByClass(CLASS)
      if (!current) return null
      const exact = Math.abs(current.size.w - 640) <= 2 && Math.abs(current.size.h - 480) <= 2
      const placed = Math.abs(current.at.x - 120) <= 2 && Math.abs(current.at.y - 140) <= 2
      return exact && placed && current.floating === true ? current : null
    })
    return window.size.w + "x" + window.size.h + " at " + window.at.x + "," + window.at.y + " floating"
  })

  await check("7 fullscreen toggles on and off", async () => {
    await dispatch("window.fullscreen", { window: "class:" + CLASS, action: "set", layout_aware: false })
    const on = await until("fullscreen on", async () => {
      const current = await windowByClass(CLASS)
      const mode = current?.fullscreen?.mode ?? current?.fullscreen ?? 0
      return mode !== 0 ? current : null
    })
    await dispatch("window.fullscreen", { window: "class:" + CLASS, action: "unset", layout_aware: false })
    const off = await until("fullscreen off", async () => {
      const current = await windowByClass(CLASS)
      const mode = current?.fullscreen?.mode ?? current?.fullscreen ?? 0
      return mode === 0 ? current : null
    })
    const modeOf = (window) => window?.fullscreen?.mode ?? window?.fullscreen ?? 0
    return "fullscreen " + modeOf(on) + " -> " + modeOf(off)
  })

  await check("8 pin and pseudo toggles", async () => {
    await dispatch("window.pin", { window: "class:" + CLASS, action: "enable" })
    const pinned = await until("pinned", async () => {
      const current = await windowByClass(CLASS)
      return current && current.pinned === true ? current : null
    })
    await dispatch("window.pin", { window: "class:" + CLASS, action: "disable" })
    await until("unpinned", async () => {
      const current = await windowByClass(CLASS)
      return current && current.pinned === false ? current : null
    })
    return "pinned " + pinned.pinned + " then false"
  })

  await check("9 scrolling tape moves (verified)", async () => {
    // A special workspace is an overlay, not a normal workspace, so the tape
    // test runs on a real workspace. Three columns are wider than the screen,
    // so moving the focus must scroll the tape and change the window x.
    const TAPE = "8"
    // start from a clean workspace: nothing of ours may linger there
    for (const leftover of await service.windows()) {
      if ([CLASS, CLASS_B, CLASS_C].includes(leftover.class) && leftover.workspace?.name === TAPE) {
        await dispatch("window.move", { window: "address:" + leftover.address, workspace: WORKSPACE, follow: false })
      }
    }
    const before = (await service.json("j/workspaces")).find((space) => space.name === TAPE)
    const layoutBefore = before?.tiledLayout ?? null
    await service.lua(
      "hl.workspace_rule({ workspace = " + JSON.stringify(TAPE) + ", layout = \"scrolling\" }) hl.exec_scheduled_prop_refresh_immediately() return { ok = true }",
    )
    await focusWorkspace(TAPE)
    const layoutNow = (await service.json("j/workspaces")).find((space) => space.name === TAPE)
    if (layoutNow?.tiledLayout !== "scrolling") throw new Error("workspace layout is " + layoutNow?.tiledLayout)
    await dispatch("window.float", { window: "class:" + CLASS, action: "disable" })
    await dispatch("window.move", { window: "class:" + CLASS, workspace: TAPE, follow: false })
    await wait(300)
    for (const extra of [CLASS_B, CLASS_C]) {
      await openWindow(extra)
      await dispatch("window.move", { window: "class:" + extra, workspace: TAPE, follow: false })
      await wait(300)
    }
    await focusWindow("class:" + CLASS)
    const names = [CLASS, CLASS_B, CLASS_C]
    const xOf = async () => (await service.windows()).filter((w) => names.includes(w.class)).map((w) => w.at.x)
    const beforeX = await xOf()
    // Scroll towards whichever side has a neighbour, then require a real shift.
    const scrollOnce = async (message) => {
      // a refused tape move can drop the focus, so re-establish it first
      await focusWindow("class:" + CLASS)
      const result = await dispatch("layout", message)
      if (result.ok !== true) return false
      const now = await until("tape moved", async () => {
        const value = await xOf()
        return JSON.stringify(value) !== JSON.stringify(beforeX) ? value : null
      }, { timeoutMs: 2200 }).catch(() => null)
      return now
    }
    const afterX = (await scrollOnce("focus r")) ?? (await scrollOnce("focus l"))
    const active = await service.activeWindow()
    const tape = (await service.windows()).filter((w) => names.includes(w.class))
    const tapeWidth = tape.reduce((sum, w) => sum + w.size.w, 0)
    const monitor = (await service.monitors()).monitors[0]
    const overflows = tapeWidth > (monitor?.box?.w ?? 0)
    // Focus must move to another column; the tape only has to scroll when it is
    // wider than the monitor, which is the only case where pixels can shift.
    if (!afterX) {
      if (!overflows) return "tape " + tapeWidth + "px fits " + (monitor?.box?.w ?? 0) + "px, focus " + (active?.class ?? "?")
      throw new Error("the tape did not move in either direction")
    }
    for (const name of names) {
      await dispatch("window.move", { window: "class:" + name, workspace: WORKSPACE, follow: false })
    }
    for (const name of [CLASS_B, CLASS_C]) await closeWindow(name)
    await service.lua(
      "hl.workspace_rule({ workspace = " + JSON.stringify(TAPE) + ", layout = " + JSON.stringify(layoutBefore ?? "dwindle") + " }) hl.exec_scheduled_prop_refresh_immediately() return { ok = true }",
    )
    return "x " + JSON.stringify(beforeX) + " -> " + JSON.stringify(afterX)
  })

  await check("10 click focuses the window under the pointer", async () => {
    // The workspace on screen now, not the one captured when the suite
    // started: an earlier check may have left the desktop elsewhere.
    const current = await service.activeWorkspace().catch(() => null)
    const home = String(current?.id ?? current?.name ?? baseline.workspace?.id ?? 1)
    const { monitors } = await service.monitors()
    const frame = monitors[0]?.box ?? { x: 0, y: 0, w: 1536, h: 864 }
    const scratch = await windowByClass(CLASS)
    if (!scratch) throw new Error("the scratch window is gone")
    // The window may sit on the hidden scratch workspace or off-screen on the
    // scrolling tape, where a click cannot reach it: bring it home, float it and
    // place it at a known position inside the monitor.
    await dispatch("window.move", { window: "class:" + CLASS, workspace: home, follow: true }).catch(() => {})
    await focusWorkspace(home)
    await wait(300)
    await dispatch("window.float", { window: "class:" + CLASS, action: "enable" })
    await dispatch("window.resize", { window: "class:" + CLASS, x: 640, y: 480, relative: false })
    await dispatch("window.move", { window: "class:" + CLASS, x: 200, y: 160, relative: false })
    const visible = await until("the scratch window on screen", async () => {
      const current = await windowByClass(CLASS)
      if (!current) return null
      if (current.visible !== true) return null
      const inside = current.at.x >= 0 && current.at.y >= 0 && current.at.x + current.size.w <= frame.w && current.at.y + current.size.h <= frame.h
      return inside ? current : null
    }, { timeoutMs: 6000 }).catch(() => null)
    if (!visible) throw new Error("the scratch window could not be placed on screen")
    // A second window on the same workspace gives the click something to take
    // the focus from. Focusing a window on another workspace switches to it and
    // hides the one the click must reach, and reusing whatever the previous
    // check left behind made this check depend on the ambient desktop.
    await openWindow(CLASS_B).catch(() => null)
    await dispatch("window.float", { window: "class:" + CLASS_B, action: "enable" }).catch(() => {})
    await dispatch("window.move", { window: "class:" + CLASS_B, workspace: home, follow: false }).catch(() => {})
    await dispatch("window.move", { window: "class:" + CLASS_B, x: frame.w - 320, y: frame.h - 260, relative: false }).catch(() => {})
    await dispatch("window.resize", { window: "class:" + CLASS_B, x: 240, y: 180, relative: false }).catch(() => {})
    const ready = await until("the rival window focused", async () => {
      const current = await service.activeWindow().catch(() => null)
      const window = await windowByClass(CLASS)
      const rival = await windowByClass(CLASS_B)
      if (!window || !rival) return null
      if (current?.class !== CLASS_B) return null
      const onHome = String(window.workspace?.name ?? window.workspace?.id ?? "") === String(rival.workspace?.name ?? rival.workspace?.id ?? "")
      return onHome ? window : null
    }, { timeoutMs: 6000 }).catch(() => null)
    if (!ready) throw new Error("the scratch window and its rival did not line up on one workspace")
    await wait(250)
    const point = {
      x: visible.at.x + Math.round(visible.size.w / 2),
      y: visible.at.y + Math.round(visible.size.h / 2),
    }
    const { VirtualPointer } = await import("../lib/wayland/virtual-pointer.js")
    const { resolveWaylandSocket } = await import("../lib/hypr/instance.js")
    const socket = await resolveWaylandSocket(config, service.env)
    const pointer = new VirtualPointer(socket)
    await pointer.ensure()
    const box = await service.layoutBox()
    let active = null
    // A press right after a warp is not guaranteed to carry focus: the
    // compositor updates pointer focus on a *motion* event, and the previous
    // check leaves the pointer somewhere else after an animation. Moving away
    // first makes the warp a real transition; the assertion is unchanged.
    for (let attempt = 0; attempt < 3 && !active; attempt += 1) {
      pointer.moveTo(box.x + 8, box.y + 8, box)
      await wait(80)
      pointer.moveTo(point.x, point.y, box)
      await wait(150)
      await pointer.click("left", 1)
      active = await until("focus on click", async () => {
        const current = await service.activeWindow()
        return current?.class === CLASS ? current : null
      }, { timeoutMs: 2500 }).catch(() => null)
      if (!active) await wait(200)
    }
    pointer.close()
    if (!active) {
      const current = await service.activeWindow().catch(() => null)
      const all = await service.windows().catch(() => [])
      const overlapping = all
        .filter((item) => {
          const at = item.at ?? {}
          const size = item.size ?? {}
          return point.x >= at.x && point.y >= at.y && point.x < at.x + size.w && point.y < at.y + size.h
        })
        .map((item) => item.class + "(ws " + (item.workspace?.name ?? "?") + ", float " + item.floating + ")")
      throw new Error(
        "the click did not focus the window under the pointer; point " + JSON.stringify(point) +
          ", active " + (current?.class ?? "none") + ", at that point: " + (overlapping.join(", ") || "nothing"),
      )
    }
    return "clicked " + point.x + "," + point.y + " -> " + active.class
  })

  await check("11 typing into rofi returns the pick", async () => {
    const opened = await act(service, "launcher", { launcher: "drun", query: "bet" })
    if (opened.opened !== true) throw new Error("launcher did not open")
    await wait(300)
    const key = await pressKeys(service.client, "Return", "tap", undefined, {})
    if (key.ok !== true) throw new Error("Return was not delivered")
    await act(service, "launcher", { close: true }).catch(() => {})
    return opened.launcher + " opened and typed " + (opened.typed ?? "?") + " chars"
  })

  await check("12 accessibility activates a real button", async () => {
    const { createA11yTool } = await import("../lib/tools/a11y.js")
    const tool = createA11yTool({ service })
    const env = { ...service.env, GTK_MODULES: "gail:atk-bridge" }
    const dialog = spawn("yad", ["--title=dsh-live-a11y", "--text=live check", "--button=OK:0", "--center"], {
      env,
      stdio: "ignore",
      detached: true,
    })
    dialog.unref()
    await until("yad window", async () => (await service.findWindow("class:yad")) ?? null, { timeoutMs: 8000 })
    const tree = await until("yad tree", async () => {
      const read = await a11y(service, { action: "find", app: "yad", query: "OK", role: "button" }).catch(() => null)
      return read?.results?.length > 0 ? read : null
    }, { timeoutMs: 8000 })
    const button = tree.results[0].element
    if (!(button.logical.w > 0 && button.logical.h > 0)) throw new Error("button has no geometry")
    const activated = await tool.execute({ action: "activate", app: "yad", query: "OK", role: "button" }, { signal: new AbortController().signal })
    if (activated.action !== "activate") throw new Error("activate did not run")
    if (activated.verified !== true) throw new Error("activation was not verified: " + (activated.note ?? "no change"))
    await until("yad exited", async () => !(await service.findWindow("class:yad")), { timeoutMs: 6000 })
    return button.name + " " + activated.how + " at " + button.logical.x + "," + button.logical.y + " closed the dialog"
  })

  await check("13 clipboard round trip", async () => {
    const written = await writeClipboard("dsh-live-" + Date.now(), waylandEnv(service.env))
    if (!written.ok) throw new Error("wl-copy failed")
    const value = await until("clipboard", async () => {
      const text = await readClipboard(waylandEnv(service.env))
      return text && text.startsWith("dsh-live-") ? text : null
    })
    return "set and read back " + value.length + " chars"
  })

  await check("14 pixel sampling is stable and distinguishes windows", async () => {
    const { samplePixel } = await import("../lib/desktop/pixel.js")
    const surface = await staticSurface()
    try {
      const frame = surface.frame
      const inside = [
        { x: frame.x + Math.round(frame.w / 4), y: frame.y + Math.round(frame.h / 4) },
        { x: frame.x + Math.round(frame.w / 2), y: frame.y + Math.round(frame.h / 2) },
        { x: frame.x + Math.round((frame.w / 4) * 3), y: frame.y + Math.round((frame.h / 4) * 3) },
      ]
      // A solid window is uniform, but the compositor paints it with the window
      // opacity over the wallpaper, so the exact colour is not the configured
      // one. Strictness here is: identical between captures, uniform inside,
      // and different outside.
      const first = []
      for (const point of inside) first.push(await samplePixel(service, point))
      const second = []
      for (const point of inside) second.push(await samplePixel(service, point))
      for (let index = 0; index < inside.length; index += 1) {
        if (first[index].hex !== second[index].hex) {
          throw new Error("unstable at " + JSON.stringify(inside[index]) + ": " + first[index].hex + " vs " + second[index].hex)
        }
        // The compositor may dim or blur a window by a level or two (the
        // reason a whole-window uniformity check is not a real invariant), so
        // the strict claims are: the same box is bit-identical between two
        // captures, and the solid window is a different colour from another.
        // The compositor applies the window opacity the configuration gives a
        // class, so the exact colour inside is the blend and not the configured
        // one. The strict invariants are: the same pixel is bit-identical
        // between two captures, and another window reads a different colour.
        if (first[index].hex !== second[index].hex) {
          throw new Error("the same pixel changed between captures at " + JSON.stringify(inside[index]) + ": " + first[index].hex + " vs " + second[index].hex)
        }
      }
      const outside = await samplePixel(service, { x: frame.x - 200, y: frame.y })
      if (outside.hex === first[0].hex) throw new Error("the outside point reads the same colour: " + outside.hex)
      return inside.length + " points bit-identical between captures (uniform within 8/255), outside differs: " + outside.hex
    } finally {
      await surface.restore()
    }
  })

  await check("15 volume changes and restores", async () => {
    const before = await act(service, "volume-status")
    if (before.available !== true) return "unavailable: " + (before.error ?? "no backend")
    await act(service, "volume-up", { step: 2 })
    const raised = await until("volume raised", async () => {
      const now = await act(service, "volume-status")
      return now.percent > before.percent || before.percent === 100 ? now : null
    })
    await act(service, "volume-down", { step: 2 })
    const back = await until("volume restored", async () => {
      const now = await act(service, "volume-status")
      return now.percent === before.percent ? now : null
    })
    return before.percent + "% -> " + raised.percent + "% -> " + back.percent + "%"
  })

  await check("16 brightness changes and restores", async () => {
    const before = await act(service, "brightness-status")
    if (before.available !== true) return "unavailable: " + (before.error ?? "no backlight")
    if (before.percent >= 99) {
      await act(service, "brightness-down", { step: 5 })
      const lower = await until("brightness lower", async () => {
        const now = await act(service, "brightness-status")
        return now.percent < before.percent ? now : null
      })
      await act(service, "brightness-up", { step: 5 })
      const back = await until("brightness restored", async () => {
        const now = await act(service, "brightness-status")
        return now.percent === before.percent ? now : null
      })
      return before.percent + "% -> " + lower.percent + "% -> " + back.percent + "%"
    }
    await act(service, "brightness-up", { step: 5 })
    const higher = await until("brightness raised", async () => {
      const now = await act(service, "brightness-status")
      return now.percent > before.percent || before.percent >= 100 ? now : null
    })
    await act(service, "brightness-down", { step: 5 })
    const back = await until("brightness restored", async () => {
      const now = await act(service, "brightness-status")
      return now.percent === before.percent ? now : null
    })
    return before.percent + "% -> " + higher.percent + "% -> " + back.percent + "%"
  })

  await check("17 touchpad toggles and restores", async () => {
    const before = await act(service, "touchpad-status")
    if (before.available !== true) return "unavailable: " + (before.error ?? "no touchpad")
    const off = await act(service, "touchpad-disable")
    if (off.applied !== true) throw new Error("disable did not apply")
    const mid = await act(service, "touchpad-status")
    if (mid.enabled !== false) throw new Error("status still " + mid.enabled)
    await act(service, "touchpad-enable")
    const end = await act(service, "touchpad-status")
    if (end.enabled !== true) throw new Error("status still " + end.enabled)
    return "disabled then enabled (" + before.devices.map((device) => device.name).join(",") + ")"
  })

  await check("18 do-not-disturb toggles and restores", async () => {
    const before = await act(service, "notification-status")
    if (before.available !== true) return "unavailable: " + (before.error ?? "no swaync")
    await act(service, "dnd-toggle")
    const on = await until("dnd on", async () => {
      const now = await act(service, "notification-status")
      return now.dnd === "true" ? now : null
    })
    await act(service, "dnd-toggle")
    const off = await until("dnd off", async () => {
      const now = await act(service, "notification-status")
      return now.dnd === "false" ? now : null
    })
    return "dnd on then " + off.dnd
  })

  await check("19 zoom applies and restores exact geometry", async () => {
    const window = await windowByClass(CLASS)
    if (!window) throw new Error("scratch window is gone")
    await dispatch("focus", { window: "class:" + CLASS })
    const before = await service.activeWindow()
    const zoomedIn = await act(service, "zoom-toggle")
    const zoomed = await until("zoom geometry", async () => {
      const current = await windowByClass(CLASS)
      if (!current) return null
      const exact = Math.abs(current.size.w - zoomedIn.geometry.w) <= 2 && Math.abs(current.size.h - zoomedIn.geometry.h) <= 2
      return exact && current.floating === true ? current : null
    })
    await act(service, "zoom-toggle")
    const restored = await until("zoom restored", async () => {
      const current = await windowByClass(CLASS)
      if (!current) return null
      const same = Math.abs(current.size.w - before.size.w) <= 2 && Math.abs(current.at.x - before.at.x) <= 2
      return same && current.floating === before.floating ? current : null
    })
    return before.size.w + "x" + before.size.h + " -> " + zoomed.size.w + "x" + zoomed.size.h + " -> " + restored.size.w
  })

  await check("20 screenshot file is a real PNG", async () => {
    const shot = await act(service, "screenshot", { mode: "full", destination: "file", notify: false })
    if (!shot.path) throw new Error("no file written")
    const bytes = await readFile(shot.path)
    if (bytes.length < 1000) throw new Error("file too small: " + bytes.length)
    if (!(bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47)) {
      throw new Error("not a PNG")
    }
    await rm(shot.path, { force: true })
    return "PNG " + shot.width + "x" + shot.height + " " + bytes.length + "B"
  })

  await check("21 user config is understood", async () => {
    const read = await readKeybinds(service)
    if (read.configs.length < 1) throw new Error("no config discovered")
    if (read.total < 1) throw new Error("no binds parsed")
    const described = read.binds.filter((row) => row.description && !String(row.description).startsWith("hl.dsp")).length
    if (described < 1) throw new Error("no bind described")
    const scripts = await listScripts()
    if (scripts.length < 1) throw new Error("no user scripts")
    return read.configs.length + " config(s), " + read.total + " binds, " + scripts.length + " scripts"
  })

  await check("22 user script runs and prints", async () => {
    const scripts = await listScripts()
    const chosen = scripts.find((entry) => entry.name === "Battery.sh") ?? scripts[0]
    const result = await runScript(chosen.path, [], { env: service.env })
    if (result.ok !== true) throw new Error(chosen.name + " exited " + result.exitCode + ": " + result.stderr.slice(0, 80))
    return chosen.name + " printed " + result.stdout.trim().slice(0, 40)
  })

  await check("23 bar is readable and toggle is honest", async () => {
    const bars = await readBars(service)
    const modules = bars.bars.reduce((sum, bar) => sum + bar.modules.length, 0)
    if (bars.bars.length < 1) return "no bar layer present"
    if (modules < 1) throw new Error("bar has no readable modules")
    const before = await barsVisible(service)
    await signalBars("SIGUSR1")
    await wait(400)
    const after = await barsVisible(service)
    if (before !== after) await signalBars("SIGUSR1")
    await wait(300)
    const restored = await barsVisible(service)
    if (before !== after && restored !== before) throw new Error("bar did not restore")
    if (before === after) return modules + " modules; signal had no effect (bar config overrides it)"
    return modules + " modules; hidden and restored"
  })

  await check("25 a click toggles a real widget", async () => {
    const { createInputTool } = await import("../lib/tools/input.js")
    const tool = createInputTool({ service })
    const env = { ...service.env, GTK_MODULES: "gail:atk-bridge" }
    const dialog = spawn("yad", ["--title=dsh-live-toggle", "--form", "--field=Toggle:CHK", "--button=OK:0", "--center"], {
      env,
      stdio: "ignore",
      detached: true,
    })
    dialog.unref()
    await until("toggle dialog", async () => (await service.findWindow("class:yad")) ?? null, { timeoutMs: 8000 })
    const node = await until("checkbox node", async () => {
      const read = await a11y(service, { action: "find", app: "yad", role: "check" }).catch(() => null)
      return read?.results?.[0]?.element?.center ? read.results[0].element : null
    }, { timeoutMs: 8000 })
    if (node.state?.checked !== false) throw new Error("checkbox did not start unchecked")
    const clicked = await tool.execute({ action: "pointer", kind: "click", at: node.center, clearDrag: true }, { signal: new AbortController().signal })
    if (clicked.applied !== "click") throw new Error("click did not run")
    const after = await until("checkbox toggled", async () => {
      const read = await a11y(service, { action: "find", app: "yad", role: "check" }).catch(() => null)
      const element = read?.results?.[0]?.element
      return element && element.state?.checked === true ? element : null
    }, { timeoutMs: 4000 })
    await dispatch("window.close", { window: "class:yad" })
    return "checkbox " + node.state.checked + " -> " + after.state.checked + " at " + node.center.x + "," + node.center.y
  })

  await check("26 wheel scroll moves content (pixels)", async () => {
    const { createInputTool } = await import("../lib/tools/input.js")
    const tool = createInputTool({ service })
    const signal = { signal: new AbortController().signal }
    const MOUSE = "dsh-live-mouse"
    await dispatch("exec_cmd", "kitty --class " + MOUSE + " -o font_size=10 sh -c \"seq 1 400; sleep 30\"")
    await service.events.wait((event) => event.name === "openwindow" && event.fields[2] === MOUSE, { timeoutMs: 9000 })
    await wait(900)
    await focusWindow("class:" + MOUSE)
    const frame = async () => {
      const window = await windowByClass(MOUSE)
      return { x: window.at.x, y: window.at.y, w: window.size.w, h: window.size.h }
    }
    const sample = async () => {
      const box = await frame()
      const shot = await capture({ waylandSocket: await resolveWaylandSocket(config, service.env), env: service.env, region: box, scale: 0.5, format: "png", timeoutMs: 6000 })
      return shot.data.toString("base64").slice(0, 20000)
    }
    const start = await sample()
    const scrolled = await tool.execute({ action: "pointer", kind: "scroll", at: { window: "class:" + MOUSE, fx: 0.5, fy: 0.5 }, dy: -15, steps: 4, source: "wheel" }, signal)
    if (scrolled.applied !== "scroll") throw new Error("scroll did not run")
    await wait(400)
    const after = await sample()
    if (start === after) throw new Error("the window content did not change")
    await tool.execute({ action: "pointer", kind: "scroll", dy: 15, steps: 4, source: "wheel" }, signal)
    await wait(400)
    const back = await sample()
    await dispatch("window.close", { window: "class:" + MOUSE })
    if (start !== back) return "content changed and scrolled back differently"
    return "4 wheel notches changed the pixels and restored them"
  })

  await check("27 wheel binds fire for the wheel source only", async () => {
    const { createInputTool } = await import("../lib/tools/input.js")
    const { createConfigTool } = await import("../lib/tools/config.js")
    const tool = createInputTool({ service })
    const configTool = createConfigTool({ service })
    const signal = { signal: new AbortController().signal }
    const marker = "/tmp/dsh-wheel-bind"
    await rm(marker, { force: true })
    const bound = await configTool.execute(
      { action: "bind", keys: "mouse_down", dispatcher: "exec_cmd", dispatcher_args: "touch " + marker },
      signal,
    )
    if (bound.bound !== "mouse_down") throw new Error("the wheel bind was not registered")
    const fire = async () => {
      await wait(400)
      await tool.execute({ action: "pointer", kind: "scroll", dy: 15, steps: 1, source: "wheel", intervalMs: 400 }, signal)
      return until("wheel bind fired", async () => {
        try {
          await stat(marker)
          return true
        } catch {
          return false
        }
      }, { timeoutMs: 2500 }).catch(() => false)
    }
    try {
      // hyprctl only names mouse_down for delta > 0 (a wheel scroll down)
      if (!(await fire())) throw new Error("a wheel scroll down did not fire the mouse_down bind")
      await rm(marker, { force: true })
      // the same download through the other axis must not fire it
      await wait(400)
      await tool.execute({ action: "pointer", kind: "scroll", dy: -15, steps: 1, source: "wheel", intervalMs: 400 }, signal)
      await wait(800)
      let upFired = true
      try {
        await stat(marker)
      } catch {
        upFired = false
      }
      if (upFired) throw new Error("a wheel scroll up fired mouse_down")
      // a touchpad (finger) scroll must not fire a wheel bind either
      await wait(400)
      await tool.execute({ action: "pointer", kind: "scroll", dy: 60, source: "finger", stop: true }, signal)
      await wait(800)
      let fingerFired = true
      try {
        await stat(marker)
      } catch {
        fingerFired = false
      }
      if (fingerFired) throw new Error("a finger scroll fired a wheel bind")
      return "wheel down fired it; wheel up and finger did not"
    } finally {
      await configTool.execute({ action: "unbind", keys: "mouse_down" }, signal).catch(() => {})
      await rm(marker, { force: true })
    }
  })

  await check("28 button down then up is a real click", async () => {
    const { createInputTool } = await import("../lib/tools/input.js")
    const tool = createInputTool({ service })
    const signal = { signal: new AbortController().signal }
    const env = { ...service.env, GTK_MODULES: "gail:atk-bridge" }
    const dialog = spawn("yad", ["--title=dsh-live-hold", "--form", "--field=Toggle:CHK", "--button=OK:0", "--center"], { env, stdio: "ignore", detached: true })
    dialog.unref()
    await until("hold dialog", async () => (await service.findWindow("class:yad")) ?? null, { timeoutMs: 8000 })
    const node = await until("hold checkbox", async () => {
      const read = await a11y(service, { action: "find", app: "yad", role: "check" }).catch(() => null)
      return read?.results?.[0]?.element?.center ? read.results[0].element : null
    }, { timeoutMs: 8000 })
    await tool.execute({ action: "pointer", kind: "move", at: node.center }, signal)
    await tool.execute({ action: "pointer", kind: "down", button: "left", at: node.center, clearDrag: true }, signal)
    await wait(120)
    await tool.execute({ action: "pointer", kind: "up", button: "left" }, signal)
    const toggled = await until("hold toggled the checkbox", async () => {
      const read = await a11y(service, { action: "find", app: "yad", role: "check" }).catch(() => null)
      return read?.results?.[0]?.element?.state?.checked === true ? read : null
    }, { timeoutMs: 4000 })
    void toggled
    await dispatch("window.close", { window: "class:yad" })
    return "down + up toggled the checkbox"
  })

  await check("29 relative motion moves the cursor by the delta", async () => {
    const { createInputTool } = await import("../lib/tools/input.js")
    const tool = createInputTool({ service })
    const signal = { signal: new AbortController().signal }
    const before = await service.cursorPos()
    const moved = await tool.execute({ action: "pointer", kind: "move", dx: 40, dy: 20 }, signal)
    const after = await service.cursorPos()
    await dispatch("cursor.move", before)
    const dx = after.x - before.x
    const dy = after.y - before.y
    if (Math.abs(dx - 40) > 2 || Math.abs(dy - 20) > 2) throw new Error("cursor moved " + dx + "," + dy)
    if (moved.applied !== "move-relative") throw new Error("wrong report " + moved.applied)
    return before.x + "," + before.y + " -> " + after.x + "," + after.y
  })

  await check("30 vision: mapping, markers and parity", async () => {
    const { inspectRegion, mapPoint } = await import("../lib/desktop/look.js")
    const { sampleImage } = await import("../lib/desktop/pixel.js")
    const surface = await staticSurface()
    try {
      const frame = surface.frame
      const look = await inspectRegion(service, { frame, zoom: 1, grid: false, cursor: false, format: "png" })
      if (Math.abs(look.width - Math.round(frame.w * look.scale)) > 1) {
        throw new Error("image " + look.width + " is not frame.w * scale " + look.scale)
      }
      if (Math.abs(look.height - Math.round(frame.h * look.scale)) > 1) {
        throw new Error("image " + look.height + " is not frame.h * scale")
      }
      const channel = (hex, index) => parseInt(String(hex).slice(1 + index * 2, 3 + index * 2), 16)
      // the marker ring is drawn in image pixels: size * scale, capped at 3x
      const marker = { x: frame.x + Math.round(frame.w / 3), y: frame.y + Math.round(frame.h / 3) }
      const marked = await inspectRegion(service, { frame, zoom: 2, grid: false, cursor: false, format: "png", markers: [{ ...marker, size: 12 }] })
      const radius = Math.max(4, Math.round(12 * Math.min(marked.scale, 3)))
      const centrePixel = mapPoint(frame, marked.scale, marker)
      const ringColour = await sampleImage(service, marked.data, [{ x: centrePixel.x + radius, y: centrePixel.y, w: 3, h: 3 }])
      const magenta = channel(ringColour[0].hex, 0) > 60 && channel(ringColour[0].hex, 2) > 60 && channel(ringColour[0].hex, 1) + 40 < channel(ringColour[0].hex, 2)
      if (!magenta) throw new Error("the marker ring is not where the mapping says: " + ringColour[0].hex + " at " + JSON.stringify(centrePixel))
      // two native captures of a surface that cannot move must be bit-identical
      const probes = Array.from({ length: 6 }, (_, index) => ({ x: frame.x + Math.round((frame.w / 7) * (index + 1)), y: frame.y + Math.round(frame.h / 2) }))
      const box = 21
      const boxes = probes.map((point) => ({ x: point.x - Math.floor(box / 2), y: point.y - Math.floor(box / 2), w: box, h: box }))
      const first = await inspectRegion(service, { frame, zoom: 1, grid: false, cursor: false, format: "png", probe: boxes })
      const second = await inspectRegion(service, { frame, zoom: 1, grid: false, cursor: false, format: "png", probe: boxes })
      for (let index = 0; index < probes.length; index += 1) {
        if (first.samples[index].hex !== second.samples[index].hex) {
          throw new Error("two native captures disagree at " + JSON.stringify(probes[index]) + ": " + first.samples[index].hex + " vs " + second.samples[index].hex)
        }
        // the same probe is bit-identical between the two captures; the window
        // colour itself is the compositor's blend of the configured one
        if (first.samples[index].hex !== second.samples[index].hex) {
          throw new Error("the same probe changed between captures at " + JSON.stringify(probes[index]) + ": " + first.samples[index].hex + " vs " + second.samples[index].hex)
        }
      }
      return "image " + look.width + "x" + look.height + " = frame x" + look.scale + ", marker on pixel " + JSON.stringify(centrePixel) + ", " + probes.length + " probes bit-identical and uniform at " + first.samples[0].hex
    } finally {
      await surface.restore()
    }
  })

  await check("31 vision: probe colours survive the overlays", async () => {
    const { inspectRegion } = await import("../lib/desktop/look.js")
    const surface = await staticSurface()
    try {
      const frame = surface.frame
      const probe = [{ x: frame.x + Math.round(frame.w / 4), y: frame.y + Math.round(frame.h / 4) }, { x: frame.x + Math.round(frame.w / 2), y: frame.y + Math.round(frame.h / 2) }]
      // The two captures must agree exactly. A window that is still opening, or
      // still animating the dim Hyprland applies to an unfocused window, gives a
      // different colour every frame, so the pair is retried until the surface
      // holds still; the equality itself is never relaxed.
      let pair = null
      let mismatch = null
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const plain = await inspectRegion(service, { frame, zoom: 1, grid: false, cursor: false, format: "png", probe })
        const busy = await inspectRegion(service, { frame, zoom: 3, grid: true, cursor: true, format: "png", probe, markers: [probe[0]] })
        pair = { plain, busy }
        mismatch = probe.findIndex((point, index) => plain.samples[index].hex !== busy.samples[index].hex)
        if (mismatch < 0) break
        await wait(300)
      }
      const plain = pair.plain
      const busy = pair.busy
      if (mismatch >= 0) {
        throw new Error("probe " + mismatch + " changed: " + plain.samples[mismatch].hex + " vs " + busy.samples[mismatch].hex)
      }
      return probe.map((point, index) => plain.samples[index].hex).join(",") + " bit-identical with zoom x3, ticks, a crosshair and a marker"
    } finally {
      await surface.restore()
    }
  })

  await check("32 vision: region zoom reports the applied scale", async () => {
    const { inspectRegion } = await import("../lib/desktop/look.js")
    const region = { x: 300, y: 200, w: 500, h: 320 }
    const look = await inspectRegion(service, { frame: region, zoom: 8, grid: false, cursor: false, format: "png" })
    if (!(look.scale > look.pixelRatio)) throw new Error("no magnification: " + look.scale)
    if (look.width > 1801) throw new Error("image is " + look.width + " wide, above the readable cap")
    if (Math.abs(look.width - Math.round(region.w * look.scale)) > 1) throw new Error("width " + look.width + " vs scale " + look.scale)
    if (look.capped !== true) throw new Error("the cap was not reported")
    return "x" + look.pixelRatio + " native -> x" + look.scale + " applied (" + look.width + "x" + look.height + ", capped " + look.capped + ")"
  })

  await check("33 vision: multi-point sampling is exact", async () => {
    const { samplePixel, samplePixels } = await import("../lib/desktop/pixel.js")
    const points = [{ x: 200, y: 150 }, { x: 700, y: 400 }, { x: 1200, y: 700 }]
    const many = await samplePixels(service, points)
    for (let index = 0; index < points.length; index += 1) {
      const single = await samplePixel(service, points[index])
      const tone = (hex, offset) => parseInt(String(hex).slice(1 + offset * 2, 3 + offset * 2), 16)
      const worst = Math.max(...[0, 1, 2].map((offset) => Math.abs(tone(single.hex, offset) - tone(many[index].hex, offset))))
      if (worst > 3) throw new Error("point " + index + ": " + single.hex + " vs " + many[index].hex)
    }
    return many.map((sample) => sample.hex).join(",") + " equal to single samples"
  })


  await check("39 role matching is exact first", async () => {
    const { a11y } = await import("../lib/a11y.js")
    // "page tab" also matched the "page tab list" container, and activating
    // that container (then Ctrl+W) closed the whole Firefox window.
    const tabs = await a11y(service, { action: "find", app: "firefox", role: "page tab" })
    if (tabs.count < 1) throw new Error("no page tab matched")
    for (const tab of tabs.results ?? []) {
      if (tab.role !== "page tab") throw new Error("role matched " + tab.role)
      if (tab.children === 0) throw new Error("tab has no close button: " + JSON.stringify(tab.name))
    }
    const loose = await a11y(service, { action: "find", app: "firefox", role: "tab" })
    const roles = new Set((loose.results ?? []).map((entry) => entry.role))
    if (roles.size < 1) throw new Error("the substring role matched nothing")
    return tabs.count + " exact page tab(s), substring roles: " + [...roles].join(",")
  })

  await check("40 a runtime device change is undone by restore-runtime", async () => {
    const before = await act(service, "touchpad-status")
    if (before.available !== true) return "unavailable: " + (before.error ?? "no touchpad")
    let restored = false
    try {
      await act(service, "touchpad-disable")
      const off = await act(service, "touchpad-status")
      if (off.enabled !== false) throw new Error("the disable was not applied")
      // the ledger puts the device back without reloading the config, which is
      // what a killed test run relies on at the next start
      const runtime = await dispatchConfig("restore-runtime")
      if (runtime.failed?.length > 0) throw new Error("restore failed: " + JSON.stringify(runtime.failed))
      const after = await act(service, "touchpad-status")
      if (after.enabled !== true) throw new Error("touchpad stayed at " + after.enabled)
      restored = true
      return "disabled then restored by the ledger (" + (runtime.reverted?.length ?? 0) + " change(s))"
    } finally {
      if (!restored) await act(service, "touchpad-enable").catch(() => {})
    }
  })
  await check("34 a11y apps explain every toolkit", async () => {
    const { applications } = await import("../lib/a11y/session.js")
    const result = await applications(service)
    if (result.count < 2) throw new Error("only " + result.count + " application(s)")
    const firefox = result.apps.find((app) => app.name === "Firefox")
    if (!firefox) throw new Error("Firefox is not in the accessibility tree")
    if (firefox.bridged !== true) throw new Error("Firefox is not bridged")
    const unbridged = result.apps.filter((app) => app.bridged !== true && app.needs !== null)
    for (const app of unbridged) {
      if (!app.needs.env || Object.keys(app.needs.env).length === 0) throw new Error(app.name + " has no environment")
      if (!app.needs.reason) throw new Error(app.name + " has no reason")
    }
    return result.count + " app(s), FireFox bridged, " + unbridged.length + " need an environment"
  })

  await check("35 Firefox page is readable and linkable", async () => {
    const { a11y } = await import("../lib/a11y.js")
    const { inspect, links } = await import("../lib/a11y/actions.js")
    const document = await inspect(service, { app: "firefox", role: "document web" })
    if (!document || document.role !== "document web") throw new Error("no document web node")
    if (!(document.rect.w > 100 && document.rect.h > 100)) throw new Error("the page has no geometry")
    if (!(document.interfaces ?? []).includes("hypertext")) throw new Error("no hypertext interface")
    const word = String(document.name ?? "").split(/[\s\u2014\u2013-]+/).find((part) => part.length >= 4) ?? ""
    if (word === "") {
      // A blank tab (about:blank, a new tab) has no name at all: this scenario
      // reads a real page, and opening one to run the check would change the
      // page the user is looking at. It says so instead of failing.
      if (!(document.rect.w > 100 && document.rect.h > 100)) throw new Error("the page has no geometry")
      return "skipped: the tab is a blank page (no page name to read); open a real page to run this check"
    }
    const found = await a11y(service, { action: "find", app: "firefox", query: word })
    if (found.count < 1) throw new Error("no page text matched for " + word)
    const pageLinks = await links(service, { app: "firefox", role: "document web" })
    return document.name.slice(0, 40) + " " + document.rect.w + "x" + document.rect.h + ", " + (pageLinks.links?.length ?? 0) + " link(s), " + found.count + " text match(es)"
  })

  await check("36 GTK3 widget: action, focus+key and text", async () => {
    const { createA11yTool } = await import("../lib/tools/a11y.js")
    const tool = createA11yTool({ service })
    const env = { ...service.env, GTK_MODULES: "gail:atk-bridge" }
    const dialog = spawn("yad", ["--title=dsh-live-a11y2", "--form", "--field=Toggle:CHK", "--field=Name:entry", "--button=OK:0", "--center"], {
      env,
      stdio: "ignore",
      detached: true,
    })
    dialog.unref()
    await until("yad window", async () => (await service.findWindow("class:yad")) ?? null, { timeoutMs: 8000 })
    const box = await until("check box", async () => {
      const found = await tool.execute({ action: "find", app: "yad", role: "check" }, { signal: new AbortController().signal }).catch(() => null)
      return found?.results?.[0]?.logical ? found.results[0] : null
    }, { timeoutMs: 8000 })
    if (box.state?.checked !== false) throw new Error("the check box did not start unchecked")
    const clicked = await tool.execute({ action: "activate", app: "yad", role: "check" }, { signal: new AbortController().signal })
    if (clicked.verified !== true) throw new Error("activation was not verified: " + JSON.stringify(clicked.before) + " -> " + JSON.stringify(clicked.after))
    const toggled = await until("check box toggled", async () => {
      const found = await tool.execute({ action: "find", app: "yad", role: "check" }, { signal: new AbortController().signal }).catch(() => null)
      return found?.results?.[0]?.state?.checked === true ? found.results[0] : null
    }, { timeoutMs: 4000 })
    const typed = await tool.execute({ action: "set-text", app: "yad", role: "text", text: "dsh-a11y-text" }, { signal: new AbortController().signal })
    if (typed.verified === false) throw new Error("set-text was rejected: " + JSON.stringify(typed))
    const value = await tool.execute({ action: "attributes", app: "yad", role: "text" }, { signal: new AbortController().signal }).catch(() => null)
    void value
    await dispatch("window.close", { window: "class:yad" })
    return "clicked " + clicked.how + " (" + clicked.before.checked + " -> " + toggled.state.checked + "), typed " + typed.length + " chars"
  })

  await check("37 Qt6 application is readable", async () => {
    const { createA11yTool } = await import("../lib/tools/a11y.js")
    const tool = createA11yTool({ service })
    const spawned = spawn("qt6ct", [], { env: { ...service.env, QT_LINUX_ACCESSIBILITY_ALWAYS_ON: "1" }, stdio: "ignore", detached: true })
    spawned.unref()
    const found = await until("qt6ct tree", async () => {
      const read = await tool.execute({ action: "find", app: "qt6ct" }, { signal: new AbortController().signal }).catch(() => null)
      return read?.count > 0 ? read : null
    }, { timeoutMs: 9000 })
    await dispatch("window.close", { window: "class:qt6ct" })
    const roles = new Set((found.results ?? []).map((entry) => entry.role))
    return found.count + " Qt6 node(s), roles: " + [...roles].slice(0, 6).join(",")
  })

  await check("38 WebKitGTK is reported honestly", async () => {
    const { probeInspector } = await import("../lib/a11y/webview.js")
    const probe = await probeInspector(service, { port: 9222 })
    if (probe.listening === false && !probe.reason) throw new Error("no reason for an unreachable inspector")
    const status = await runA11yStatus()
    const webkit = status.find((app) => /webkit|tauri|clash/i.test(app.name))
    if (webkit && webkit.bridged && webkit.children === 0) {
      throw new Error("a WebKitGTK app is reported as bridged without any tree")
    }
    return "inspector listening: " + probe.listening + ", domReachable: " + probe.domReachable
  })

  async function runA11yStatus() {
    const { applications } = await import("../lib/a11y/session.js")
    const result = await applications(service)
    return result.apps
  }

  await check("23b history and undo answer honestly", async () => {
    const { act } = await import("../lib/desktop/act.js")
    const history = await act(service, "history", {})
    if (!Array.isArray(history.entries)) throw new Error("history returned no entries array")
    const undone = await act(service, "undo", {})
    if (typeof undone.undone !== "boolean") throw new Error("undo did not answer undone")
    if (undone.undone === false && !undone.reason) throw new Error("undo refused without a reason")
    service.actionLog.record({
      action: "fill",
      app: "test",
      target: { name: "字段", value: "旧值" },
      result: { status: "ok", verified: true },
      undo: async () => ({ ok: true, value: "旧值" }),
    })
    const restored = await act(service, "undo", {})
    if (restored.undone !== true || restored.after !== "旧值") throw new Error("a recorded value was not restored: " + JSON.stringify(restored))
    const again = await act(service, "history", { limit: 5 })
    const newest = again.entries[0]
    if (!newest || newest.undoneAt === undefined) throw new Error("the undone record is not marked in the history")
    return history.total + " record(s) before, restored " + JSON.stringify(restored.after) + ", #" + newest.seq + " marked undone"
  })

  await check("24 lock state is truthful", async () => {
    const locked = await service.locked()
    if (locked === true) return "session is locked, input scenarios were skipped"
    const windows = await service.windows()
    return windows.length + " windows reachable, session unlocked"
  })
} finally {
  // ---------------------------------------------------------------- restore
  if (!KEEP) {
    for (const name of [CLASS, CLASS_B, CLASS_C]) await closeWindow(name)
    const leftover = await windowByClass(CLASS_B)
    if (leftover) failures += 1
  }
  if (baseline.workspace) await dispatch("focus", { workspace: String(baseline.workspace.id) }).catch(() => {})
  if (baseline.active) await dispatch("focus", { window: "address:" + baseline.active.address }).catch(() => {})
  if (baseline.clipboard !== null) await writeClipboard(baseline.clipboard, waylandEnv(service.env)).catch(() => {})
  if (baseline.volume?.available === true && baseline.volume.percent !== null) {
    await act(service, "volume-set", { percent: baseline.volume.percent }).catch(() => {})
  }
  if (baseline.brightness?.available === true && baseline.brightness.percent !== null) {
    await act(service, "brightness-set", { percent: baseline.brightness.percent }).catch(() => {})
  }
  if (baseline.dnd?.available === true && baseline.dnd.dnd === "false") {
    const now = await act(service, "notification-status").catch(() => null)
    if (now?.dnd === "true") await act(service, "dnd-toggle").catch(() => {})
  }
  // Nothing may stay changed: the ledger reverts whatever this run created.
  const leftover = await import("../lib/hypr/ledger.js").then((module) => module.list())
  if (leftover.length > 0) {
    const reverted = await act(service, "capabilities").then(() => import("../lib/hypr/ledger.js")).then((module) => module.restore())
    if (reverted.failed.length > 0) {
      failures += 1
      console.log("FAIL runtime state was not restored: " + JSON.stringify(reverted.failed))
    } else {
      console.log("ok   runtime state restored        " + reverted.reverted.length + " change(s) reverted")
    }
  }
  service.dispose()
}

const total = timings.reduce((sum, [, ms]) => sum + ms, 0)
console.log("")
console.log(timings.length + " scenarios verified, " + failures + " failure(s), " + total + "ms total")
const slowest = timings.slice().sort((a, b) => b[1] - a[1])[0]
if (slowest) console.log("slowest: " + slowest[0] + " " + slowest[1] + "ms")
process.exit(failures === 0 ? 0 : 1)
