# dsh-hyprland

**A computer-use plugin for Hyprland, built for DeepSeek Harness.**

[![Listed on dsh-plugin.org](https://dsh-plugin.org/badges/listed.svg)](https://dsh-plugin.org/plugins/libregml/dsh-hyprland)
[![License: GPL-3.0](https://img.shields.io/badge/LICENSE-GPL--3.0-blue?style=flat-square)](LICENSE)
[![Tools](https://img.shields.io/badge/TOOLS-30-informational?style=flat-square)](#capabilities)
[![Tests](https://img.shields.io/badge/TESTS-311%20passing-success?style=flat-square)](#verification)
[![Hyprland](https://img.shields.io/badge/HYPRLAND-0.57%2B-7aa2f7?style=flat-square)](https://hyprland.org)
[![Node](https://img.shields.io/badge/NODE-%E2%89%A522-339933?style=flat-square)](https://nodejs.org)

Reads the screen as **text and elements** instead of pixels, clicks by **element identity** instead of
coordinates, drives **the page inside Firefox** over WebDriver BiDi, and refuses a destructive control
before the pointer moves. 30 tools, no keybindings required, no side effects on your desktop config.

---

## Capabilities

The core is one loop: **read the screen, act on what you read, verify it landed**. Everything else is
ordered by how soon that loop needs it.

### 1. Read the screen

| Tool | Actions | Returns |
| --- | --- | --- |
| `hypr_read` | — | Visible text in reading order, actionable elements (id / role / label / state / rect) and tables (headers + rows) in **one call**; the DOM is preferred, AT-SPI is the fallback |

### 2. Act on what you read

| Tool | Actions | Guarantees |
| --- | --- | --- |
| `hypr_input` | `pointer` `key` `text` `scroll` (4) | Real virtual-pointer input and keyboard combinations; `target` clicks by element id, `expect` waits for the result and reports `verified`; `modifiers:["SUPER"]` with `kind:"drag"` moves a floating window (within 1 px) |

### 3. Know what exists

| Tool | Actions | Notes |
| --- | --- | --- |
| `hypr_state` | sections: `summary` `version` `monitors` `workspaces` `windows` `activewindow` `activeworkspace` `layers` `devices` `binds` `submap` `cursor` `configerrors` `plugins` `animations` `workspacerules` `decorations` `globalshortcuts` `layouts` `input` `pointer` `instances` `raw` | Reads are cached against event generations, not a timer |
| `hypr_window` | `focus` `close` `kill` `float` `fullscreen` `pin` `pseudo` `center` `move` `resize` `swap` `cycle_next` `tag` `clear_tags` `group_toggle` `group_next` `group_prev` `group_active` `group_lock` `group_move` `zorder` `set_prop` `signal` `deny_from_group` `bring_to_top` `fullscreen_state` `toggle_swallow` `group_lock_active` `get_prop` (29) | Coordinate moves are eased and only apply to floating windows |
| `hypr_workspace` | `focus` `create` `rename` `move` `move_window` `swap_monitors` `toggle_special` `change_id` (8) | Special (scratchpad) workspaces use `special:name` |

### 4. When there is no tree: pixels

| Tool | Actions | Returns |
| --- | --- | --- |
| `hypr_look` | — | A magnified capture with a labelled grid, cursor, markers, rectangles and a measure; reports the image-pixel to logical-coordinate mapping |
| `hypr_capture` | — | A screenshot plus the exact `frame` and `scale` that turns an image pixel into a click coordinate; over `capture.maxBytes` fails with `CAPTURE_TOO_LARGE` |
| `hypr_record` | `start` `stop` `status` (3) | Record the screen through wf-recorder: `start` opens a session and names its output (wf-recorder otherwise asks on stdin which monitor), `stop` sends SIGINT and reads the file back with ffprobe, `status` reports the running one |
| `hypr_bookmarks` | `list` `search` `open` `profiles` (4) | Read the Firefox profile's bookmarks from places.sqlite: `list` returns the folders and bookmarks, `search` matches a title or URL, `open` navigates to one; reading only, because a write would race with the running Firefox |
| `hypr_history` | `visits` `pages` `search` `open` `profiles` (5) | Read the Firefox profile's history from places.sqlite: `visits` returns the visit log newest first, `pages` the URLs by visit count or frecency, `search` matches a title or host, `open` navigates to one; read only |
| `hypr_firefox` | `profile` `session` `formhistory` `prefs` `permissions` `cookies` `extensions` `favicons` `zoom` `certificates` (10) | Read the rest of the Firefox profile: the tabs open right now (mozLz4), the form history, the preferences, site permissions, cookies (values only with `includeValues`), addons, stored icons, per-site zoom and certificate overrides; read only |
| `hypr_pixel` | — | The composited colour at one point or a rectangle, up to 64 points per capture, blur and opacity included |
| `hypr_overview` | — | Every visible window as one contact sheet, each cell labelled with class, title and geometry |

### 5. The page inside Firefox

| Tool | Actions | Guarantees |
| --- | --- | --- |
| `hypr_browser` | `status` `enable` `attach` `detach` `tabs` `select` `tree` `text` `find` `tables` `click` `fill` `type` `key` `select-option` `check` `scroll` `hover` `wait` `evaluate` `open` `reload` `back` `forward` `prompt` (25) | Firefox pages over WebDriver BiDi: clicks are real pointer actions verified by a DOM mutation, `fill` uses the native setter and reads the value back |

### 6. Other toolkits' trees

| Tool | Actions | Notes |
| --- | --- | --- |
| `hypr_a11y` | `apps` `tree` `find` `text` `tables` `ensure` `inspect` `activate` `set-text` `type` `value` `select` `focus` `scroll-to` `links` `link-targets` `table` `document` `attributes` `hover` `wait` (21) | The GTK / Qt / Firefox accessibility tree: roles, labels, text, exact rectangles, and whether a page content is published at all |
| `hypr_tray` | `status` `menu` `click` (3) | Status-notifier items a bar hosts, their dbusmenu entries, and triggering one by label |

### 7. System actions, without keybindings

| Tool | Actions | Notes |
| --- | --- | --- |
| `hypr_act` | `capabilities` `history` `undo` `volume-status` `volume-up` `volume-down` `volume-set` `volume-mute` `volume-unmute` `volume-toggle` `mic-status` `mic-mute` `mic-unmute` `media-status` `play-pause` `media-next` `media-previous` `media-stop` `brightness-status` `brightness-up` `brightness-down` `brightness-set` `kbd-brightness-status` `kbd-brightness-up` `kbd-brightness-down` `kbd-brightness-set` `airplane-status` `airplane-toggle` `touchpad-status` `touchpad-toggle` `touchpad-enable` `touchpad-disable` `keyboard-layout-status` `keyboard-layout` `dismiss-notification` `audio-sinks` `audio-sources` `audio-set-default` `notify` `notification-status` `notification-panel-toggle` `dnd-toggle` `wallpaper-status` `wallpaper-set` `wallpaper-random` `color-pick` `screenshot` `launcher` `launcher-close` `zoom-toggle` `screen-lock` `suspend` `poweroff` `reboot` (54) | Each action is implemented against the backend that exists (wpctl, pamixer, playerctl, brightnessctl, rfkill, swaync, awww) — your keybindings are never read |
| `hypr_keys` | `configs` `list` `press` `scripts` `script` (5) | Reads *your* Hyprland config, bindings and scripts, and can run one binding |
| `hypr_exec` | `run` `notify` `force_renderer_reload` `force_idle` `release_input_capture` `no_op` (6) | Launch through the compositor (window rules apply) or push a notification |
| `hypr_bar` | `status` `toggle` `reload` (3) | Reads bar layers and module labels; hiding and reloading is signal-driven |
| `hypr_lock` | `status` `lock` `clear` (3) | `clear` only clears a crashed lockscreen, never a live one |
| `hypr_clipboard` | `get` `set` `paste` `history` `decode` `types` (6) | The Wayland clipboard and cliphist history; `paste` holds the clipboard until the client has read it |

### 8. Recording and audio devices

| Tool | Actions | Returns |
| --- | --- | --- |
| `hypr_record` | `start` `stop` `status` (3) | Record the screen through **wf-recorder**: `start` opens a session and **must name its output**, `stop` sends SIGINT and **reads the file back with ffprobe** (codec / size / fps / duration / bytes), `status` reports the running one |
| `hypr_act` | `audio-sinks` `audio-sources` `audio-set-default` `volume-*` `mic-*` | **List, switch and address any device**: wpctl first, pactl second; `mute` is a tri-state where `false` really unmutes |

**Measured recording capability**

- **Three containers**: `mp4` / `mkv` / `webm`; webm + VP9, mkv + H.264 and mp4 + H.264 all produced **playable** files (`ffmpeg -f null -` decoded with no error).
- **Codec/container check**: `webm` + `libx264` is refused before starting with `INVALID_ARGUMENT` and the list of codecs it can hold.
- **Stops itself**: `record.maxDurationMs` and `record.maxBytes` fire (measured 2.5 s → 2667 ms; 400 KiB → 524336 bytes), and `status` reports `autoStopped` + `stopReason` + `stopLimit`.
- **Region capture**: `-g 'x,y WxH'` in logical coordinates (400×300 logical → 500×374 physical).
- **Audio alongside**: `audio:true` records h264 + aac 2ch; `audioDevice` without `audio` is refused instead of silently recording no sound.
- **No overwrite**: millisecond file names, so two starts in one second never collide.

**Audio devices**: `audio-sinks` / `audio-sources` return **id / name / description / level / mute / default** for every device; the selector matches id → name → description → substring, and two matches **are an error with the candidates**, never a guess at the first.
### 9. Observe and wait

| Tool | Actions | Notes |
| --- | --- | --- |
| `hypr_wait` | `settle` `window` `gone` `layer` `layer-gone` `a11y` `text` `modal` `value` (9) | Waits on pixels, windows, layers, text, dialogs and field values |
| `hypr_events` | `recent` `wait` `send` (3) | Event stream with field filters; a timeout is an answer, not an error |
| `hypr_app` | `status` `enable` `disable` `env-for` `relaunch` `probe-webview` (6) | Reports what this machine supports: accessibility content, browser bridge, OCR; `relaunch` with `a11y:true` adds the switch a CEF/Gecko stack needs |

### 10. Layout and monitor

| Tool | Actions | Notes |
| --- | --- | --- |
| `hypr_layout` | `state` `set` `message` `scroll` `help` (5) | Per-workspace or global layout, live layout messages, scrolling-tape navigation |
| `hypr_monitor` | `state` `focus` `dpms` `configure` `fake_output` (5) | Mode, position, scale, transform, mirror, reserved area, VRR, colour management |

### 11. Escape hatches

| Tool | Actions | Notes |
| --- | --- | --- |
| `hypr_config` | `get` `set` `describe` `rules` `rules-list` `animations` `bind` `unbind` `binds` `reload` `errors` `global` `submap` (13) | 400+ options, window / workspace / layer / monitor rules, runtime binds — all undoable |
| `hypr_lua` | — | Runs a Lua function body inside Hyprland's own persistent state |
| `hypr_help` | `all` `computer` `pointer` `coordinates` `dispatchers` `rules` `events` `selectors` `layouts` | Built-in reference, no guessing at dispatchers |

---

## Install

> **Hyprland only.** The package declares `dsh.bundle.platforms: ["linux"]`, so a non-Linux host refuses
> the bundle outright; on a Linux desktop without Hyprland the plugin refuses to load with one clear message
> instead of registering 30 tools that can only fail.

```bash
dsh plugin --profile web add dsh-hyprland
```

Restart `dsh web`. The 30 tools and the `hyprland-control` skill appear in every new session.

**Requirements**

| Need | Why |
| --- | --- |
| Hyprland **0.57+** with the Lua configuration provider | Mutations go through `hl.dsp` / `hl.config` |
| A Wayland session | The instance signature and `WAYLAND_DISPLAY` are discovered automatically |
| `grim` | Captures |
| `wl-copy` / `wl-paste` | Clipboard and non-ASCII typing |
| `python3` + `gi.repository.Atspi` | The accessibility bridge |
| Firefox 140+ | Only for `hypr_browser` (the Remote Agent) |

No font, OCR or screenshot storage is required. The plugin writes nothing outside `~/.cache/dsh-hyprland`.

---

## Configuration

Every option is optional; defaults are defined in `lib/core/config.js`. A key that is not listed here has no effect.

```yaml
hyprland:
  # where to look
  instance: ""            # Hyprland signature; empty auto-detects
  runtimeDir: ""           # empty uses XDG_RUNTIME_DIR
  waylandDisplay: ""       # empty auto-detects
  timeouts: { socket: 2000, lua: 3000, capture: 6000, spawn: 10000 }

  # reading the screen
  capture:
    format: jpeg           # jpeg / png / webp
    quality: 80            # 1-100
    scale: 1               # 0.05-1
    dir: ""                # empty uses the plugin cache
    maxBytes: 8388608      # 1024 - 64M, over it fails
    attach: auto           # auto / always / never
    keepFiles: 50          # 0-1000
  viewer: { enabled: true, fps: 5, scale: 0.5, quality: 60 }

  # acting on the screen
  input: { enabled: true }
  keys: { config: "" }     # your Hyprland config, empty auto-discovers
  browser:
    enabled: true
    port: 9222             # 1024-65535, Firefox Remote Agent
    profile: ""            # empty auto-detects
    allowRestart: true      # allow `enable` to restart Firefox
    allowEval: true         # on: `evaluate` works with no configuration
    timeoutMs: 15000
    settleMs: 500

  # accessibility
  a11y:
    enabled: true
    allowWrite: true
    allowRelaunch: true
    autoEnable: true
    python: python3
    timeoutMs: 8000

  # events and caching
  events: { buffer: 500, reconnectMinMs: 250, reconnectMaxMs: 5000 }
  perf:   { stateCacheMs: 150, captureCacheMs: 200, rssWarnMb: 120 }

  dryRun: false

  # the five gates that are off by default
  safety:
    allowExit: false
    allowKill: false
    allowUnlock: false
    allowPower: false
    allowBulkSelect: false
    restoreOnStart: true    # restore runtime changes after a crash
```

The five `safety.*` gates are the only defaults that are off. `browser.allowEval` is **on**:
`hypr_browser { action: "evaluate" }` works with no configuration. `safety.confirmDestructive`
and `safety.requireVerified` do not exist: a destructive control always needs `confirm: true`,
and a browser write always verifies.

---

## Safety

- A control labelled delete / remove / clear / reset / uninstall / log out is **refused** without
  `confirm: true` — the pointer never moves, and the history records the refusal with a text snapshot.
- `hypr_browser` clicks are verified by a DOM mutation or a state change; `fill` reads the value back;
  a stale element id returns `STALE_ELEMENT` with candidates instead of clicking where the button was.
- Select-all on a table with more than one row is refused by default (`safety.allowBulkSelect`).
- Exiting Hyprland, SIGKILLing a window, clearing a live lock screen and power actions each need a gate.
- Runtime changes are recorded in a durable ledger and restored after a crash or restart; nothing is ever
  written to `~/.config/hypr`.

---

## Performance

Measured with `scripts/bench.mjs` on Hyprland 0.57.2 (eDP-1 1920×1080 @ scale 1.25); ranges reflect
page size and cache warmth.

| Operation | Median |
| --- | --- |
| `hypr_state` summary | **4–5 ms** |
| `hypr_browser` text / find / tables (DOM) | **4–160 ms** |
| `hypr_a11y` tree, 306 nodes (measured; `withRect:false` roughly halves it) | **400 ms / 218 ms** |
| `hypr_a11y` find (was 588–914 ms before the bridge rewrite) | **31–930 ms** |
| `hypr_a11y` text | **35–160 ms** |
| `hypr_clipboard` get | **2–4 ms** |
| `hypr_capture` / `hypr_look` | 490–860 ms (grim + encode) |
| Accessibility bridge RSS | **36 MiB** |

---

## Verification

Seven suites, all green. Nothing in them is mocked: they run against the live compositor and a real Firefox.

| Suite | Covers |
| --- | --- |
| `node --test test/` | **255** unit tests: config defaults, state cache, change feed, element registry, action log, BiDi transport, mozLz4, DOM selectors, key tables, Wayland encodings |
| `scripts/smoke.mjs` | 14 read-only connectivity checks |
| `scripts/acceptance.mjs` | **49** scenarios on real GTK / Qt windows, including safety refusals |
| `scripts/live-verify.mjs` | **41** strict scenarios, each re-read from the compositor |
| `scripts/full-verify.mjs` | **42** per-tool checks, both directions |
| `scripts/browser-verify.mjs` | **22** page-bridge scenarios against a bundled fixture |
| `scripts/reversible-verify.mjs` | **18** round trips: every action re-read from its own source of truth |
| `scripts/roundtrip-verify.mjs` | **11** full read→act→verify round trips across the four channels |

---

## Architecture

```
lib/core/      errors, config, state cache, change feed, element registry, action log, clipboard, device note, app stack
lib/hypr/      S1 requests, S2 events, instance discovery, Lua dispatch, state reads, key/text injection, recover
lib/wayland/   virtual pointer protocol and its wire format
lib/a11y/      resident AT-SPI bridge (python), typelib load, sessions, actions, web view inspect
lib/browser/   Firefox Remote Agent: BiDi transport, page session, DOM helper, sessionstore, enable
lib/safety/    destructive-action and bulk-select classification
lib/desktop/   domain capabilities: act, keys, shell, capture, look, overview, pixel, tray
lib/tools/     the 30 tool definitions
lib/read.js    cross-domain read model (DOM first, AT-SPI fallback)
lib/service.js composition root · lib/index.js plugin entry
```

Dependencies point one way only: `core → hypr / wayland / a11y / browser / safety → desktop → tools`.
`lib/core/` imports nothing above itself.

---

## Documentation

- [docs/llms.txt](docs/llms.txt) — the entry point for an assistant: where every answer lives
- [docs/index.md](docs/index.md) — the map: which file answers which question
- [docs/tools.md](docs/tools.md) — every tool: actions, all parameters with types and defaults, returns, refusals
- [docs/modules.md](docs/modules.md) — the layers, every module's exports and dependencies, "where does X live"
- [docs/symbols.md](docs/symbols.md) — every exported symbol to its file, and back
- [docs/errors.md](docs/errors.md) — every error code: what it means and what to do
- [docs/developers.md](docs/developers.md) — invariants with check commands, every configuration default, how to add a tool
- [docs/marketplace.md](docs/marketplace.md) — how the listing works, versioning, and the release flow
- [CHANGELOG.md](CHANGELOG.md) — releases, and what changed in each
- [docs/index.json](docs/index.json) — the same indexes as data, for a program

---

## Author

**葛墨林**
Blog — <https://libregml.github.io>
Configuration reference — <https://github.com/LibreGML/ArchConfig>

## License

GPL-3.0-only. See [LICENSE](LICENSE).
