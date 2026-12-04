# dsh-hyprland

Drive a Hyprland desktop from DeepSeek Harness: read what the screen says and which control is which, click by element identity, inject real pointer and keyboard input, record the screen, list and switch audio devices, drive Firefox pages (DOM elements, key presses and native dialogs), arrange windows and workspaces, sample pixels, and refuse a destructive control before it is clicked.

Author: 葛墨林 · Blog https://libregml.github.io · Configuration reference https://github.com/LibreGML/ArchConfig

## Features

**Seeing the screen**
- `hypr_read` — visible text in reading order, actionable elements (id / role / name / state / rect) and tables (headers plus rows) in one call; Firefox pages come from the DOM, native windows from AT-SPI
- `hypr_look` — a magnified view with a labelled grid and cursor, markers, rectangles and a measure, reporting the image-pixel to logical-coordinate mapping
- `hypr_overview` — every visible window as one labelled contact sheet
- `hypr_pixel` — the composited colour at points or over a rectangle, up to 64 points in one capture
- `hypr_capture` — a screenshot with the exact `frame` and `scale` that maps a pixel to a click
- `hypr_record` — record the screen through wf-recorder: `mp4`/`mkv`/`webm`, a monitor or a region, audio alongside; `record.maxDurationMs`/`maxBytes` stop it and say which limit fired; ffprobe reads the codec, size, fps and duration back
- `hypr_bookmarks` — read the Firefox profile's bookmarks from `places.sqlite` (folders, titles, URLs, visit counts), search by folder or title, and open one; read only, never a write
- `hypr_history` — read the Firefox profile's history from `places.sqlite`: the visit log newest first (dedupe per URL), the pages by visit count or `frecency`, search by title or host, and open one; read only
- `hypr_firefox` — read the rest of the Firefox profile: **the tabs open right now** (mozLz4, decoded in plain JS), the form history, preferences, site permissions, cookies (no value unless asked), addons, stored icons, per-site zoom and certificate overrides; read only

**Acting**
- `hypr_input` — pointer move/click/drag/scroll, key combinations, Chinese text, a cursor parked in a screen corner and a key handed to a submap; click by element id, wait for the expected text and report `verified`
- `hypr_browser` — read and drive a Firefox page over WebDriver BiDi: **tree returns real DOM elements**, text / find / tables, click / fill / type / key (by code point) / select-option / check / scroll / hover / wait / **prompt (native dialogs)** / evaluate; `enable` restarts Firefox with the debugging port and reopens the page
- `hypr_a11y` — read and operate GTK / Qt / Firefox accessibility trees: apps / tree / find / text / tables / ensure / activate / set-text / type / value / select / focus / scroll-to / links / document / attributes
- `hypr_clipboard` — read and write the Wayland clipboard and cliphist history, decode one entry

**Desktop**
- `hypr_state` — monitors, workspaces, windows, focus, devices, binds, layers, submap, cursor, animation configuration, workspace rules, window decorations, global shortcuts; reads cached against event generations
- `hypr_tray` — the tray icons a bar hosts and the menus they own over DBus, with one entry triggered by label (a synthetic click cannot open an application-owned menu)
- `hypr_window` — focus, close, float, fullscreen (and read its state), bring to top, swallow, pin, pseudo-tile, centre, move, resize, swap, group (including group lock), z-order, properties (read and write), signals
- `hypr_workspace` — focus, create, rename, move windows, swap monitor workspaces, special workspaces
- `hypr_layout` — read or set the layout, send a layout message, scroll a scrolling tape
- `hypr_monitor` — read, focus, DPMS, configure a monitor, create a fake output

**System actions (no keybind needed)**
- `hypr_act` — volume and microphone **on any device** (`audio-sinks`/`audio-sources`/`audio-set-default`, mute as a tri-state `volume-mute`/`volume-unmute`/`volume-toggle`), media, brightness, keyboard backlight, airplane mode, touchpad, keyboard layout, notifications, dismissing them, do-not-disturb, wallpaper, colour pick, screenshot, launcher, zoom, lock / suspend / power
- `hypr_act { action: "history" }` — a semantic log of UI actions: window, control label, role, outcome, URL / row count / selection, plus a text snapshot taken before a destructive click
- `hypr_act { action: "undo" }` — puts back the newest value this plugin itself wrote (text, checkbox state, select option); anything the server already acted on is reported as not undoable

**Discovery and debugging**
- `hypr_keys` — read the owner's Hyprland config, binds and user scripts, and run one bind
- `hypr_config` — read and change runtime options, window/workspace/layer rules, binds, global shortcuts and submaps; every change is undoable and nothing is written to the config
- `hypr_events` — read recent events, wait for one, or **send one** to the applications listening
- `hypr_wait` — wait for a window, layer, text, dialog, field value or a settled screen
- `hypr_app` — application status, environment, relaunch, and the accessibility / browser / OCR capability report
- `hypr_bar` — read bar layers and module labels, hide, show or reload
- `hypr_exec` — launch an application through the compositor, send a notification, force a renderer reload, force idle, or release an input capture a client holds
- `hypr_lock` — session lock state, lock, clear a crashed lock
- `hypr_lua` — evaluate code in Hyprland's persistent Lua state
- `hypr_help` — coordinates, dispatchers, rules, events, selectors and layouts reference

## Install

```bash
dsh plugin --profile web add dsh-hyprland
```

Needs Hyprland 0.40 or newer, a Wayland session, `grim` for captures, and `python3` with `gi.repository.Atspi` for accessibility.

## Configuration

```yaml
hyprland:
  browser:
    port: 9222        # Firefox Remote Agent port
    allowEval: true    # evaluate is available by default
  safety:
    allowExit: false   # the five gates below stay closed
    allowKill: false
    allowUnlock: false
    allowPower: false
    allowBulkSelect: false
  dryRun: false
```

## Safety

- A destructive control (delete / remove / clear / reset / uninstall / log out) is refused without `confirm: true`, and the page does not change
- Select-all on a table with more than one row is refused by default
- Exiting Hyprland, SIGKILLing a window, clearing a live lockscreen and power actions need their own gate
- Every runtime change is recorded in a durable ledger and restored after a restart; nothing is ever written to `~/.config/hypr`

## More

- Module index: [docs/modules.md](docs/modules.md)
- Tool reference: [docs/tools.md](docs/tools.md)
- Developer guide: [docs/developers.md](docs/developers.md)

## License

GPL-3.0-only
