# dsh-hyprland

Native, smooth control of a [Hyprland](https://hypr.land) desktop from a
[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) agent.

The model can look at the desktop, arrange windows, switch and move workspaces,
drive columns and split layouts, click and type into applications, take
screenshots, wait for events, change runtime configuration and rules, and drop
into raw Hyprland Lua for anything the typed tools do not cover.

No Hyprland-side plugin, no compiled code, no \`hyprctl\` child processes: the
plugin talks to the compositor over its own IPC sockets and its standard
Wayland virtual-pointer protocol.

## Highlights

- **Fast.** One JSON read or one Lua dispatch per request: about 0.2 ms for a
  read and about 2 ms for a mutation on a local compositor.
- **Real input.** Clicks, drags and scrolls go through
  \`zwlr_virtual_pointer_manager_v1\`, so they enter Hyprland's normal input
  pipeline: hit testing, focus, window dragging and client delivery all apply.
- **Smooth.** Floating window moves and resizes are eased at 60 Hz by default
  and always finish at the exact target.
- **Visible.** Captures run at 1:1 logical pixels and are returned to
  image-capable models as image blocks, so the agent can *see* what it did.
  An optional live viewer page streams the desktop at a few frames per second.
- **Safe.** No writes to your Hyprland configuration, no reload of your session,
  dry-run mode, and refusal to quit Hyprland or SIGKILL windows unless enabled.
- **Honest.** `hypr_state` reports whether the session is locked; input results
  then say plainly that injected events reach the lock surface, not apps.
- **Dependency-free.** The package has no runtime dependencies and imports no
  harness packages; it loads in any profile that can run Hyprland.

## Requirements

- Hyprland **0.57 or newer** with the Lua configuration provider (the only
  provider in 0.57).
- \`grim\` for screenshots, \`wl-copy\`/\`wl-paste\` for typing non-ASCII text.
- A Wayland session (the plugin discovers \`WAYLAND_DISPLAY\` and the Hyprland
  instance signature automatically).

## Install

\`\`\`sh
dsh plugin --profile web add /path/to/dsh-hyprland
\`\`\`

Restart \`dsh web\` (or let the profile plugin manager hot-apply the bundle) and
open a session. The twelve \`hypr_*\` tools and the \`hyprland-control\` skill
appear automatically.

## Tools

| Tool | What it does |
| --- | --- |
| \`hypr_state\` | Read version, monitors, workspaces, windows, layers, devices, binds, submap, cursor, config errors, plugins, layouts, input availability; \`raw\` reaches any other read command. |
| \`hypr_window\` | Focus, close, kill, float, fullscreen, pin, pseudo-tile, center, move (eased), resize, swap, cycle, tag, groups, z-order, dynamic properties, signals. |
| \`hypr_workspace\` | Switch, create, rename, move, move a window, swap monitor workspaces, toggle special workspaces, renumber. |
| \`hypr_layout\` | Inspect layouts, assign a layout per workspace or globally, send layout messages (\`colresize\`, \`splitratio\`, \`orientation*\`, \`cyclenext\`, ...). |
| \`hypr_monitor\` | Focus, DPMS, configure (mode/position/scale/transform/mirror/disabled/reserved/vrr), create or remove fake outputs. |
| \`hypr_input\` | Move, click, double-click, right/middle-click, drag, scroll (virtual pointer) and key combinations, plus text typing. |
| \`hypr_capture\` | Screenshot a monitor, window, region or the whole layout, with an exact pixel-to-layout mapping. |
| \`hypr_events\` | Recent events and event waits with field filters (no polling). |
| \`hypr_config\` | Read/write runtime options, search all 400+ options, register window/workspace/layer/monitor rules, manage binds, reload, list errors. |
| \`hypr_exec\` | Launch an application (through the compositor or directly), wait for its window, push a notification. |
| \`hypr_lua\` | Run a Lua function body in Hyprland's own state. |
| \`hypr_help\` | Embedded reference: dispatchers, rules, events, selectors, layout messages, coordinates. |

## Read first, then click

There are two ways to see the screen, an order of magnitude apart in cost:

| Way | Cost | What you get |
| --- | --- | --- |
| `hypr_capture` | capture + encode + transfer + a vision pass | an image, coordinates measured by hand |
| `hypr_read` | one accessibility walk (about 0.3 s warm) | text lines + element ids + tables |

`hypr_read` returns three things: `lines` (what the screen says), `elements` (each with an id,
role, label and state) and `tables` (headers plus rows). Then act on the id, not on a coordinate:

```json
{ "target": "el:3:7", "expect": "保存成功！" }
```

`hypr_input` re-checks that the id still names the same control (role, label, position), performs the
accessibility action, waits for the expected text and reports `verified` — or `STALE_ELEMENT` with
candidates when the page moved on.

A control whose label says delete / clear / remove / reset / log out (or a select-all on a list with
more than one row) is **refused without `confirm: true`, and nothing is clicked**.

`hypr_wait` gains `text` (appear / disappear), `modal` and `value`, so a step waits for the
state instead of sleeping.

## The Firefox page bridge (DOM, WebDriver BiDi)

Accessibility exposes the browser chrome (address bar, tabs, menus), not the page itself. The
plugin therefore also talks to the **Firefox Remote Agent** over WebDriver BiDi, which is the only
channel that can see the DOM.

```json
{ "action": "status" }
{ "action": "enable", "confirm": true }
{ "action": "text" }
{ "action": "find", "role": "button", "query": "保存" }
{ "action": "click", "id": "el:0:5" }
{ "action": "fill", "role": "textbox", "text": "上午联调接口" }
```

Firefox must run with `--remote-debugging-port=9222`; `enable` (needs `confirm: true`) records the
visible tab, waits for the process to really exit, restarts it and reopens that page. `force: true`
clears a session another client holds (Firefox allows one BiDi session at a time). `browser.allowEval` is on by default, so `evaluate` works without configuration; set it to
false to forbid page JavaScript. Nothing is written to prefs.js. Clicks are real pointer input verified by a DOM mutation; `fill` uses the
native setter plus the events a framework expects and reads the value back; a destructive control
is refused without `confirm`. `scripts/browser-verify.mjs` runs 15 strict scenarios against the
bundled `test/fixtures/page.html`.

## Computer use

The plugin is a computer-use surface: it can **see** what an application shows and
**operate** it on the same coordinates.

```
look            hypr_look     image + labelled logical grid + crosshair
identify        hypr_a11y     roles, labels, text, absolute rects, centers
act             hypr_input    click / drag / scroll / keys / text
verify          hypr_a11y · hypr_events · hypr_wait · hypr_look
```

- `hypr_look` magnifies with a point filter (no invented detail) and draws grid
  lines every N logical pixels with their coordinate labels. The long edge is
  capped so the harness never downscales the image.
- `hypr_a11y` joins AT-SPI window-relative rectangles with the Hyprland window
  origin, so an element's `center` can be clicked directly.
- `hypr_wait action:"settle"` resolves when the pixels stop changing, which is
  what a rendering app or an animation needs; no polling required.
- `hypr_clipboard` moves text in and out, including a paste that restores the
  previous clipboard.

### Enabling accessibility

GTK and Qt applications only publish their tree when accessibility is enabled
inside that process. `hypr_exec` takes `env`, so launch with it:

```json
{"action": "run", "command": "nautilus", "env": {"GTK_MODULES": "gail:atk-bridge"}}
```

```json
{"action": "run", "command": "some-qt-app", "env": {"QT_LINUX_ACCESSIBILITY_ALWAYS_ON": "1"}}
```

Firefox needs `accessibility.force_disabled=0` in its own prefs; terminals and
games usually expose nothing, so use `hypr_look` for those.

### Clicking: one compositor trap to know

A synthetic pointer click does reach applications: clicking a checkbox toggles it, and
clicking a window focuses it. The trap is a **stuck drag-and-drop**: while a drag is
active, `CSeatManager::sendPointerButton` returns early and Hyprland silently drops
every synthetic button (motion and hover still work, which makes it look like clicks
are broken). Escape cancels such a drag, and the plugin does that safely:

```json
{"action": "pointer", "kind": "clear-drag"}
{"action": "pointer", "kind": "click", "at": {"x": 400, "y": 300}, "clearDrag": true}
```

`clear-drag` focuses an empty workspace (no overlay), sends Escape there so no
application sees it, restores the previous window and the cursor.

## Pointer events: the complete surface

Wayland defines the pointer events an application can receive; Hyprland adds
the bind keys a user can attach and the dispatchers it can run. Everything
below is implemented or explicitly impossible, never guessed at:

| Wayland event | Meaning | Here |
| --- | --- | --- |
| `enter` / `leave` | focus moved onto/off a surface | produced by `move` |
| `motion` | relative movement | `pointer kind:"move" dx dy` |
| `motion_absolute` | warp to a point | `pointer kind:"move" at` |
| `button` | press/release 0x110..0x11f | `kind:"click"/"down"/"up" button` |
| `axis` | vertical/horizontal scroll vector | `kind:"scroll" dx dy` |
| `axis_source` | wheel, finger, continuous, wheel_tilt | `source` |
| `axis_discrete` | wheel notches (120 units) | `steps` |
| `axis_stop` | touchpad scroll ended | `stop: true` |
| `axis_value120` | high-resolution scroll (wl_pointer v8) | not in this protocol |
| `frame` | groups the events above | automatic |
| `swipe_begin/update/end` | touchpad swipe | **cannot inject** (read via `hypr_events`) |
| `pinch_begin/update/end` | touchpad pinch | **cannot inject** (read via `hypr_events`) |
| `hold_begin/end` | touchpad hold | **cannot inject** (read via `hypr_events`) |

Bind keys a user can write, and what `hl.bind` needs to make them work:

| Bind key | Means |
| --- | --- |
| `mouse:272` … `mouse:279+` | any evdev button (272 left, 273 right, 274 middle, 275 side) |
| `mouse_down` / `mouse_up` | vertical wheel (raw delta > 0 is down) |
| `mouse_left` / `mouse_right` | horizontal wheel (raw delta < 0 is left) |
| `switch:...`, `catchall` | lid switch, catch-all |

- A bind only receives pointer events when registered with `mouse = true`,
  which `hypr_config bind` now adds for `mouse:` / `mouse_` keys.
- A wheel bind fires **only** for `axis_source wheel`: a touchpad scroll never
  triggers it (Hyprland checks the source in `onAxisEvent`).
- `binds:scroll_event_delay` (300 ms) drops a wheel bind when two scrolls
  arrive closer, so a bind test needs `intervalMs: 350` or more.

Dispatchers that drive the pointer itself: `hl.dsp.cursor.move({x,y})`,
`hl.dsp.cursor.move_to_corner({corner})`, `hl.dsp.window.drag()`,
`hl.dsp.window.resize()`, `hl.dsp.pass({window?})`.

`hypr_state what:["pointer"]` reports the live surface: cursor, devices,
button and axis codes, what can be injected, and the options that change how
it behaves (`follow_mouse`, `scroll_event_delay`, `drag_threshold`).

## Accessibility: GTK, Qt and Firefox

A resident bridge (`lib/a11y/bridge.py`) owns the AT-SPI connection, so a read
costs 1-3 ms instead of the 100-300 ms a fresh interpreter costs, and every
action is verified by re-reading the node.

```json
{"action": "apps"}
{"action": "find", "app": "firefox", "role": "document web"}
{"action": "activate", "app": "yad", "role": "check"}
{"action": "set-text", "app": "yad", "role": "text", "text": "hello"}
{"action": "value", "role": "slider", "value": 50}
{"action": "select", "role": "list", "selected": 2}
{"action": "scroll-to", "role": "scroll pane", "to": "bottom"}
{"action": "links", "role": "document web"}
{"action": "table", "role": "table", "row": 1, "column": 2}
{"action": "document", "role": "document web"}
{"action": "attributes", "role": "text"}
{"action": "wait", "role": "button", "mode": "state"}
```

| Interface | Used for |
| --- | --- |
| `Action` | `activate` invokes the element action (`DoAction`), or reports `NO_ACTION` |
| `Component` | `rect`/`center`, `focus` (`GrabFocus`), `scroll-to` (`ScrollTo`) |
| `Text` / `EditableText` | `set-text`, `type`, `attributes`, caret offsets |
| `Value` | `value` reads and sets `CurrentValue` |
| `Selection` | `select` (`SelectChild`, `SelectAll`, `ClearSelection`) |
| `Table` | `table` reads rows, columns, descriptions and the cell |
| `Hypertext` | `links` reads every URI with its text range |
| `Document` | `document` reads pages and locale |

### Why an application is not bridged

`hypr_app action:"status"` says which applications are bridged and which need an
environment, with the exact variables:

| Toolkit | Environment | Why |
| --- | --- | --- |
| GTK3 / GTK4 | `GTK_MODULES=gail:atk-bridge`, `NO_AT_BRIDGE=0` | GTK publishes its ATK/AT-SPI tree only through the bridge module |
| Qt5 / Qt6 | `QT_LINUX_ACCESSIBILITY_ALWAYS_ON=1` | Qt activates its QSpiAccessibleBridge only with this variable |
| Firefox / Gecko | `GNOME_ACCESSIBILITY=1`, `MOZ_ENABLE_WAYLAND=1` | Firefox reads it at start-up; a running instance cannot be switched on |

`hypr_app action:"relaunch"` stops the application and starts it again with that
environment (Firefox needs this, because `accessibility.force_disabled` is read once).
`hypr_app action:"enable"` flips `org.a11y.Status IsEnabled` at runtime, recorded in
the ledger so `hypr_config action:"restore-runtime"` puts it back.

### Web content: what is real

| Application | Page readable | How |
| --- | --- | --- |
| Firefox | yes | `document web` node with roles, text and rectangles (verified live) |
| WebKitGTK / Tauri (clash-verge) | no | AT-SPI exposes only the GTK chrome; this build has no WebKitWebDriver and the remote inspector needs a client handshake |

`hypr_app action:"probe-webview"` tests `WEBKIT_INSPECTOR_SERVER` and reports the
truth: the socket may listen, but without the binary handshake the DOM stays
unreachable. Read those windows by pixels with `hypr_look` and act with `hypr_input`.

### Undoing a runtime change, even after a crash

Every change this plugin makes lives in the compositor only: a bind, a device
flag, a workspace rule, a config value. Nothing is written to a config file, so
a restart discards it, and the ledger keeps the undo for each change.

The ledger is also written to `~/.cache/dsh-hyprland/ledger.json` on every
change. A process killed between a change and its undo (a test stopped
mid-scenario) therefore no longer leaves the desktop changed: the next start
applies the recorded state once and clears the file. `safety.restoreOnStart`
(default `true`) controls that, and `hypr_config action:"restore-runtime"`
does the same on demand.

Hyprland does not report a per-device `enabled` flag back, so an unknown
previous value is recorded as **enabled**: a touchpad that stays off is never
the sane default. That is exactly how it stayed disabled before this fix.

## Actions, not keybinds

A keybinding is personal: one user's `XF86AudioRaiseVolume` calls `pamixer`, another's
calls `wpctl`, and a third has no media keys at all. What the *action* means is
universal, so `hypr_act` implements the meaning against whatever backend the machine
has, and never reads a keybinding:

```json
{"action": "volume-up", "step": 5}
{"action": "brightness-status"}
{"action": "touchpad-toggle"}
{"action": "notify", "title": "Build", "text": "done", "icon": "ok"}
{"action": "screenshot", "mode": "region", "destination": "both"}
{"action": "launcher", "launcher": "drun", "query": "fire", "pick": true}
{"action": "zoom-toggle"}
```

| Group | Actions | Backend |
| --- | --- | --- |
| audio | `volume-status`, `volume-up`, `volume-down`, `volume-set`, `volume-mute`, `mic-status`, `mic-mute` | wpctl, else pamixer |
| media | `media-status`, `play-pause`, `media-next`, `media-previous`, `media-stop` | playerctl |
| backlight | `brightness-*`, `kbd-brightness-*` | brightnessctl |
| radio | `airplane-status`, `airplane-toggle` | rfkill |
| pointer | `touchpad-status`, `touchpad-toggle`, `touchpad-enable/disable` | Hyprland `hl.device` |
| shell | `notify`, `notification-status`, `notification-panel-toggle`, `dnd-toggle` | Hyprland overlay, notify-send, swaync |
| wallpaper | `wallpaper-status`, `wallpaper-set`, `wallpaper-random` | awww |
| computer use | `color-pick`, `screenshot`, `launcher`, `launcher-close`, `zoom-toggle` | grim/slurp, rofi, Hyprland |
| power | `screen-lock`, `suspend`, `poweroff`, `reboot` (gated by `safety.allowPower`) | systemctl, hyprlock |

`action: "capabilities"` reports what this machine actually has, so an unsupported
action says so instead of pretending.

## Discovery: this user's configuration and tools

`hypr_keys` reads the configuration of whoever owns the session, so a
machine-specific workflow is discoverable instead of guessed:

| Action | Returns |
| --- | --- |
| `configs` | every readable Hyprland config (Lua and hyprlang, for this and other users when permissions allow) with its purpose, kind and bind count; hypridle, hyprlock and hyprpaper included |
| `list` | every bind with its combo, human description, source line and expression; Lua loops and locals and hyprlang `$variables`/`bind`/`exec-once` are expanded |
| `scripts` | the user scripts with what they do and which tools they drive |
| `script` | runs one user script with arguments and returns its output and exit code |
| `press` | replays what a bind does (its expression) |

```json
{"action": "configs"}
{"action": "scripts"}
{"action": "script", "script": "WallpaperSelect.sh"}
```

`hypr_keys` is for discovery, not for doing: it shows which custom scripts the user
attached to keys, which is how you find machine-specific actions such as a wallpaper
picker. `hyprctl binds` keeps Lua dispatchers as closures, so the config is the only
place that explains them:

```json
{"action": "list", "query": "screenshot"}
```

```
SUPER + F6          Run ~/.config/hypr/scripts/ScreenShot.sh --now      line 189
SUPER + SHIFT + F6  Run ~/.config/hypr/scripts/ScreenShot.sh --area     line 190
```

```json
{"action": "press", "combo": "SUPER + SHIFT + N"}
```

`press` re-creates the config's variables (`home`, `scriptsDir`, `term`, ...) and runs
the very expression the key would, so custom Lua actions work too. Verified live: pressing
the swaync bind opens the panel and pressing it again closes it.

## Seeing the screen precisely

A look is captured at the monitor **native** buffer resolution (1.25x on a
1.25-scale display), then resized with a point filter, so no detail is lost and
no detail is invented. Every reply reports the exact scale it used:

```
layout = frame.xy + imagePixel / scale     scale = pixelRatio * zoom
```

| Field | Means |
| --- | --- |
| `pixelRatio` | native pixels per logical pixel (1.25 here) |
| `zoom` / `zoomRequested` / `capped` | applied magnification, asked-for, and whether the readable cap reduced it |
| `scale` | the one number the mapping needs |
| `width`/`height` | exact image size = frame x scale |

`markers`, `rectangles` and `measure` draw overlays at logical coordinates, so
a click target can be *seen* before it is clicked. `probe` samples logical points
from the **raw** capture and returns their colours, which no overlay can change.

- `grid` draws ruler **ticks** at the edges by default; `gridStyle:"lines"` draws
  the full grid when covering content is acceptable.
- `decorate:false` returns the raw capture for pixel-critical work.
- `maxEdge` (default 1800) caps the long edge so the harness never downscales;
  raise it up to 4096 when more magnification matters more than that.
- `hypr_pixel` takes `points: [{x,y}]` (up to 64) and samples them in one
  capture; a `w`/`h` box is averaged.

## Coordinates

Everything is a **logical layout pixel**: window \`at\`/\`size\`, the cursor, the
capture frame and \`hypr_input\` coordinates share one space.

\`\`\`
monitor logical box = { x, y, width / scale, height / scale }
image pixel (px, py)  ->  layout (frame.x + px, frame.y + py)      # scale = 1
\`\`\`

\`hypr_capture\` defaults to scale 1, so the mapping is a plain addition.
\`hypr_input\` also accepts fractions of a window or monitor (\`fx\`, \`fy\`).

## Configuration

All options are optional; defaults are shown.

\`\`\`yaml
instance: ""            # Hyprland instance signature override
runtimeDir: ""          # defaults to XDG_RUNTIME_DIR or /run/user/<uid>
waylandDisplay: ""      # defaults to WAYLAND_DISPLAY
timeouts:
  socket: 2000
  lua: 3000
  capture: 6000
events:
  buffer: 500
  reconnectMinMs: 250
  reconnectMaxMs: 5000
input:
  enabled: true
capture:
  format: jpeg          # jpeg | png | webp
  quality: 80
  scale: 1              # 1 = one image pixel per layout pixel
  dir: ""               # defaults to the plugin cache
  maxBytes: 8388608
  attach: auto          # auto | always | never
  keepFiles: 50
a11y:
  enabled: true
  python: python3
  timeoutMs: 8000
viewer:
  enabled: true
  fps: 5
  scale: 0.5
  quality: 60
safety:
  allowExit: false      # refuse actions that quit Hyprland
  allowKill: false      # refuse SIGKILL on windows
  allowUnlock: false    # allow clearing a crashed lockscreen
dryRun: false           # mutating tools only report what they would do
\`\`\`

Set options on the bundle row in the profile \`cordis.patch.yml\`:

\`\`\`yaml
- id: hyprland
  name: dsh-hyprland
  config:
    capture: { quality: 70 }
\`\`\`

## Safety

- The plugin never edits \`~/.config/hypr\`; all changes are runtime-only and
  disappear on the next reload.
- \`safety.allowExit\` and \`safety.allowKill\` default to false because quitting
  Hyprland also ends this harness session and SIGKILL is unrecoverable.
- \`dryRun: true\` turns every mutating tool into a plan: nothing reaches the
  compositor.
- \`hypr_lua\` and \`hypr_exec\` are full-power escape hatches by design.
- The synthetic pointer moves the shared cursor. Do not automate while a human is
  using the desktop.

## Permission system

If you enable \`ecosystem.enforce_permissions = true\`, \`grim\` needs the
\`screencopy\` permission:

\`\`\`lua
hl.permission({ binary = "/usr/bin/grim", type = "screencopy", mode = "allow" })
\`\`\`

## Live viewer

With the web UI, open \`http://127.0.0.1:3080/dsh-hyprland/viewer\` for a
read-only mirror fed by \`grim\` at the configured frame rate. The page is
loopback-only and passes the harness connection fence when that service is
present.

## Skill

The bundle contributes a \`hyprland-control\` skill with the workflow: observe,
act with an assertion, verify only when needed. It also documents the coordinate
model, layout messages, event names and failure modes, so the model does not
need to consult the wiki between tool calls.

## Architecture

\`\`\`
tools -> service -> S1 socket (JSON reads, Lua writes) -> Hyprland
                 -> S2 socket (events)
                 -> Wayland virtual pointer (mouse input)
                 -> grim / wl-copy (screenshots, clipboard)
\`\`\`

- \`lib/hypr/client.js\` opens one connection per request and closes it
  immediately, because Hyprland evaluates a connection synchronously and blocks
  for five seconds on an idle one.
- \`lib/hypr/lua.js\` ships a compact JSON encoder inside every chunk and marks
  the reply with \`__DSH_\`, so prints and multi-value replies cannot corrupt
  the payload.
- \`lib/wayland/\` is a minimal Wayland wire client (no file descriptor passing
  is needed for wlr-virtual-pointer).

## Troubleshooting

- \`HYPRLAND_NOT_FOUND\`: Hyprland is not running, or the harness process cannot
  see its sockets. Check \`echo $HYPRLAND_INSTANCE_SIGNATURE\` and run
  \`node scripts/smoke.mjs\`.
- \`INPUT_UNAVAILABLE\`: the compositor does not advertise
  \`zwlr_virtual_pointer_manager_v1\`, or \`input.enabled\` is false. Keyboard,
  window, layout, config and capture tools still work.
- \`CAPTURE_FAILED\`: install \`grim\`, or grant it the screencopy permission.
- \`NOT_SUPPORTED\`: the action does not apply, for example a coordinate move on
  a tiled window (float it first, or use \`hypr_layout\`).

## Locked sessions

A session-lock client owns the seat while the screen is locked. The plugin still
moves the cursor and injects events (they reach the compositor), but application
windows receive nothing and focus dispatchers are ignored. `hypr_state` reports
`locked: true`, and every `hypr_input` result carries
`locked: true` plus a note. Unlock the session before automating clicks or keys.

To verify real delivery, run the nested check, which boots its own unlocked
compositor: `scripts/nested-e2e.sh`.

## Limitations

- Hyprland 0.57+ only (Lua configuration provider).
- No touchpad gesture injection.
- No virtual keyboard protocol (it needs file-descriptor passing); typing uses
  key events plus the clipboard.
- Native-scale captures on multi-monitor setups with mixed scales are mapped
  per monitor; use \`scale: 1\` for a uniform coordinate space.

## Verification

Measured on Hyprland 0.57.2 (Lua configuration, eDP-1 1920x1080 at scale 1.25):

| Check | Result |
| --- | --- |
| `node --test test/` | 29 unit tests pass (fake S1/S2/Wayland sockets) |
| `scripts/smoke.mjs` | 13 read-only checks pass |
| `scripts/acceptance.mjs --yes` | 23 live scenarios pass (window, workspace, layout, config, rules, events, Lua, capture, error mapping, safety) |
| `scripts/live-verify.sh` | 24 strict scenarios against the production session: focus/workspace/move/float/fullscreen/pin verified from `j/clients`, tape scroll, click focus, rofi pick, a11y activation, clipboard, pixel, volume, brightness, touchpad, dnd, zoom, screenshot, config discovery, script run |
| `scripts/nested-*` | removed: the suite now drives the real session, so nothing runs in a nested compositor |
| `hypr_read` (DOM first) | 20–45 ms through the browser bridge; 0.2–0.8 s when it falls back to AT-SPI |
| `hypr_browser` text / find / tables | 4–35 ms (one in-page walk per call) |
| `hypr_browser` click (verified) | 90–130 ms |
| `hypr_browser` fill (Chinese, read back) | 12–25 ms |
| `hypr_state summary` | 7 ms (was 22 ms) |
| `hypr_a11y find` | 77–195 ms (was 588–914 ms) |
| JSON read | about 0.2 ms per request (50 requests in 9.3 ms) |
| Lua dispatch | about 1–4 ms round trip |
| Monitor capture | JPEG 1536x864 in 50–110 ms, about 100 KB |
| Window capture | 620x400 in 31 ms, frame exactly matches the window box |

The live acceptance run skips click/key delivery while the session is locked and
says so; the nested script covers that path on an unlocked compositor.

## Development

\`\`\`sh
node --test test/          # unit tests (no Hyprland needed)
node scripts/smoke.mjs     # read-only live checks
node scripts/smoke-mutating.mjs --yes   # opt-in scratch-window checks
scripts/nested-test.sh     # pointer injection inside a nested compositor
\`\`\`

## License

GPL-3.0-only
