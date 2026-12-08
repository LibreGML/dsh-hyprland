# dsh-hyprland

**38 tools that drive a Hyprland desktop like a person at the keyboard** — and, without a keybinding,
read the screen, click by element identity, inject real pointer and keyboard input, record the screen, switch
audio devices, drive Firefox pages, **read the whole Firefox profile (open tabs, form history, cookies)**,
arrange windows, sample pixels, and refuse a destructive control before it is clicked.

Author: 葛墨林 · Blog https://libregml.github.io · Configuration reference https://github.com/LibreGML/ArchConfig

```bash
dsh plugin --profile web add dsh-hyprland
```

---

## Why this exists

A screenshot plus "click at 412,308" is the slow way: the model pays for an encode, a transfer and a vision
pass, and still guesses a coordinate that moves when the layout changes. This plugin answers **what the screen
says and which control is which** in one accessibility walk (about 0.3 s warm), and clicks by the control's
**identity** — then reports whether the click actually landed.

| | Screenshot loop | This plugin |
| --- | --- | --- |
| Cost per look | 0.3-2 s + a vision pass | **150-400 ms** |
| Click target | a coordinate you guessed | **an element id** |
| After the click | compare two images | **`expect` returns `verified`** |
| No tree (a game, a video) | still works | `hypr_look` / `hypr_pixel` |

---

## Seeing the screen

- **`hypr_read`** — visible text in reading order, actionable elements (id / role / name / state / rect) and
  tables (headers plus rows) in **one call**; Firefox pages come from the DOM, native windows from AT-SPI.
- **`hypr_look`** — a magnified view with a labelled grid and cursor, markers, rectangles and a measure,
  reporting the image-pixel to logical-coordinate mapping.
- **`hypr_overview`** — every visible window as one labelled contact sheet.
- **`hypr_pixel`** — the composited colour at points or over a rectangle, up to 64 points in one capture
  (blur and opacity included).
- **`hypr_capture`** — a screenshot with the exact `frame` and `scale` that maps a pixel to a click.

## Recording, with limits that actually stop it

- **`hypr_record`** — `mp4` / `mkv` / `webm`, a monitor or a region in logical coordinates, audio alongside.
- **It always names its output**: with two monitors `wf-recorder` asks on stdin which one to capture, which looks
  exactly like a normal recording — so every session names its output instead of hanging.
- **`record.maxDurationMs` / `record.maxBytes`** stop it unattended and say **which limit fired**
  (`autoStopped` + `stopReason` + `stopLimit`), instead of an unattended recording running all night.
- **A codec the container cannot hold is refused before starting**, with the codecs it can hold (`webm` + `libx264`).
- **`stop` reads the file back with ffprobe** — codec, size, fps, duration — so "it recorded" is a fact, not a hope.
- **Measured**: webm + VP9, mkv + H.264 and mp4 + H.264 all produced playable files (`ffmpeg -f null -` decoded
  with no error); 2.5 s limit stopped at 2667 ms; 400 KiB limit stopped at 524336 bytes.

## Audio devices, on any sink or source

- **`hypr_act`** — `audio-sinks` / `audio-sources` list **id / name / description / level / mute / default**
  for every device, and `audio-set-default` switches the output or the input.
- **Mute is a tri-state**: `mute:true` really mutes and `false` really unmutes — it does not toggle, so muting a
  muted sink does not unmute it.
- **Volume is clamped to 0-100** on both backends, and a step past either end reports the clamp instead of
  `delta:+200` walking from 53 % to 253 %.
- **A selector that matches two devices is an error with the candidates**, never a guess at the first one.

## The Firefox profile, read straight from disk

Firefox publishes none of this to a page — `window.Places` and `ChromeUtils` are undefined in content context and
`about:` pages cannot be navigated to remotely — so the profile files are the only way in. Every database is
**copied first** (it is locked while Firefox runs) and every read is **read-only**.

- **`hypr_bookmarks`** — folders with counts, bookmarks with folder path and visit count, search by title or URL,
  and `open` reports `navigatedTo`: the URL after a redirect (a bookmark can redirect, and the old URL will not).
- **`hypr_history`** — the visit log newest first (**microsecond** timestamps), `dedupe` one row per URL,
  `pages` sorted by visit count or `frecency` (what the address bar ranks by), `since`/`until` as `2h` or
  `2026-12-01`.
- **`hypr_firefox`** — **the tabs open right now** (`mozLz4`, decoded in plain JS: 8-byte magic, 4-byte size,
  LZ4 raw block — the `lz4` CLI rejects it), form history, `prefs.js`, site permissions, cookies, addons, stored
  icons, per-site zoom, certificate overrides.
- **`cookies` leaves out the value by default**, because a value is a credential; `includeValues:true` is the
  explicit opt-in.
- **Passwords are never readable**, because `logins.json` is encrypted.
- **Measured on one machine**: 3610 visits / 1705 URLs, 1244 form entries, 368 preferences, 654 cookies, 35 addons,
  1263 favicons, 7 zoom levels, 1 certificate override.

## Driving a Firefox page

- **`hypr_browser`** — 25 actions over WebDriver BiDi: `tree` returns **real DOM elements**, `text` / `find` /
  `tables`, `click` / `fill` / `type` / `key` / `select-option` / `check` / `scroll` / `hover` /
  `wait` / `evaluate`.
- **`fill` uses the native setter and reads the value back**, because writing `input.value` directly leaves React
  and Vue with stale state.
- **Clicks are verified by a DOM mutation**, not by a screenshot comparison.
- **`prompt` answers a native `alert` / `confirm` / `prompt`** — Firefox dismisses them by default, which
  silently cancels whatever the page asked.
- **Named keys are sent by code point** (`Enter` = `\uE007`); a label was refused by Firefox.

## Acting

- **`hypr_input`** — pointer move / click / drag / scroll through a real Wayland virtual pointer (hit testing, focus
  and window dragging all apply), key combinations, Chinese text, a cursor parked in a screen corner.
- **`target` clicks by element id**, re-checks that the id still names the same control, and **`expect` returns
  `verified`** — one round trip instead of click, screenshot, compare.
- **`modifiers:["SUPER"]` with `kind:"drag"`** moves a floating window and lands within 1 px.
- **`hypr_a11y`** — GTK / Qt / Firefox accessibility trees, 21 actions, including whether a page content is
  published at all.

## The desktop itself

- **`hypr_devtools`** — 13 actions: the Firefox DevTools backend over its own protocol (RDP, port 6000):
  `status`, `tabs`, `target`, `network` (every request with its headers, bodies, cookies, timings, sizes,
  cache and ServiceWorker state, redirect, initiator and stack), `request`, `har` (HAR 1.2), `console`,
  `evaluate` (the value is read back, not just its resultID), `cookies` (what the page itself can read),
  `replay` (re-send a recorded request with overridden method, headers or body, or inside the page with the
  live session attached), `clear`, and `start`/`stop` for an instance with its own profile. A field the
  backend did not report is `null` and listed in `unavailable`, never 0.
- **`hypr_dom`** — 6 actions: the complete DOM and its complete styles — `tree` (every node, shadow roots
  included, with the exact count and whether it was truncated), `node`, `computed` (the WHOLE CSSOM property
  list, not a chosen set), `styles` (every matching rule with its source file and line, and which declaration
  was overridden by which), `sheets`, `query` (as `querySelectorAll` matches it).
- **`hypr_http`** — 3 actions: raw HTTP to a target that is not a browser page, byte for byte —
  `request` (any method, header or body; redirects are NOT followed by default because the 302 of an
  accepted login is the evidence, and a `Content-Length` is written because a CGI gateway answered 500
  without one), `brute` (a user and a password list from inline text, `@file` or `{a,b}`/`{1..9}`, with a
  concurrency, a delay and a per-second ceiling, judged by status, regex, length delta against a measured
  baseline, session cookie, Location or response header, with `failureStatus`/`failureRegex` as a
  refutation), and `login` (one form submission that keeps its session cookie for the next call). A hit
  shows the password, a miss is masked.
- **`hypr_state`** — monitors, workspaces, windows, focus, devices, binds, layers, submap, cursor, 44 animations
- **`hypr_snapshot`** — 5 actions: save where the windows are, diff against a snapshot, and put them back one
  window at a time; it only rearranges windows that still exist, because the compositor cannot reopen a closed
  application
- **`hypr_system`** — 8 actions: battery percentage and remaining time, load average, memory and swap, thermal
  zones, disk usage, uptime, and the heaviest processes, all read from `/proc` and `/sys`; nothing is installed
  and nothing is granted, and a desktop with no battery answers `available:false` with the reason
  (14 overridden), workspace rules, decorations, global shortcuts; **reads cached against event generations, not a timer**
  (measured: a new window showed up immediately, a closed one disappeared immediately).
- **`hypr_window`** — 29 actions: focus, close, float, fullscreen (and read its state), pin, pseudo-tile, centre,
  move, resize, swap, groups (including group lock), z-order, properties (**read and write**), signals.
- **`hypr_workspace`** — focus, create, rename, move windows, swap monitor workspaces, special workspaces.
- **`hypr_config`** — 400+ options, window / workspace / layer / monitor rules, runtime binds; every change is
  undoable and nothing is written to `~/.config/hypr`.
- **`hypr_keys`** — read *your* Hyprland config, binds and user scripts, and run one bind.
- **`hypr_layout`**, **`hypr_monitor`**, **`hypr_bar`**, **`hypr_lock`**, **`hypr_tray`**, **`hypr_clipboard`**.

## System actions, without a keybinding

- **`hypr_act`** — 54 actions, every one implemented against the backend that actually exists on this machine
  (wpctl, pamixer, playerctl, brightnessctl, rfkill, swaync, awww): volume, microphone, media, brightness, keyboard
  backlight, airplane mode, touchpad, keyboard layout, notifications, do-not-disturb, wallpaper, colour pick, screenshot,
  launcher, zoom, lock, suspend, power.
- **`capabilities`** names every program still missing before an action fails, instead of a bare `NOT_SUPPORTED`.
- **`history`** is a semantic log of UI actions, and **`undo`** puts back the newest value this plugin wrote —
  anything the server already acted on is reported as not undoable.
- **Your keybindings are never read**: more than 400 dispatchers exist and a config may rebind every one of them, so the
  action is read from the compositor itself.

## Honest boundaries

- **`snap` on Hyprland 0.57.2 is silently ignored** — an existing window, a new window, `float` plus `snap` and
  `hyprctl keyword windowrule` all changed nothing, so `hypr_window` has no snap action rather than one that pretends.
- **Only workspace rules can be listed**: `hyprctl` answers `unknown request` for `windowrules` and `layerrules`,
  and a rule cannot be removed once it is added.
- **A layer surface cannot be clicked**: a Wayland layer surface is not a window.

## Safety

- **A destructive control** (delete / remove / clear / reset / uninstall / log out) is **refused without `confirm:true`**,
  and the page does not change.
- **Select-all on a table with more than one row** is refused by default.
- **Exiting Hyprland, SIGKILLing a window, clearing a live lockscreen and power actions** each need their own gate —
  all five default to closed.
- **Every runtime change** is recorded in a durable ledger and restored after a restart; nothing is ever written to
  `~/.config/hypr`.


## Waiting and the escape hatches

- **`hypr_wait`** — 9 actions: wait for pixels to settle (`settle`), a window to appear or go, a layer surface
  (`layer` / `layer-gone`), text, a native dialog (`modal`) or a field to read back a value. **A timeout is an
  answer**, not an error (`settled:false` / `matched:false`).
- **`hypr_events`** — `recent` returns buffered compositor events, `wait` resolves the moment one matches (no polling)
  and can attach a fresh snapshot, `send` delivers an event to every client listening. Field filters: class, title,
  address, workspace, monitor, and a regular expression over the payload.
- **`hypr_app`** — `status` reports what this machine actually supports (accessibility content, browser bridge, OCR,
  the toolkit each application uses and the exact environment it needs); `relaunch` restarts an application with that
  environment and, with `a11y:true`, adds the switch an Electron or Gecko stack needs to expose a tree;
  `probe-webview` reports whether the WebKit inspector answered, not just whether its port was open.
- **`hypr_exec`** — `run` launches through the compositor so window rules apply (or `argv` directly and returns the
  pid), `notify` pushes a notification, and the compositor-level switches nothing else covers: `force_renderer_reload`
  after a screen-size or scale change, `force_idle`, and `release_input_capture` for an input grab a stuck client holds.
- **`hypr_lua`** — runs a Lua function body inside Hyprland's **own persistent state** (the same state the user's
  config has), so every `hl.*` API is reachable. This is the escape hatch for anything the typed tools do not cover.
- **`hypr_help`** — the built-in reference: the coordinate model, the dispatcher table, window/workspace rules, event
- **`hypr_audio`** — 2 actions: Record from the microphone.
- **`hypr_camera`** — 6 actions: Drive the camera: "list" shows every video device, "info" shows the formats and sizes one device answers, "controls" shows the writable settings (brightness, contrast, white balance), "photo" takes one image, "record" records a bounded video, and "burst" takes several images at an interval.
- **`hypr_send`** — 3 actions: Send files to a chat client the way a person does it by hand:put the file list on the clipboard (`text/uri-list`, what a file manager copy leaves),focus the chat window, and press Ctrl+V into it.`action:"files"` does the whole path and reports which steps ran.`action:"windows"` lists the chat windows that are open, by class or title.`action:"dry-run"` names the steps and the window without touching anything.A file whose path is not here is refused BEFORE the clipboard changes.`paste_once:true` serves one paste and exits, so an empty clipboard after thepaste is the confirmation; the default keeps the selection, as a file manager does.Nothing here is typed into the field: a path typed as text is sent as a message.\n
  names, and the per-layout message vocabulary. **Ask it instead of guessing at an unfamiliar dispatcher.**

## Requirements

Hyprland 0.40 or newer, a Wayland session, `grim` for captures, `python3` with `gi.repository.Atspi` for
accessibility, and `wf-recorder` for recording. Missing programs are named by `hypr_act { action: "capabilities" }`.

## More

- Module index: [docs/modules.md](docs/modules.md)
- Tool reference: [docs/tools.md](docs/tools.md)
- Developer guide: [docs/developers.md](docs/developers.md)
- Errors: [docs/errors.md](docs/errors.md)

## License

GPL-3.0-only
