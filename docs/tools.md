# 工具参考

> 38 个工具，每个工具：**用途 → action → 参数 → 返回 → 默认与拦截 → 源码**。
> 参数取自 `lib/tools/*.js` 的 `toolParameters`，默认值取自 `lib/core/config.js`，两者不一致时以代码为准。
> 机器可读：[index.json](./index.json)；错误码：[errors.md](./errors.md)。

## 一览

| 工具 | action 数 | 参数数 | 源码 |
| --- | --- | --- | --- |
| [`hypr_a11y`](#hypr_a11y) | 21 | 29 | `lib/tools/a11y.js` |
| [`hypr_act`](#hypr_act) | 54 | 28 | `lib/tools/act.js` |
| [`hypr_app`](#hypr_app) | 6 | 7 | `lib/tools/app.js` |
| [`hypr_audio`](#hypr_audio) | 2 | 8 | `lib/tools/audio.js` |
| [`hypr_bar`](#hypr_bar) | 3 | 1 | `lib/tools/bar.js` |
| [`hypr_bookmarks`](#hypr_bookmarks) | 4 | 7 | `lib/tools/bookmarks.js` |
| [`hypr_browser`](#hypr_browser) | 25 | 23 | `lib/tools/browser.js` |
| [`hypr_camera`](#hypr_camera) | 6 | 16 | `lib/tools/camera.js` |
| [`hypr_capture`](#hypr_capture) | — | 12 | `lib/tools/capture.js` |
| [`hypr_clipboard`](#hypr_clipboard) | 12 | 11 | `lib/tools/clipboard.js` |
| [`hypr_config`](#hypr_config) | 13 | 13 | `lib/tools/config.js` |
| [`hypr_devtools`](#hypr_devtools) | 16 | 65 | `lib/tools/devtools.js` |
| [`hypr_dom`](#hypr_dom) | 7 | 10 | `lib/tools/dom.js` |
| [`hypr_events`](#hypr_events) | 3 | 7 | `lib/tools/events.js` |
| [`hypr_exec`](#hypr_exec) | 7 | 12 | `lib/tools/exec.js` |
| [`hypr_firefox`](#hypr_firefox) | 10 | 8 | `lib/tools/firefox.js` |
| [`hypr_help`](#hypr_help) | — | 1 | `lib/tools/help.js` |
| [`hypr_history`](#hypr_history) | 5 | 11 | `lib/tools/history.js` |
| [`hypr_http`](#hypr_http) | 3 | 48 | `lib/tools/http.js` |
| [`hypr_input`](#hypr_input) | 7 | 29 | `lib/tools/input.js` |
| [`hypr_keys`](#hypr_keys) | 5 | 8 | `lib/tools/keys.js` |
| [`hypr_layout`](#hypr_layout) | 5 | 7 | `lib/tools/layout.js` |
| [`hypr_lock`](#hypr_lock) | 3 | 3 | `lib/tools/lock.js` |
| [`hypr_look`](#hypr_look) | — | 22 | `lib/tools/look.js` |
| [`hypr_lua`](#hypr_lua) | — | 1 | `lib/tools/lua.js` |
| [`hypr_monitor`](#hypr_monitor) | 5 | 17 | `lib/tools/monitor.js` |
| [`hypr_overview`](#hypr_overview) | — | 5 | `lib/tools/overview.js` |
| [`hypr_pixel`](#hypr_pixel) | — | 5 | `lib/tools/pixel.js` |
| [`hypr_read`](#hypr_read) | — | 11 | `lib/tools/read.js` |
| [`hypr_record`](#hypr_record) | 3 | 14 | `lib/tools/record.js` |
| [`hypr_send`](#hypr_send) | 3 | 5 | `lib/tools/send.js` |
| [`hypr_snapshot`](#hypr_snapshot) | 5 | 6 | `lib/tools/snapshot.js` |
| [`hypr_state`](#hypr_state) | — | 4 | `lib/tools/state.js` |
| [`hypr_system`](#hypr_system) | 8 | 4 | `lib/tools/system.js` |
| [`hypr_tray`](#hypr_tray) | 3 | 5 | `lib/tools/tray.js` |
| [`hypr_wait`](#hypr_wait) | 10 | 16 | `lib/tools/wait.js` |
| [`hypr_window`](#hypr_window) | 29 | 30 | `lib/tools/window.js` |
| [`hypr_workspace`](#hypr_workspace) | 8 | 9 | `lib/tools/workspace.js` |

## 想做 → 用哪个工具

先看这一张表，再跳到对应小节。「先读后点」是硬规则：要操作的控件先用 `hypr_read` 取 id。

| 想做 | 工具 | action | 关键参数 |
| --- | --- | --- | --- |
| 看屏幕上有什么文字、按钮、表格 | [`hypr_read`](#hypr_read) | — | `query` `roles` |
| 点一个按钮、输入框、列表项 | [`hypr_input`](#hypr_input) | `pointer` | `target:'el:N:M'` `expect` |
| 往输入框写文字 | [`hypr_input`](#hypr_input) | `text` | `text` `target` |
| 按快捷键 | [`hypr_input`](#hypr_input) | `key` | `keys:'CTRL+S'` |
| **拖动窗口到某处** | [`hypr_input`](#hypr_input) | `pointer` | `kind:'drag'` `modifiers:['SUPER']`；窗口必须先 `hypr_window { action:'float' }` |
| 查窗口、工作区、显示器、焦点 | [`hypr_state`](#hypr_state) | — | `what:['windows']` |
| 查某应用的栈与通道 | [`hypr_state`](#hypr_state) | — | `what:['apps']` |
| 切窗口 / 关窗口 / 浮动 / 全屏 | [`hypr_window`](#hypr_window) | `focus` `close` `float` `fullscreen` | `window` `verb` |
| 切工作区 / 新建 / 重命名 | [`hypr_workspace`](#hypr_workspace) | `focus` `create` `rename` | `workspace` |
| 截图（屏幕上有什么） | [`hypr_capture`](#hypr_capture) | — | `target` `scale` |
| 取颜色（控件是否变绿） | [`hypr_pixel`](#hypr_pixel) | — | `points` |
| 放大看（坐标从哪来） | [`hypr_look`](#hypr_look) | — | `target` `zoom` `probe` |
| 一次看所有窗口 | [`hypr_overview`](#hypr_overview) | — | `maxWindows` |
| 读应用的无障碍树 | [`hypr_a11y`](#hypr_a11y) | `tree` | `app` `depth` |
| 在应用里找一个控件 | [`hypr_a11y`](#hypr_a11y) | `find` | `app` `role` `query` |
| 读网页里的 DOM | [`hypr_browser`](#hypr_browser) | `text` `find` | `index` `id` |
| 点网页里的元素 | [`hypr_browser`](#hypr_browser) | `click` `fill` | `id` |
| 读剪贴板 / 历史 | [`hypr_clipboard`](#hypr_clipboard) | `get` `history` | — |
| 调音量 / 媒体 / 亮度 / 壁纸 | [`hypr_act`](#hypr_act) | `volume-up` `play-pause` … | — |
| 让应用带无障碍环境重启 | [`hypr_app`](#hypr_app) | `relaunch` | `name` `a11y:true` |
| 查用户配置的快捷键与脚本 | [`hypr_keys`](#hypr_keys) | `list` `scripts` | `config` |
| 启动应用 / 发通知 | [`hypr_exec`](#hypr_exec) | `run` `notify` | `command` `argv` |
| 读 bar 模块 / 开关 bar | [`hypr_bar`](#hypr_bar) | `status` `toggle` | — |
| **读托盘菜单 / 点菜单项** | [`hypr_tray`](#hypr_tray) | `status` `menu` `click` | `item` `label` |
| 等状态变化（不睡） | [`hypr_wait`](#hypr_wait) | `text` `window` `settle` | `text` `timeoutMs` |
| 锁屏 / 查锁屏状态 | [`hypr_lock`](#hypr_lock) | `lock` `status` | `grace` |
| 监听合成器事件 | [`hypr_events`](#hypr_events) | `recent` `wait` | `name` `timeoutMs` |
| 配置窗口规则 / 键位 | [`hypr_config`](#hypr_config) | `set` `rules` `bind` | `path` `value` |
| 跑任意 Lua | [`hypr_lua`](#hypr_lua) | — | `code` |
| 查参考文档 | [`hypr_help`](#hypr_help) | — | `topic` |

### 三条最常犯的错

| 症状 | 原因 | 正解 |
| --- | --- | --- |
| 点完没反应 | 用了猜的坐标，或合成点击落在 bar 上 | 先用 `hypr_read` 拿元素 id，`hypr_input { kind:'click', target:'el:N:M' }` |
| 应用的树是空的 | 栈判错了：Tauri 页面或 CEF 未开 a11y | `hypr_state { what:['apps'] }` 看 `channel`；页面用 `hypr_capture` |
| 读到旧数据 | 拿旧 id 重试 | 重新 `hypr_read`，别重试同一个 id |

## 通用约定

- **参数缺失即默认**：没有默认值的参数都是可选的；表格里 `必填` 一列写「是」的必须给。
- **返回值**：每段 `返回` 是该工具稳定输出的形状；`OUTPUT_SCHEMA` 是 `{ type: 'object', additionalProperties: true }`，字段稳定、允许附加。
- **dryRun**：`dryRun: true` 时写操作只报告 `{ dryRun: true, would: … }`，不改桌面。
- **错误**：失败一律抛 `HyprlandError`，`code` 取值见 [errors.md](./errors.md)。
- **图片**：带 `image` 字段的结果在模型支持图片时附带图片块，否则只有文本。

## `hypr_a11y`

- **用途**：Read and operate the accessibility tree of any GTK, Qt or Firefox window: roles, labels, editable text, rectangles and centers in logical layout coordinates.
- **action**：`apps` `tree` `find` `text` `tables` `ensure` `inspect` `activate` `set-text` `type` `value` `select` `focus` `scroll-to` `links` `link-targets` `table` `document` `attributes` `hover` `wait`
- **返回**：elements[] / lines[] / tables[] / { apps } / { content, bridged, needs }
- **相关配置**：a11y.*
- **源码**：`lib/tools/a11y.js`

| 参数 | 类型 | 必填 | 取值 | 说明 |
| --- | --- | --- | --- | --- |
| `action` | string | 是 | `apps` `tree` `find` `text` `tables` `ensure` …(21) | Operation to perform. |
| `app` | string | — | — | Restrict to one application name (case-insensitive substring). |
| `role` | string | — | — | Restrict to a role substring, e.g. "button", "entry", "menu item", "document web". |
| `query` | string | — | — | Text or /regex/ matched against role, name, description and editable text. |
| `state` | string | — | — | Match a state, e.g. "checked" or "focused" (false to require the opposite). |
| `interface` | string | — | — | Match an interface, e.g. "editable-text", "value", "table", "hypertext". |
| `depth` | integer | — | — | Maximum tree depth (default 12). |
| `withRect` | boolean | — | — | tree: read the geometry too (default true); false walks without a rect and is roughly twice as fast. |
| `maxNodes` | integer | — | — | Maximum nodes to inspect (default 600). |
| `index` | integer | — | — | Which match to use when several are equally good (default 0). |
| `path` | array | — | — | Act on one exact node from inspect/find (its path), so a scroll or a re-render cannot pick another. |
| `actionName` | string | — | — | activate: the accessibility action to invoke, e.g. "click" or "press". |
| `active` | boolean | — | — | Keep the focused tab/document only (Firefox holds every tab in one tree). |
| `text` | string | — | — | set-text/type: the text to write. |
| `replace` | boolean | — | — | type: replace the existing text instead of inserting (default false). |
| `value` | number | — | — | value: a new range value to set. |
| `selected` | integer | — | — | select: the child index to select. |
| `all` | boolean | — | — | select: select every child. |
| `clear` | boolean | — | — | select: clear the selection first. |
| `to` | string | — | `top` `bottom` `left` `right` `up` `down` …(7) | scroll-to: where to scroll. |
| `row` | integer | — | — | table: the row to read. |
| `column` | integer | — | — | table: the column to read. |
| `roles` | array | — | — | text: keep only these roles, e.g. ["label","push button","text"]. |
| `bandPx` | integer | — | — | text: y tolerance in pixels when joining one visual line (default 6). |
| `limit` | integer | — | — | text/tables: maximum lines or tables (default 2000 / 10). |
| `maxRows` | integer | — | — | tables: maximum rows per table (default 200). |
| `enable` | boolean | — | — | ensure: turn the accessibility switch on when it is off (default true). |
| `mode` | string | — | `appear` `disappear` `gone` `state` `name` | wait: what to wait for (default appear). |
| `timeoutMs` | integer | — | — | wait: deadline in milliseconds (default 5000, max 60000). |

## `hypr_act`

- **用途**：Perform a desktop action directly: volume and microphone on any output or input device (audio-sinks, audio-sources, audio-set-default), mute as a tri-state where false unmutes, media playback, screen and keyboard backlight, aeroplane mode, touchpad, notifications and do-not-disturb, wallpaper, colour picking, screenshots, the launcher, window zoom, lock/suspend/power.
- **action**：`capabilities` `history` `undo` `volume-status` `volume-up` `volume-down` `volume-set` `volume-mute` `volume-unmute` `volume-toggle` `mic-status` `mic-mute` `mic-unmute` `media-status` `play-pause` `media-next` `media-previous` `media-stop` `brightness-status` `brightness-up` `brightness-down` `brightness-set` `kbd-brightness-status` `kbd-brightness-up` `kbd-brightness-down` `kbd-brightness-set` `airplane-status` `airplane-toggle` `touchpad-status` `touchpad-toggle` `touchpad-enable` `touchpad-disable` `keyboard-layout-status` `keyboard-layout` `dismiss-notification` `audio-sinks` `audio-sources` `audio-set-default` `notify` `notification-status` `notification-panel-toggle` `dnd-toggle` `wallpaper-status` `wallpaper-set` `wallpaper-random` `color-pick` `screenshot` `launcher` `launcher-close` `zoom-toggle` `screen-lock` `suspend` `poweroff` `reboot`
- **返回**：the action's own status object; `history` → { count, total, entries[], undoable }; `undo` → { undone, seq, action, before, after, verified, undoable }
- **相关配置**：safety.*, capture.*, viewer.*
- **源码**：`lib/tools/act.js`

| 参数 | 类型 | 必填 | 取值 | 说明 |
| --- | --- | --- | --- | --- |
| `action` | string | 是 | `capabilities` `history` `undo` `volume-status` `volume-up` `volume-down` …(54) | The action to perform. |
| `step` | number | — | — | Volume step in percent (default 5) or brightness step (default 10). |
| `percent` | number | — | — | Absolute level for volume-set, brightness-set and kbd-brightness-set. |
| `text` | string | — | — | notify: the notification body. |
| `title` | string | — | — | notify: the notification title. |
| `icon` | string | — | — | notify: icon name such as info, ok, warning or error. |
| `timeout` | integer | — | — | notify: how long the notification stays, in ms (default 3000). |
| `path` | string | — | — | wallpaper-set: image path; wallpaper-random: directory to pick from. |
| `mode` | string | — | `full` `region` `window` `active` | screenshot: what to capture (default full). |
| `destination` | string | — | `clipboard` `file` `both` | screenshot: where the image goes (default clipboard). |
| `delay` | number | — | — | screenshot: seconds to wait first (default 0). |
| `launcher` | string | — | — | launcher: the rofi mode, e.g. drun, run, window or filebrowser (default drun). |
| `query` | string | — | — | launcher: text to type into the open launcher. |
| `pick` | boolean | — | — | launcher: confirm the filtered entry with Return. Return only runs the highlighted entry, so the reply reports accepted (Return used and the launcher closed) and launched (a new window actually appeared); with neither, look at the desktop instead of trusting the filter. |
| `close` | boolean | — | — | launcher: close a running launcher instead of opening one. |
| `grace` | integer | — | — | screen-lock: seconds before authentication is required. |
| `device` | string | — | — | keyboard-layout: the keyboard name from keyboard-layout-status (default the first keyboard). audio-set-default / volume-* / mic-*: the audio device id, name or description; omitted uses the default one. |
| `kind` | string | — | `sink` `source` | audio-set-default: switch the output (sink, default) or the input (source). |
| `layout` | string | — | — | keyboard-layout: next, prev, or a layout index such as 0 or 1 (default next). |
| `amount` | integer | — | — | dismiss-notification: how many of the newest to dismiss (omit for every one). |
| `sample` | number | — | — | color-pick: average over a square of this size (default 1 pixel). |
| `limit` | integer | — | — | history: how many records to return (default 50, newest first). |
| `only` | string | — | — | history: keep one action name, e.g. click, fill or press. |
| `status` | string | — | — | history: keep one outcome, e.g. ok, blocked or unverified. |
| `seq` | integer | — | — | history: read one record by its seq. |
| `sinceSeq` | integer | — | — | history: only records newer than this seq. |
| `snapshot` | boolean | — | — | history: include the pre-click text snapshots (default true). |
| `dry` | boolean | — | — | undo: report what would be reverted without writing anything. |
  // that wants the sound back should not have to know the current state.
  "volume-status` `volume-up` …(55) | The action to perform. |
| `step` | number | — | — | Volume step in percent (default 5) or brightness step (default 10). |
| `percent` | number | — | — | Absolute level for volume-set, brightness-set and kbd-brightness-set. |
| `text` | string | — | — | notify: the notification body. |
| `title` | string | — | — | notify: the notification title. |
| `icon` | string | — | — | notify: icon name such as info, ok, warning or error. |
| `timeout` | integer | — | — | notify: how long the notification stays, in ms (default 3000). |
| `path` | string | — | — | wallpaper-set: image path; wallpaper-random: directory to pick from. |
| `mode` | string | — | `full` `region` `window` `active` | screenshot: what to capture (default full). |
| `destination` | string | — | `clipboard` `file` `both` | screenshot: where the image goes (default clipboard). |
| `delay` | number | — | — | screenshot: seconds to wait first (default 0). |
| `launcher` | string | — | — | launcher: the rofi mode, e.g. drun, run, window or filebrowser (default drun). |
| `query` | string | — | — | launcher: text to type into the open launcher. |
| `pick` | boolean | — | — | launcher: confirm the filtered entry with Return. Return only runs the highlighted entry, so the reply reports accepted (Return used and the launcher closed) and launched (a new window actually appeared); with neither, look at the desktop instead of trusting the filter. |
| `close` | boolean | — | — | launcher: close a running launcher instead of opening one. |
| `grace` | integer | — | — | screen-lock: seconds before authentication is required. |
| `device` | string | — | — | keyboard-layout: the keyboard name from keyboard-layout-status (default the first keyboard). audio-set-default / volume-* / mic-*: the audio device id, name or description; omitted uses the default one. |
| `kind` | string | — | `sink` `source` | audio-set-default: switch the output (sink, default) or the input (source). |
| `layout` | string | — | — | keyboard-layout: next, prev, or a layout index such as 0 or 1 (default next). |
| `amount` | integer | — | — | dismiss-notification: how many of the newest to dismiss (omit for every one). |
| `sample` | number | — | — | color-pick: average over a square of this size (default 1 pixel). |
| `limit` | integer | — | — | history: how many records to return (default 50, newest first). |
| `only` | string | — | — | history: keep one action name, e.g. click, fill or press. |
| `status` | string | — | — | history: keep one outcome, e.g. ok, blocked or unverified. |
| `seq` | integer | — | — | history: read one record by its seq. |
| `sinceSeq` | integer | — | — | history: only records newer than this seq. |
| `snapshot` | boolean | — | — | history: include the pre-click text snapshots (default true). |
| `dry` | boolean | — | — | undo: report what would be reverted without writing anything. |
  // that wants the sound back should not have to know the current state.
  "volume-status` `volume-up` …(55) | The action to perform. |
| `step` | number | — | — | Volume step in percent (default 5) or brightness step (default 10). |
| `percent` | number | — | — | Absolute level for volume-set, brightness-set and kbd-brightness-set. |
| `text` | string | — | — | notify: the notification body. |
| `title` | string | — | — | notify: the notification title. |
| `icon` | string | — | — | notify: icon name such as info, ok, warning or error. |
| `timeout` | integer | — | — | notify: how long the notification stays, in ms (default 3000). |
| `path` | string | — | — | wallpaper-set: image path; wallpaper-random: directory to pick from. |
| `mode` | string | — | `full` `region` `window` `active` | screenshot: what to capture (default full). |
| `destination` | string | — | `clipboard` `file` `both` | screenshot: where the image goes (default clipboard). |
| `delay` | number | — | — | screenshot: seconds to wait first (default 0). |
| `launcher` | string | — | — | launcher: the rofi mode, e.g. drun, run, window or filebrowser (default drun). |
| `query` | string | — | — | launcher: text to type into the open launcher. |
| `pick` | boolean | — | — | launcher: confirm the filtered entry with Return. Return only runs the highlighted entry, so the reply reports accepted (Return used and the launcher closed) and launched (a new window actually appeared); with neither, look at the desktop instead of trusting the filter. |
| `close` | boolean | — | — | launcher: close a running launcher instead of opening one. |
| `grace` | integer | — | — | screen-lock: seconds before authentication is required. |
| `device` | string | — | — | keyboard-layout: the keyboard name from keyboard-layout-status (default the first keyboard). audio-set-default / volume-* / mic-*: the audio device id, name or description; omitted uses the default one. |
| `kind` | string | — | `sink` `source` | audio-set-default: switch the output (sink, default) or the input (source). |
| `layout` | string | — | — | keyboard-layout: next, prev, or a layout index such as 0 or 1 (default next). |
| `amount` | integer | — | — | dismiss-notification: how many of the newest to dismiss (omit for every one). |
| `sample` | number | — | — | color-pick: average over a square of this size (default 1 pixel). |
| `limit` | integer | — | — | history: how many records to return (default 50, newest first). |
| `only` | string | — | — | history: keep one action name, e.g. click, fill or press. |
| `status` | string | — | — | history: keep one outcome, e.g. ok, blocked or unverified. |
| `seq` | integer | — | — | history: read one record by its seq. |
| `sinceSeq` | integer | — | — | history: only records newer than this seq. |
| `snapshot` | boolean | — | — | history: include the pre-click text snapshots (default true). |
| `dry` | boolean | — | — | undo: report what would be reverted without writing anything. |
  // that wants the sound back should not have to know the current state.
  "volume-status` `volume-up` …(55) | The action to perform. |
| `step` | number | — | — | Volume step in percent (default 5) or brightness step (default 10). |
| `percent` | number | — | — | Absolute level for volume-set, brightness-set and kbd-brightness-set. |
| `text` | string | — | — | notify: the notification body. |
| `title` | string | — | — | notify: the notification title. |
| `icon` | string | — | — | notify: icon name such as info, ok, warning or error. |
| `timeout` | integer | — | — | notify: how long the notification stays, in ms (default 3000). |
| `path` | string | — | — | wallpaper-set: image path; wallpaper-random: directory to pick from. |
| `mode` | string | — | `full` `region` `window` `active` | screenshot: what to capture (default full). |
| `destination` | string | — | `clipboard` `file` `both` | screenshot: where the image goes (default clipboard). |
| `delay` | number | — | — | screenshot: seconds to wait first (default 0). |
| `launcher` | string | — | — | launcher: the rofi mode, e.g. drun, run, window or filebrowser (default drun). |
| `query` | string | — | — | launcher: text to type into the open launcher. |
| `pick` | boolean | — | — | launcher: confirm the filtered entry with Return. Return only runs the highlighted entry, so the reply reports accepted (Return used and the launcher closed) and launched (a new window actually appeared); with neither, look at the desktop instead of trusting the filter. |
| `close` | boolean | — | — | launcher: close a running launcher instead of opening one. |
| `grace` | integer | — | — | screen-lock: seconds before authentication is required. |
| `device` | string | — | — | keyboard-layout: the keyboard name from keyboard-layout-status (default the first keyboard). audio-set-default / volume-* / mic-*: the audio device id, name or description; omitted uses the default one. |
| `kind` | string | — | `sink` `source` | audio-set-default: switch the output (sink, default) or the input (source). |
| `layout` | string | — | — | keyboard-layout: next, prev, or a layout index such as 0 or 1 (default next). |
| `amount` | integer | — | — | dismiss-notification: how many of the newest to dismiss (omit for every one). |
| `sample` | number | — | — | color-pick: average over a square of this size (default 1 pixel). |
| `limit` | integer | — | — | history: how many records to return (default 50, newest first). |
| `only` | string | — | — | history: keep one action name, e.g. click, fill or press. |
| `status` | string | — | — | history: keep one outcome, e.g. ok, blocked or unverified. |
| `seq` | integer | — | — | history: read one record by its seq. |
| `sinceSeq` | integer | — | — | history: only records newer than this seq. |
| `snapshot` | boolean | — | — | history: include the pre-click text snapshots (default true). |
| `dry` | boolean | — | — | undo: report what would be reverted without writing anything. |

## `hypr_app`

- **用途**：Explain and fix the accessibility bridge of GTK, Qt and Firefox applications.
- **action**：`status` `enable` `disable` `env-for` `relaunch` `probe-webview`
- **返回**：{ apps:[{ name, pid, class, toolkit, a11y:{ content, bridged, needs }, browser, ocr }] } for `status`; `capabilities` → { a11y, browser, ocr, toolkit }
- **相关配置**：a11y.*, browser.*
- **源码**：`lib/tools/app.js`

| 参数 | 类型 | 必填 | 取值 | 说明 |
| --- | --- | --- | --- | --- |
| `action` | string | 是 | `status` `enable` `disable` `env-for` `relaunch` `probe-webview` |  |
| `name` | string | — | — | Application name or a process-name substring, e.g. "firefox". |
| `toolkit` | string | — | `gtk3` `gtk4` `qt5` `qt6` `firefox` `gecko` …(7) | env-for: the toolkit to explain. |
| `args` | array | — | — | relaunch: an explicit command line (default: the running one). |
| `a11y` | boolean | — | — | relaunch: add the switch the stack needs to expose a tree — --force-renderer-accessibility for Electron/CEF, GNOME_ACCESSIBILITY for Gecko. |
| `host` | string | — | — | probe-webview: the inspector host to test (default 127.0.0.1). |
| `port` | integer | — | — | probe-webview: the inspector port to test (default 9222). |

## `hypr_bar`

- **用途**：Read the status bar (waybar/polybar) and control it.
- **action**：`status` `toggle` `reload`
- **返回**：{ bars:[{ namespace, monitor, layers, modules:[{ name, text, description, rect }] }] }
- **相关配置**：—
- **源码**：`lib/tools/bar.js`

| 参数 | 类型 | 必填 | 取值 | 说明 |
| --- | --- | --- | --- | --- |
| `action` | string | 是 | `status` `toggle` `reload` |  |

## `hypr_browser`

- **用途**：Read and drive the page inside Firefox through WebDriver BiDi, which is the only channel that sees the DOM: "status" reports whether the agent is reachable and where the profile is; "enable" (confirm:true) relaunches Firefox with the debugging port and reopens the page that was visible; "text" returns what the page says, and "tree"/"find" return the DOM elements with an id (tabs and frames are "tabs"); "click"/"fill"/"type"/"key"/"select-option"/"check"/"scroll"/"hover" act on one element and report whether anything changed; "wait" waits for text, an element state, an idle page, a navigation to start or the page to finish loading; "prompt" answers a native alert/confirm/prompt, which stays open until it is accepted or dismissed.
- **action**：`status` `enable` `attach` `detach` `tabs` `select` `tree` `text` `find` `tables` `click` `fill` `type` `key` `select-option` `check` `scroll` `hover` `wait` `evaluate` `open` `reload` `back` `forward` `prompt`
- **返回**：{ action, sessionId, tabs[], url, title, lines[], elements[], verified, mutationsBefore, mutationsAfter, value }
- **相关配置**：browser.*, safety.*
- **源码**：`lib/tools/browser.js`

| 参数 | 类型 | 必填 | 取值 | 说明 |
| --- | --- | --- | --- | --- |
| `action` | string | 是 | `status` `enable` `attach` `detach` `tabs` `select` …(25) |  |
| `port` | integer | — | — | Remote Agent port (default browser.port, 9222). |
| `profile` | string | — | — | Firefox profile directory (default: auto-detected). |
| `confirm` | boolean | — | — | Allow enable (restart Firefox) and a destructive click. |
| `force` | boolean | — | — | enable: restart even when the agent already answers (clears a session another client holds). |
| `url` | string | — | — | open: the URL to navigate to. enable: the page to reopen. |
| `tab` | string | — | — | Tab selector: an index, a title substring or a URL substring. |
| `query` | string | — | — | Keep elements whose label/value contains this text. |
| `role` | string | — | — | Keep elements with this role, e.g. button, textbox, link, checkbox. |
| `index` | integer | — | — | Which match to use when several are equally good (default 0). |
| `id` | string | — | — | Element id from hypr_browser find or hypr_read (el:<n>:<m>). |
| `text` | string | — | — | fill/type: the text to write. wait: the text to wait for. |
| `value` | string | — | — | select-option: the option value or label. |
| `key` | string | — | — | key: the key to press, e.g. Enter, Escape, Tab, Ctrl+S. |
| `mode` | string | — | `appear` `disappear` `idle` `visible` `gone` `navigation` …(7) | wait: what to wait for; "navigation" for a new navigation to start, "load" for the page to finish loading. |
| `deltaY` | number | — | — | scroll: vertical pixels (positive scrolls down). |
| `deltaX` | number | — | — | scroll: horizontal pixels. |
| `maxLines` | integer | — | — | Maximum text lines to return (default 120). |
| `maxElements` | integer | — | — | Maximum elements to return (default 80). |
| `expression` | string | — | — | evaluate: a JavaScript expression evaluated in the page (allowed unless browser.allowEval is false). |
| `accept` | boolean | — | — | prompt: accept (default true) or dismiss the native dialog. |
| `timeoutMs` | integer | — | — | Deadline in milliseconds (default 8000). |
| `full` | boolean | — | — | Return the whole page instead of the filtered view. |

## `hypr_history`

- **用途**：Read the history of a Firefox profile from places.sqlite, and open one page.
- **action**：`visits` `pages` `search` `open` `profiles`
- **相关配置**：browser.profile
- **源码**：`lib/tools/history.js`

| 参数 | 类型 | 必填 | 取值 | 说明 |
| --- | --- | --- | --- | --- |
| `action` | string | 是 | `visits` `pages` `search` `open` `profiles` | The history operation. |
| `query` | string | — | — | search: the text a title, URL or host has to contain. open: the page to open. |
| `url` | string | — | — | open: an exact URL instead of a query. |
| `host` | string | — | — | pages / search: keep one site, e.g. github.com (www. is ignored). |
| `since` | string | — | — | visits: only visits at or after this time, e.g. 2026-12-01 or 2h. |
| `until` | string | — | — | visits: only visits at or before this time. |
| `order` | string | — | `visits` `frecency` | pages: sort by visit count (default) or by frecency, which is what the address bar ranks by. |
| `dedupe` | boolean | — | — | visits: keep only the newest visit per URL (default false, one row per visit). |
| `index` | integer | — | — | open: which match to use (default 0); search returns every match, so it ignores index. |
| `profile` | string | — | — | The Firefox profile name or path; omitted uses the one Firefox used last. |
| `maxResults` | integer | — | — | Maximum rows to return (default 50). |

## `hypr_firefox`

- **用途**：Read the rest of a Firefox profile: the tabs open right now, the form history, the preferences, site permissions, cookies, addons, stored icons, per-site zoom and certificate overrides.
- **action**：`profile` `session` `formhistory` `prefs` `permissions` `cookies` `extensions` `favicons` `zoom` `certificates`
- **相关配置**：browser.profile
- **源码**：`lib/tools/firefox.js`

| 参数 | 类型 | 必填 | 取值 | 说明 |
| --- | --- | --- | --- | --- |
| `action` | string | 是 | `profile` `session` `formhistory` `prefs` `permissions` `cookies` …(10) | What to read. |
| `profile` | string | — | — | The Firefox profile name or path; omitted uses the one Firefox used last. |
| `query` | string | — | — | formhistory / prefs / permissions / favicons: keep the entries whose name or value contains this text. |
| `field` | string | — | — | formhistory: keep one field name, e.g. email or searchbar-history. |
| `host` | string | — | — | cookies: keep one site, e.g. github.com. |
| `type` | string | — | — | extensions: keep one addon type, e.g. theme or extension. |
| `includeValues` | boolean | — | — | cookies: include the cookie value, which is a credential (default false). |
| `maxResults` | integer | — | — | Maximum rows to return (default per action). |

## `hypr_bookmarks`

- **用途**：Read the bookmarks of a Firefox profile from places.sqlite, and open one.
- **action**：`list` `search` `open` `profiles`
- **相关配置**：browser.profile
- **源码**：`lib/tools/bookmarks.js`

| 参数 | 类型 | 必填 | 取值 | 说明 |
| --- | --- | --- | --- | --- |
| `action` | string | 是 | `list` `search` `open` `profiles` | The bookmark operation. |
| `folder` | string | — | — | list: keep one folder; a nested path such as menu or Linux文档 matches any ancestor. |
| `query` | string | — | — | search: the text a title or URL has to contain. open: the bookmark to open. |
| `url` | string | — | — | open: an exact URL instead of a query. |
| `index` | integer | — | — | open: which match to use (default 0); search returns every match, so it ignores index. |
| `profile` | string | — | — | The Firefox profile name or path; omitted uses the one Firefox used last. |
| `maxResults` | integer | — | — | Maximum bookmarks to return (default 200). |

## `hypr_capture`

- **用途**：Capture the Hyprland screen and return the image itself to image-capable models.
- **返回**：image block + { path, bytes, width, height, frame:{x,y,w,h}, scale, format }
- **相关配置**：capture.*
- **源码**：`lib/tools/capture.js`

| 参数 | 类型 | 必填 | 取值 | 说明 |
| --- | --- | --- | --- | --- |
| `target` | string | — | `monitor` `window` `region` `all` | Capture target (default monitor). |
| `monitor` | string | — | — | Monitor name (target monitor). |
| `window` | string | — | — | Window selector (target window). |
| `region` | — | — | — | Logical rectangle (target region). |
| `scale` | number | — | — | Output scale 0.05-1 (default 1); use "native" via native_scale. |
| `native_scale` | boolean | — | — | Capture at the monitor native scale instead of 1:1 logical. |
| `format` | string | — | `jpeg` `png` `webp` | Image format (default jpeg). |
| `quality` | integer | — | — | Encoder quality 1-100 (default 80). |
| `attach` | boolean | — | — | Return the image to the model (default: when the routed model accepts images). |
| `save` | boolean | — | — | Keep a copy in the plugin cache (default true). |
| `path` | string | — | — | Also write the image to this absolute path. |
| `to_clipboard` | boolean | — | — | Put the captured image on the clipboard as PNG after taking it. |

## `hypr_clipboard`

- **用途**：Read or write the Wayland text clipboard.
- **action**：`get` `set` `paste` `history` `decode` `types` `has-image` `get-image` `set-image` `has-files` `get-files` `set-files`
- **返回**：{ text } / { entries[] } / { types[] } / { decoded }
- **相关配置**：—
- **源码**：`lib/tools/clipboard.js`

| 参数 | 类型 | 必填 | 取值 | 说明 |
| --- | --- | --- | --- | --- |
| `action` | string | 是 | `get` `set` `paste` `history` `decode` `types` …(12) |  |
| `text` | string | — | — | Text for set/paste. |
| `window` | string | — | — | Window selector for paste (default focused window). |
| `limit` | integer | — | — | Maximum characters returned by get (default 4000). |
| `method` | string | — | `auto` `keys` `clipboard` | Typing method for paste (default auto). |
| `id` | string | — | — | decode: cliphist entry id. |
| `primary` | boolean | — | — | Read or write the PRIMARY selection instead of the clipboard. |
| `path` | string | — | — | get-image: where to write the file; set-image: the image file to put on the clipboard. |
| `save` | boolean | — | — | get-image: keep the file in the plugin cache (default true); false writes to the temporary directory. |
| `paths` | array | — | — | set-files: the files to put on the clipboard as text/uri-list, the way a file manager copy leaves them. |
| `paste_once` | boolean | — | — | set-files: serve one paste and exit (default false, the way a file manager copy keeps the selection). A one-shot list is told apart by the clipboard being empty after the paste. |

## `hypr_config`

- **用途**：Read and change Hyprland configuration at runtime.
- **action**：`get` `set` `describe` `rules` `rules-list` `animations` `bind` `unbind` `binds` `reload` `errors` `global` `submap`
- **返回**：{ path, value } / { options[], count } / { rules[], count } / { animations[], count, overridden } / { binds[] } / { errors[] } / { applied, value, errors }
- **相关配置**：dryRun
- **源码**：`lib/tools/config.js`

| 参数 | 类型 | 必填 | 取值 | 说明 |
| --- | --- | --- | --- | --- |
| `action` | string | 是 | `get` `set` `describe` `rules` `rules-list` `animations` …(13) |  |
| `path` | string | — | — | Dotted config path for get/set, e.g. general.gaps_in; global: the shortcut name ("app:name"); submap: the submap name (empty leaves it). |
| `value` | — | — | — | New value for "set" (number, string, boolean, table or gradient). |
| `values` | — | — | — | Nested config table for "set" (applied in one call). |
| `query` | string | — | — | Substring filter for "describe". |
| `limit` | integer | — | — | Maximum describe results (default 30). |
| `kind` | string | — | `window` `workspace` `layer` `monitor` | Rule kind for "rules". rules-list lists the workspace rules Hyprland holds now, which is the only kind it can list. |
| `rule` | — | — | — | Rule table: window {match={...}, ...effects}, workspace {workspace=..., ...}, layer, monitor. |
| `keys` | string | — | — | Key combination for bind/unbind, e.g. "SUPER+SHIFT+T". |
| `dispatcher` | string | — | — | Dispatcher path below hl.dsp, e.g. "exec_cmd", "window.close", "focus". |
| `dispatcher_args` | — | — | — | Dispatcher argument (table or string). |
| `bind_options` | — | — | — | hl.bind options: {repeating, locked, release, non_consuming, auto_consuming, transparent, ignore_mods, long_press, mouse, description}. |
| `full` | boolean | — | — | reload: perform a full config reset. |

## `hypr_events`

- **用途**：Read the Hyprland event stream or wait for one matching event before acting.
- **action**：`recent` `wait` `send`
- **返回**：{ events[] } for `recent`; { matched, event, elapsedMs } for `wait`
- **相关配置**：events.*
- **源码**：`lib/tools/events.js`

| 参数 | 类型 | 必填 | 取值 | 说明 |
| --- | --- | --- | --- | --- |
| `action` | string | 是 | `recent` `wait` `send` |  |
| `name` | string | — | — | Event name (optionally a prefix, e.g. "window".) |
| `match` | object | — | — | Field filters applied to the event payload. |
| `limit` | integer | — | — | recent: maximum events (default 20). |
| `timeoutMs` | integer | — | — | wait: timeout in milliseconds (default 5000, max 120000). |
| `snapshot` | boolean | — | — | wait: include a snapshot of the active window/workspace on match (default true). |
| `data` | string | — | — | send: the event payload delivered to every client listening on the socket (hyprland emits it as "custom>data"). |

## `hypr_exec`

- **用途**：Launch an application (through Hyprland so window rules apply, or directly with argv to learn its pid), optionally wait for its window, and push a Hyprland notification.
- **action**：`run` `notify` `open` `force_renderer_reload` `force_idle` `release_input_capture` `no_op`
- **返回**：{ pid, window } / { sent }
- **相关配置**：safety.allowExit, safety.allowPower
- **源码**：`lib/tools/exec.js`

| 参数 | 类型 | 必填 | 取值 | 说明 |
| --- | --- | --- | --- | --- |
| `action` | string | 是 | `run` `notify` `open` `force_renderer_reload` `force_idle` `release_input_capture` …(7) |  |
| `command` | string | — | — | Shell command for "run" (executed through the compositor). |
| `argv` | array | — | — | Direct argv for "run" (no shell; returns the pid). |
| `env` | object | — | — | Environment for the launched program, e.g. {GTK_MODULES: "gail:atk-bridge"} to expose accessibility. |
| `rules` | — | — | — | Window rules applied to the launched window: {workspace, float, move, size, no_initial_focus, ...}. |
| `wait` | object | — | — | Wait for the launched window. |
| `text` | string | — | — | Notification text. |
| `durationMs` | integer | — | — | Notification duration (default 3000). |
| `icon` | string | — | `none` `warn` `warning` `info` `hint` `err` …(10) | Notification icon (default info). |
| `color` | — | — | — | Notification color (0 for the icon default). |
| `font_size` | integer | — | — |  |
| `seconds` | number | — | — | force_idle: how long to stay idle before the renderer is forced (default 0). |

## `hypr_help`

- **用途**：Return this plugin embedded Hyprland reference: coordinate model, dispatcher table, window/workspace rules, event names, selector grammar and the per-layout message vocabulary.
- **返回**：{ topic, text } or { topics[] }
- **相关配置**：—
- **源码**：`lib/tools/help.js`

| 参数 | 类型 | 必填 | 取值 | 说明 |
| --- | --- | --- | --- | --- |
| `topic` | string | — | `all` `computer` `pointer` `coordinates` `dispatchers` `rules` …(9) | Reference section (default all). |

## `hypr_input`

- **用途**：Inject real input into Hyprland.
- **action**：`pointer` `key` `text` `scroll` `devices` `device-info` `capture`
- **返回**：{ applied, cursor:{x,y}, focus, verified, hint }
- **相关配置**：input.enabled, safety.*
- **源码**：`lib/tools/input.js`

| 参数 | 类型 | 必填 | 取值 | 说明 |
| --- | --- | --- | --- | --- |
| `action` | string | — | `pointer` `key` `text` `scroll` `devices` `device-info` …(7) | Required unless target names an element, which implies activate. |
| `kind` | string | — | `move` `click` `dblclick` `rightclick` `middleclick` `down` …(12) | Pointer gesture (action "pointer"). |
| `at` | — | — | — |  |
| `clearDrag` | boolean | — | — | click: cancel a drag-and-drop stuck in the compositor first (it silently drops every button). |
| `corner` | integer | — | — | corner: 0 top-left, 1 top-right, 2 bottom-left, 3 bottom-right (default 0). |
| `button` | string | — | — | click/down/up/drag: left, right, middle, side, extra, forward, back, task, or an evdev code such as 272. |
| `axis` | string | — | `vertical` `horizontal` | scroll: which axis (default vertical). |
| `source` | string | — | `wheel` `finger` `continuous` `wheel_tilt` | scroll: what produced it. wheel sends discrete notches (default); finger/continuous send one smooth vector then a stop, as a touchpad does. |
| `steps` | integer | — | — | scroll: wheel notches (default 1, max 50); drag: interpolation steps. |
| `intervalMs` | integer | — | — | scroll: gap between notches in ms (default 12). binds:scroll_event_delay drops a wheel bind when two scrolls are closer than 300 ms, so use 350+ to fire a wheel bind. |
| `value` | number | — | — | scroll: touchpad units for one continuous vector (default 15 per notch). |
| `stop` | boolean | — | — | scroll: send the axis stop a touchpad reports (default true for finger/continuous). |
| `modifiers` | array | — | — | click/down/up/drag: keyboard keys to hold during it, modifiers only. A window drag needs ["SUPER"] plus a FLOATING window: a tiled one is positioned by the layout, so float it with hypr_window first. Measured, 200px lands at 199px. |
| `durationMs` | number | — | — | drag: how long the drag takes (default 500, 0 places instantly). |
| `from` | — | — | — | Drag start point. |
| `to` | — | — | — | Drag end point. |
| `count` | integer | — | — | Click count (1-3). |
| `dx` | number | — | — | Horizontal scroll amount per notch. |
| `dy` | number | — | — | Vertical scroll amount per notch (positive scrolls down). |
| `keys` | string | — | — | Key combination such as "SUPER+SHIFT+Q" or "CTRL+c". |
| `mode` | string | — | `tap` `down` `up` | Key mode (default tap). |
| `window` | string | — | — | Window selector used as the key target (default focused window). |
| `text` | string | — | — | Text to type (action "text"). |
| `method` | string | — | `auto` `keys` `clipboard` | Typing method (default auto). |
| `target` | string | — | — | Element id from hypr_read (el:<n>:<m>), or a text/name/role selector such as "button:保存". Clicking it names the control instead of a coordinate. |
| `confirm` | boolean | — | — | Allow an element whose label is destructive (删除/清空/退出/…). Without it such a click is refused and nothing happens. |
| `expect` | string | — | — | After the action, wait until this text appears on screen (up to timeoutMs) and report verified. |
| `expectGone` | string | — | — | After the action, wait until this text disappears and report verified. |
| `verify` | boolean | — | — | Verify the action landed (default true for target clicks). |

## `hypr_keys`

- **用途**：Understand the Hyprland configuration of whoever owns this session, then use it.
- **action**：`configs` `list` `press` `scripts` `script`
- **返回**：{ configs[] } / { binds[] } / { scripts[] } / { ran, stdout, stderr }
- **相关配置**：keys.config
- **源码**：`lib/tools/keys.js`

| 参数 | 类型 | 必填 | 取值 | 说明 |
| --- | --- | --- | --- | --- |
| `action` | string | 是 | `configs` `list` `press` `scripts` `script` |  |
| `config` | string | — | — | Restrict to one config path or file name, e.g. hyprland.lua. |
| `combo` | string | — | — | press: the combo to run, e.g. "SUPER + SHIFT + N". |
| `query` | string | — | — | list: filter by combo or description substring. |
| `script` | string | — | — | script: the script file name, e.g. WallpaperSelect.sh. |
| `args` | string | — | — | script: space-separated arguments, e.g. "--inc". |
| `limit` | integer | — | — | list/scripts: maximum rows (default 200). |
| `confirm` | boolean | — | — | press/script: allow a destructive binding or script (one that closes, kills, locks, powers off or cuts connectivity). |

## `hypr_layout`

- **用途**：Inspect and drive the window layout.
- **action**：`state` `set` `message` `scroll` `help`
- **返回**：{ workspaces:[{ name, layout }] } / { applied }
- **相关配置**：—
- **源码**：`lib/tools/layout.js`

| 参数 | 类型 | 必填 | 取值 | 说明 |
| --- | --- | --- | --- | --- |
| `action` | string | 是 | `state` `set` `message` `scroll` `help` |  |
| `layout` | string | — | — | dwindle, master, scrolling, monocle, or lua:<name>. |
| `workspace` | string | — | — | Workspace selector for "set" (omit to change the default layout). |
| `message` | string | — | — | Layout message for "message". |
| `direction` | string | — | `left` `right` | scroll: which way to move through the tape. |
| `columns` | integer | — | — | scroll: how many columns to move (default 1). |
| `layout_opts_direction` | string | — | — | For "set": scrolling direction or master orientation (layout_opts). |

## `hypr_lock`

- **用途**：Inspect and control the session lock.
- **action**：`status` `lock` `clear`
- **返回**：{ locked, clients[], layers }
- **相关配置**：safety.allowUnlock
- **源码**：`lib/tools/lock.js`

| 参数 | 类型 | 必填 | 取值 | 说明 |
| --- | --- | --- | --- | --- |
| `action` | string | 是 | `status` `lock` `clear` |  |
| `grace` | integer | — | — | lock: seconds before authentication is required (hyprlock --grace). |
| `command` | string | — | — | lock: explicit lock command (default "hyprlock"). |

## `hypr_look`

- **用途**：Look at the Hyprland desktop the way a human would: a sharp capture of one monitor, window or region, optionally zoomed (point filter, no invented detail), with a labelled coordinate grid and a crosshair at the pointer.
- **返回**：{ target, frame, zoom, zoomRequested, capped, scale, pixelRatio, grid, gridStyle, cursor, mapping, tiles, look:[{ frame, zoom, scale, width, height, steps, samples:[{ point, imagePixel, hex, rgb }] }] }
- **相关配置**：capture.*, perf.captureCacheMs
- **源码**：`lib/tools/look.js`

| 参数 | 类型 | 必填 | 取值 | 说明 |
| --- | --- | --- | --- | --- |
| `target` | string | — | `monitor` `window` `region` `all` | Area to look at (default monitor). |
| `monitor` | string | — | — | Monitor name for target monitor. |
| `window` | string | — | — | Window selector for target window. |
| `region` | — | — | — | Logical rectangle for target region. |
| `zoom` | number | — | — | Magnification 1-8 (capped so the image stays readable, default 1). |
| `grid` | boolean | — | — | Draw ruler ticks and coordinate labels (default true). |
| `gridStyle` | string | — | `ticks` `lines` | ticks (default) mark the edges without covering content; lines draw the full grid. |
| `gridStep` | number | — | — | Grid spacing in logical pixels (default: about 1/8 of the area). |
| `markers` | array | — | — | Hollow rings at logical points, to see where a click will land. |
| `rectangles` | array | — | — | Outlines at logical rectangles, e.g. a window or a target area. |
| `measure` | object | — | — | Draw a line between two logical points and report the distance. |
| `probe` | array | — | — | Sample these logical points from the raw capture and return their colours, unaffected by grid, cursor or markers. |
| `decorate` | boolean | — | — | Draw overlays at all (default true); false returns the raw capture for pixel-critical work. |
| `maxEdge` | integer | — | — | Longest image edge in pixels (default 1800, max 4096): a bigger value allows more magnification but the harness may downscale it. |
| `cursor` | boolean | — | — | Draw a crosshair at the pointer (default true). |
| `tiles` | object | — | — | Split the area into tiles, each returned as its own image. |
| `quality` | integer | — | — | JPEG quality 1-100 (default 85). |
| `format` | string | — | `jpeg` `png` | Image format (default jpeg). |
| `cursorImage` | boolean | — | — | Include the compositor cursor image in the capture (grim -c). |
| `clean` | boolean | — | — | Hide bars while capturing, then restore them, for an unobstructed view. |
| `attach` | boolean | — | — | Return the image to the model (default: when the routed model accepts images). |
| `save` | boolean | — | — | Keep a copy in the plugin cache (default false). |

## `hypr_lua`

- **用途**：Run a Lua function body inside Hyprland persistent Lua state (the same state as the user config).
- **返回**：the `return` value of the code, or null
- **相关配置**：timeouts.lua, dryRun
- **源码**：`lib/tools/lua.js`

| 参数 | 类型 | 必填 | 取值 | 说明 |
| --- | --- | --- | --- | --- |
| `code` | string | 是 | — | Lua function body. Use "return <value>" to yield a result. |

## `hypr_monitor`

- **用途**：Focus, power and configure Hyprland monitors.
- **action**：`state` `focus` `dpms` `configure` `fake_output`
- **返回**：{ monitors[] } / { applied, monitor }
- **相关配置**：—
- **源码**：`lib/tools/monitor.js`

| 参数 | 类型 | 必填 | 取值 | 说明 |
| --- | --- | --- | --- | --- |
| `action` | string | 是 | `state` `focus` `dpms` `configure` `fake_output` |  |
| `monitor` | string | — | — | Output name (eDP-1, DP-1) or "desc:..." description prefix. |
| `dpms` | string | — | `on` `off` `toggle` |  |
| `mode` | string | — | — | Mode: preferred, highres, highrr, maxwidth, WxH@Hz, or "modeline ...". |
| `position` | string | — | — | Position: auto, auto-right, auto-left, auto-up, auto-down, or "x,y". |
| `scale` | string | — | — | Scale factor or "auto". |
| `transform` | integer | — | — | Transform 0-7. |
| `mirror` | string | — | — | Output to mirror. |
| `disabled` | boolean | — | — |  |
| `reserved_area` | string | — | — | Reserved area: integer or css gaps "top right bottom left". |
| `vrr` | integer | — | — | VRR mode -1..3. |
| `bitdepth` | integer | — | — |  |
| `cm` | string | — | — | Color management preset. |
| `backend` | string | — | `headless` `wayland` `auto` | Backend for fake_output create. |
| `name` | string | — | — | Fake output name. |
| `remove` | boolean | — | — | Remove a fake output instead of creating it. |
| `screenshot` | — | — | — |  |

## `hypr_overview`

- **用途**：Summarise the desktop in one image: every visible window is captured, scaled into a thumbnail with its class and title burned in, and montaged into a grid.
- **返回**：image block + { cells:[{ class, title, window, frame }], columns, windows }
- **相关配置**：capture.*
- **源码**：`lib/tools/overview.js`

| 参数 | 类型 | 必填 | 取值 | 说明 |
| --- | --- | --- | --- | --- |
| `maxWindows` | integer | — | — | Windows to include (default 6, max 12). |
| `columns` | integer | — | — | Grid columns (default 2 or 3). |
| `quality` | integer | — | — | JPEG quality 1-100 (default 80). |
| `attach` | boolean | — | — | Return the image to the model (default: when the routed model accepts images). |
| `save` | boolean | — | — | Keep a copy in the plugin cache (default false). |

## `hypr_pixel`

- **用途**：Read the exact composited colour at a logical coordinate, or the average colour of a rectangle.
- **返回**：{ x, y, w, h, hex, rgb, alpha, point } for one point; { count, distinct, samples:[{ point, imagePixel, hex, rgb }] } for points
- **相关配置**：perf.captureCacheMs
- **源码**：`lib/tools/pixel.js`

| 参数 | 类型 | 必填 | 取值 | 说明 |
| --- | --- | --- | --- | --- |
| `x` | number | 是 | — | Logical x. |
| `y` | number | 是 | — | Logical y. |
| `w` | number | — | — | Rectangle width for an average sample (default 1). |
| `h` | number | — | — | Rectangle height for an average sample (default 1). |
| `points` | array | — | — | Sample up to 64 logical points in one capture; each gets its own colour. |

## `hypr_read`

- **用途**：Read the screen as text instead of pixels: visible lines in reading order, the actionable elements with an id, their role, label, state and rectangle, and any table as headers plus rows.
- **返回**：{ target, app, window, generation, takenAt, lines[], elements[], tables[], modal, sources, truncated:{ text, elements } }
- **相关配置**：a11y.*, browser.*
- **源码**：`lib/tools/read.js`

| 参数 | 类型 | 必填 | 取值 | 说明 |
| --- | --- | --- | --- | --- |
| `target` | string | — | `screen` `window` | What to read (default screen). |
| `window` | string | — | — | Window selector for target window (default: the active window). |
| `app` | string | — | — | Application name to read, e.g. firefox. |
| `sources` | array | — | — | Which sources to use (default ["a11y"]). |
| `query` | string | — | — | Keep only lines and elements containing this text (case-insensitive). |
| `roles` | array | — | — | Keep only these roles, e.g. ["push button"]. |
| `tables` | boolean | — | — | Include tables (default true). |
| `maxLines` | integer | — | — | Maximum text lines to return (default 120). |
| `maxElements` | integer | — | — | Maximum elements to return (default 80, 0 skips them). |
| `depth` | integer | — | — | Maximum tree depth (default 18). |
| `maxNodes` | integer | — | — | Maximum nodes to walk (default 4000). |

## `hypr_record`

- **用途**：Record the Hyprland screen through wf-recorder, as a session that stops itself at record.maxDurationMs or record.maxBytes and says which limit fired.
- **action**：`start` `stop` `status`
- **相关配置**：record.*
- **源码**：`lib/tools/record.js`

| 参数 | 类型 | 必填 | 取值 | 说明 |
| --- | --- | --- | --- | --- |
| `action` | string | 是 | `start` `stop` `status` | The recording operation. |
| `path` | string | — | — | start: absolute output file; omitted uses record.dir plus a timestamp. |
| `target` | string | — | `monitor` `region` | start: what to record (default monitor). |
| `monitor` | string | — | — | start: the monitor name, e.g. eDP-1; omitted uses the focused one. |
| `region` | — | — | — | start: logical rectangle when target is region. |
| `audio` | boolean | — | — | start: also record audio (default record.audio). |
| `audioDevice` | string | — | — | start: the audio source; omitted uses the default sink monitor. |
| `mic` | boolean | — | — | start: record from the MICROPHONE instead of the system monitor (sets audio with a source). |
| `micDevice` | string | — | — | start: the microphone name; omitted uses the default input source. |
| `camera` | boolean | — | — | start: also record the camera. This build cannot put it in the same file, so the answer names the separate clip. |
| `cameraDevice` | string | — | — | start with camera:true: the camera node or index (default the first camera). |
| `format` | string | — | `mp4` `mkv` `webm` | start: container (default record.format). |
| `framerate` | integer | — | — | start: frames per second (default record.framerate). |
| `codec` | string | — | — | start: video codec (default record.codec); auto picks one for the format. |

## `hypr_state`

- **用途**：Read Hyprland desktop state: version, monitors (logical boxes), workspaces, windows, active window/workspace, layer surfaces, input devices, key binds, submap, cursor position, config errors, loaded plugins, animation configuration, workspace rules, window decorations, global shortcuts, per-workspace layouts and synthetic-input availability.
- **返回**：{ <section>: … } plus `cached` / `generation`; `raw` returns the verbatim hyprctl reply
- **相关配置**：perf.stateCacheMs
- **源码**：`lib/tools/state.js`

| 参数 | 类型 | 必填 | 取值 | 说明 |
| --- | --- | --- | --- | --- |
| `what` | array | — | `summary` `version` `monitors` `workspaces` `windows` `activewindow` …(23) | State sections to return. Defaults to ["summary"]. |
| `window` | object | — | — | Filter for the windows section. |
| `limit` | integer | — | — | Maximum number of windows to return (default 100, max 500). |
| `raw` | object | 是 | — | Raw hyprctl read command, used with what:["raw"]. |

## `hypr_tray`

- **用途**：Read and drive the tray (status notifier) icons a bar hosts, and the menus they own.
- **action**：`status` `menu` `click`
- **返回**：{ action, watcher, count, items:[{ registered, destination, path, id, title, status, menu, hasMenu, icon }] }
- **相关配置**：—
- **源码**：`lib/tools/tray.js`

| 参数 | 类型 | 必填 | 取值 | 说明 |
| --- | --- | --- | --- | --- |
| `action` | string | 是 | `status` `menu` `click` |  |
| `item` | string | — | — | Tray item selector: title substring, item id, registered name, or "active" for the active one. Omit for the first. |
| `id` | number | — | — | click: the dbusmenu entry id to trigger (from "menu"). |
| `label` | string | — | — | click: the entry label instead of "id" — an id is rebuilt on every menu read, a label is not. |
| `all` | boolean | — | — | status: read every item\'s menu as well, not just the list. |

A tray icon is not a window: a bar hosts it and the application owns the menu over
DBus. A synthetic click reaches the bar's tray widget, not the application, so an
application-owned menu (Clash Verge, Qt and GTK tray apps) never opens from one and
stays a tooltip. That is a property of who renders the menu, not of the pointer, so
the menu is read and driven through the protocol that carries it:

- `status` reads `org.kde.StatusNotifierWatcher.RegisteredStatusNotifierItems`,
  then each item's `Id`, `Title`, `Status`, `IconName` and `Menu` object path.
- `menu` reads `com.canonical.dbusmenu.GetLayout` and flattens the tree into
  entries with an id, label, depth, enabled flag and `checked` for a toggle.
  The reply is `(revision, root)`, and every child is a `v` wrapper: reading
  `data[0]` as the root, or a wrapper as a node, made every menu empty.
- `click` sends `com.canonical.dbusmenu.Event(id, "clicked")`, which is exactly
  what picking that entry in the menu does. The `data` argument is a variant and
  carries its own type prefix (`i 0`); a bare `0` is rejected before it reaches
  the application.

**A menu id is rebuilt on every read** (a toggle moved `Dashboard` from 189 to 347),
so an id only holds between one `menu` and the `click` that follows it. Pass
`label` to name the entry across calls: it is matched case-insensitively, then as a
substring, and an unknown label is refused with the labels that do exist.

Items without a dbusmenu answer `hasMenu:false` instead of failing.

## `hypr_wait`

- **用途**：Wait without polling by hand: "settle" captures the screen (or one region) repeatedly and resolves once the pixels stop changing, which is what a rendering application or an animation needs; "window" waits for a window selector to appear and returns it; "gone" waits for it to disappear; "layer"/"layer-gone" wait for a layer surface such as rofi, wofi or fuzzel, which are launchers rather than windows; "element" waits for one control to appear, disappear, become enabled, checked, focused, expanded, visible, to read back a value or to change state at all (which:"state" compares the control\'s own flags, not whether some text is on screen); "text"/"a11y" wait for text.
- **action**：`settle` `window` `gone` `layer` `layer-gone` `a11y` `text` `modal` `value` `element`
- **返回**：{ matched, elapsedMs, observed } / image block for `settle`
- **相关配置**：perf.stateCacheMs
- **源码**：`lib/tools/wait.js`

| 参数 | 类型 | 必填 | 取值 | 说明 |
| --- | --- | --- | --- | --- |
| `action` | string | 是 | `settle` `window` `gone` `layer` `layer-gone` `a11y` …(10) |  |
| `monitor` | string | — | — | settle: monitor name (default focused monitor). |
| `region` | object | 是 | — | settle: logical rectangle to watch instead of the whole monitor. |
| `window` | string | — | — | window/gone: window selector to wait for. |
| `namespace` | string | — | — | layer/layer-gone: layer namespace, e.g. rofi, wofi or fuzzel. |
| `app` | string | — | — | a11y: restrict to one application name. |
| `role` | string | — | — | a11y: role substring, e.g. button or document web. |
| `query` | string | — | — | a11y: text or /regex/ matched against role, name and text. |
| `text` | string | — | — | text/value: the literal text to wait for (or the value a field must read back). |
| `mode` | string | — | `appear` `disappear` `gone` `state` | a11y: what to wait for (default appear); "state" waits for an element state change. |
| `which` | string | — | `appear` `disappear` `enabled` `disabled` `checked` `unchecked` …(15) | element: the state to wait for (appear, enabled, checked, focused, value, name, ...). |
| `target` | string | — | — | value: element id from hypr_read. |
| `value` | string | — | — | value: the text the element must read back. |
| `timeoutMs` | integer | — | — | Deadline in milliseconds (default 5000, max 60000). |
| `intervalMs` | integer | — | — | settle: sampling interval (default 120ms). |
| `stable` | integer | — | — | settle: consecutive identical frames required (default 2). |

## `hypr_window`

- **用途**：Operate one Hyprland window: focus, close, kill, float, fullscreen (and read its state), pin, pseudo-tile, center, move, resize, swap, cycle, bring to top, swallow, tag, groups, z-order, dynamic properties (read and write) and signals.
- **action**：`focus` `close` `kill` `float` `fullscreen` `pin` `pseudo` `center` `move` `resize` `swap` `cycle_next` `tag` `clear_tags` `group_toggle` `group_next` `group_prev` `group_active` `group_lock` `group_move` `zorder` `set_prop` `signal` `deny_from_group` `bring_to_top` `fullscreen_state` `toggle_swallow` `group_lock_active` `get_prop`
- **返回**：{ windows[] } / { address, title, class, workspace, floating, rect }
- **相关配置**：safety.allowKill
- **源码**：`lib/tools/window.js`

| 参数 | 类型 | 必填 | 取值 | 说明 |
| --- | --- | --- | --- | --- |
| `action` | string | 是 | `focus` `close` `kill` `float` `fullscreen` `pin` …(29) | Operation to perform. |
| `window` | — | — | — |  |
| `x` | number | — | — | Target x (move) or width (resize), in logical layout pixels. |
| `y` | number | — | — | Target y (move) or height (resize), in logical layout pixels. |
| `relative` | boolean | — | — | Treat x/y as a delta. |
| `workspace` | string | — | — | Destination workspace selector (move). |
| `monitor` | string | — | — | Destination monitor name (move). |
| `direction` | string | — | `left` `right` `up` `down` |  |
| `follow` | boolean | — | — | Follow the window when moving to another workspace/monitor (default true). |
| `group_aware` | boolean | — | — |  |
| `into_group` | string | — | `left` `right` `up` `down` |  |
| `into_or_create_group` | string | — | `left` `right` `up` `down` |  |
| `out_of_group` | string | — | `left` `right` `up` `down` |  |
| `verb` | string | — | `toggle` `enable` `disable` | Tri-state verb for float/fullscreen/pin/pseudo/group_lock. |
| `fullscreen_mode` | string | — | `fullscreen` `maximized` |  |
| `layout_aware` | boolean | — | — | Use the layout fullscreen handler (scrolling supports it). |
| `target` | string | — | — | Other window selector for swap. |
| `next` | boolean | — | — |  |
| `prev` | boolean | — | — |  |
| `index` | number | — | — |  |
| `forward` | boolean | — | — |  |
| `all` | boolean | — | — |  |
| `prop` | string | — | — | set_prop / get_prop: the dynamic property name. |
| `value` | string | — | — |  |
| `signal` | integer | — | — |  |
| `tag` | string | — | — |  |
| `animate` | boolean | — | — | Ease coordinate moves/resizes (default true; floating windows only). |
| `durationMs` | number | — | — | Easing duration in milliseconds (default 160). |
| `easing` | string | — | `easeOutCubic` `linear` |  |
| `screenshot` | — | — | — |  |

## `hypr_workspace`

- **用途**：Switch, create, rename and move Hyprland workspaces, move windows between them, swap two monitors\' workspaces, toggle named special (scratchpad) workspaces and renumber a workspace.
- **action**：`focus` `create` `rename` `move` `move_window` `swap_monitors` `toggle_special` `change_id`
- **返回**：{ workspaces:[{ id, name, monitor }] } / { applied }
- **相关配置**：—
- **源码**：`lib/tools/workspace.js`

| 参数 | 类型 | 必填 | 取值 | 说明 |
| --- | --- | --- | --- | --- |
| `action` | string | 是 | `focus` `create` `rename` `move` `move_window` `swap_monitors` …(8) |  |
| `workspace` | string | — | — | Workspace name/id, or "special:name" where a workspace selector is expected. |
| `name` | string | — | — | New name (rename) or special-workspace name (toggle_special). |
| `monitor` | string | — | — | Target monitor name. |
| `monitor2` | string | — | — | Second monitor for swap_monitors. |
| `window` | string | — | — | Window selector for move_window (default activewindow). |
| `follow` | boolean | — | — | Follow the window when moving it (default true). |
| `id` | integer | — | — | New numeric id (change_id). |
| `screenshot` | — | — | — |  |


## `hypr_system`

- **用途**：Read the machine itself: battery percentage and remaining time, load average, memory and swap, thermal zones, disk usage, uptime and the boot time, and the heaviest processes.
- **action**：`capabilities` `battery` `load` `memory` `thermal` `disk` `uptime` `processes`
- **返回**：the action's own reading; `capabilities` → `{ available, unavailable }`
- **相关配置**：—
- **源码**：`lib/tools/system.js`

| 参数 | 类型 | 必填 | 取值 | 说明 |
| --- | --- | --- | --- | --- |
| `action` | string | 是 | `capabilities` `battery` `load` `memory` `thermal` `disk` …(8) | The reading to take. |
| `path` | string | — | — | disk: the mount point to measure (default "/"). |
| `limit` | integer | — | — | processes: how many to return, 1-500 (default 50). |
| `filter` | string | — | — | processes: keep only processes whose command or name contains this text. |

Every reading is a read of `/proc` or `/sys`: nothing is installed and nothing is
granted. A machine that has no battery or no thermal zone answers
`available:false` with the reason instead of failing, and a value that cannot be
read is `null`, never `NaN`.

## `hypr_snapshot`

- **用途**：Save where the windows are and put them back later: "capture" writes the workspace, monitor, floating state, pin, fullscreen and position of every window that exists; "diff" reports what differs from a snapshot; "restore" applies that difference one window at a time and reports each result; "list" and "delete" manage the files.
- **action**：`capture` `list` `diff` `restore` `delete`
- **返回**：`capture` → `{ id, path, windows, monitors }`; `diff`/`restore` → `{ changes, unchanged, missing, ambiguous }`
- **相关配置**：snapshot.dir, snapshot.max, snapshot.restoreTimeoutMs
- **源码**：`lib/tools/snapshot.js`

| 参数 | 类型 | 必填 | 取值 | 说明 |
| --- | --- | --- | --- | --- |
| `action` | string | 是 | `capture` `list` `diff` `restore` `delete` | The snapshot operation. |
| `id` | string | — | — | The snapshot id from action "list"; omitted uses the newest one. |
| `max` | integer | — | — | list: keep at most this many files, deleting the oldest (default 20). |
| `dry` | boolean | — | — | restore: report the plan without moving any window. |
| `label` | string | — | — | capture: a note stored with the snapshot. |
| `apps` | boolean | — | — | capture: also record the command line and working directory of each window process, so restore can relaunch them. restore: start the applications that are gone before placing the windows. |

A snapshot only rearranges windows that still exist: it never reopens a closed
window and never restores what an application holds inside itself, because the
compositor cannot reach either. A window that is gone is reported as `missing`
and the rest are still placed, one dispatch at a time.

## `hypr_devtools`

- **用途**：Read and drive the Firefox DevTools backend over its own remote protocol (RDP, port 6000): the complete network capture of a page AND the complete DOM with its computed styles.
- **action**：`status` `tabs` `target` `network` `request` `har` `console` `evaluate` `cookies` `replay` `debug` `sys` `storage` `clear` `start` `stop`

| 参数 | 类型 | 必填 | 取值 | 说明 |
| --- | --- | --- | --- | --- |
| `action` | string | 是 | `status` `tabs` `target` `network` `request` `har` …(16) | The operation to perform. |
| `port` | integer | — | — | The RDP port of the backend (default 6000). |
| `tab` | string | — | — | target: a tab index, or a title or URL substring (default: the first tab). |
| `profile` | string | — | — | start: the profile directory to use (default: the plugin cache). |
| `homepage` | string | — | — | start: the first page to open. |
| `mode` | string | — | `start` `stop` `dump` | network: begin recording, end it, or list what it recorded (default dump). |
| `url` | string | — | — | network: keep only requests whose URL contains this text. |
| `method` | string | — | — | network: keep only this HTTP method. |
| `status` | string | — | — | network: keep only this status, or a class such as 2xx. |
| `mime` | string | — | — | network: keep only this MIME type fragment. |
| `xhr` | boolean | — | — | network: keep only XHR/fetch requests. |
| `thirdParty` | boolean | — | — | network: keep only third-party requests. |
| `cached` | boolean | — | — | network: keep only requests answered from cache. |
| `include` | string | — | — | network: what to read per request, comma separated: headers, body, cookies, timings, stack (default all). |
| `limit` | integer | — | — | network/har/console: how many entries to return (1-5000). |
| `id` | integer | — | — | request: the resource id of one recorded request. |
| `path` | string | — | — | har: the file to write (default: the plugin cache). |
| `text` | string | — | — | evaluate: the expression to run in the page. |
| `waitMs` | integer | — | — | network: after start, wait this long for new requests before answering; debug wait-for-pause: how long to wait (0-120000). |
| `decoded` | boolean | — | — | network: include decoded bodies (default true). |
| `inPage` | boolean | — | — | replay: send inside the page (the live session and its cookies are attached, same-origin only) instead of as raw HTTP from this machine. |
| `cookie` | boolean | — | — | replay: attach the plugin session jar from hypr_http, e.g. a session cookie a login saved. |
| `insecure` | boolean | — | — | replay: accept a self-signed TLS certificate. |
| `redirect` | string | — | `manual` `follow` `error` | replay: redirect policy (default manual). |
| `maxRedirects` | integer | — | — | replay: how many redirects to follow (0-20, default 5). |
| `overwriteHeaders` | boolean | — | — | replay: replace every header with "headers" instead of merging into the recorded ones (default false). |
| `debugAction` | string | — | `attach` `detach` `interrupt` `resume` `sources` `source` …(18) | debug: the debugging step. attach, then sources and source read the script; a breakpoint-set holds a location; interrupt stops the page; frames read the pause (this backend answers none — see its "unsupported"). |
| `actor` | string | — | — | debug: the actor a step addresses (a source for source, a breakpoint for breakpoint-remove, a scope for bindings). |
| `xhrPath` | string | — | — | debug xhr-breakpoint-set: the URL a request must match; omitted means every request. |
| `line` | integer | — | — | debug: the 1-based line of a breakpoint-set. |
| `column` | integer | — | — | debug: the 0-based column of a breakpoint-set (default 0). |
| `condition` | string | — | — | debug: a breakpoint-set condition, evaluated as JavaScript. |
| `maxLines` | integer | — | — | debug: source: how many lines to list (default 400). |
| `maxBytes` | integer | — | — | debug: source: how many bytes to return (default 512 KiB). |
| `maxVariables` | integer | — | — | debug: bindings: how many variables to return (default 2000). |
| `name` | string | — | — | debug: variable: the variable name to read from a scope. |
| `enabled` | boolean | — | — | debug: event-logging and event-breakpoints: whether to turn it on. |
| `ids` | string | — | — | debug: event-breakpoints: comma separated event names to turn on. |
| `when` | string | — | `next` `step` `finish` `pause` | debug: interrupt: where to stop (default next). |
| `scopeActor` | string | — | — | debug: bindings/variable: the scope actor from "frame". |
| `sysAction` | string | — | `memory` `memory-measure` `memory-resident` `memory-census` `memory-gc` `memory-cycle` …(46) | sys: what the browser is doing around the page. "memory" reports the breakdown and its shares; "processes"/"workers"/"addons" list what it runs; "prepare-capture" is the geometry of an element capture; "autocomplete" discovers a page API by prefix; "image" reads a URL back as a data URL; "css-properties" is the whole CSS database; "trace-start"/"trace-stop" write a performance profile. |
| `property` | string | — | — | sys css-properties: one property instead of the whole database, e.g. "color". |
| `node` | string | — | — | sys prepare-capture: the node actor to measure (this backend answers no rect for one). |
| `cursor` | integer | — | — | sys autocomplete: the position in the text (default: its length). |
| `completeText` | string | — | — | sys autocomplete: the text to complete, e.g. "document." or "window.nav". |
| `storageAction` | string | — | `read` `get` `write` `remove` `clear` `databases` …(10) | storage: what the page keeps. "read" lists one store (local or session); "get"/"write"/"remove"/"clear" take one key; "databases"/"indexeddb" read IndexedDB (a token a single-page app holds); "caches"/"cache" read a Service Worker cache; "snapshot" answers every store in one call. This build has NO storageActor, so the read goes through the page evaluator. |
| `store` | string | — | `local` `session` | storage: which store (default local). |
| `key` | string | — | — | storage get/write/remove: the key. |
| `value` | string | — | — | storage write: the value, as text. |
| `database` | string | — | — | storage indexeddb: the database name from "databases". |
| `objectStore` | string | — | — | storage indexeddb: one object store instead of the store list. |
| `cacheName` | string | — | — | storage cache: the cache name from "caches". |
| `maxDim` | integer | — | — | sys image: the longest edge of the result (default 512). |
| `maxNodes` | integer | — | — | sys a11y-tree/a11y-controls: how many nodes to walk (default 2000). |
| `depth` | integer | — | — | sys a11y-tree/a11y-controls: how deep to walk (default 32). |
| `manifestUrl` | string | — | — | sys manifest: the manifest URL to fetch. |
| `base` | string | — | — | sys resolve-url: the base URL to resolve against. |
| `relative` | string | — | — | sys resolve-url: the relative URL to resolve. |
| `cssProperty` | string | — | — | sys compatibility: the CSS property name to check. |
| `cssValue` | string | — | — | sys compatibility: the CSS value to check (grid, flex, backdrop-filter). |
| `checks` | string | — | — | sys simulate: comma separated checks (CONTRAST, TEXT_LABEL, KEYBOARD); omitted means all three. |
| `selector` | string | — | — | sys query-selector: the CSS selector to match through the walker. |
| `listeners` | string | — | — | sys console-listen/console-unlisten: comma separated types (ConsoleAPI, PageError); omitted means both. NetworkActivity is refused on this build. |
| `traces` | object | — | — | sys trace-start: the traces to record (default one DOMEvent trace). |
| `body` | string | — | — | replay: replace the recorded request body. |

## `hypr_dom`

- **用途**：Read the complete DOM of the page in the browser, and its complete styles, from the Firefox Inspector backend: "tree" walks every node (shadow roots included) and reports the exact count, the attributes, the geometry and whether the walk was truncated; "node" is one node with its computed style and every applied rule; "computed" is the WHOLE computed style (every CSSOM property, not a chosen list); "styles" is every matching rule with its selector, specificity, source file and line and which declaration was overridden by which; "sheets" is every loaded style sheet; "query" is a CSS selector, as querySelectorAll would match it.
- **action**：`tree` `node` `computed` `styles` `matched` `sheets` `query`

| 参数 | 类型 | 必填 | 取值 | 说明 |
| --- | --- | --- | --- | --- |
| `action` | string | 是 | `tree` `node` `computed` `styles` `matched` `sheets` …(7) | The read to perform. |
| `tab` | string | — | — | The tab to read: an index, or a title or URL substring (default: the first). |
| `selector` | string | — | — | query: the CSS selector. node: an element selector instead of an actor. |
| `actor` | string | — | — | node/computed/styles: the node actor to read (from "tree"). |
| `pseudo` | string | — | — | computed: the pseudo element to explain, e.g. "::before" (this backend reads it as its own node). |
| `property` | string | — | — | matched: read one CSS property instead of every one. |
| `maxNodes` | integer | — | — | tree: how many nodes to visit at most (1-200000, default 5000). |
| `depth` | integer | — | — | tree: how deep to walk (1-128, default 64). |
| `shadow` | boolean | — | — | tree: include shadow roots (default true). |
| `withStyles` | boolean | — | — | tree: also read the computed style of every node (default false, it costs one request per node). |

## `hypr_http`

- **用途**：Send HTTP to a target that is not a browser page, and run a credential list against it.
- **action**：`request` `brute` `login`

| 参数 | 类型 | 必填 | 取值 | 说明 |
| --- | --- | --- | --- | --- |
| `action` | string | 是 | `request` `brute` `login` | The operation: request, brute or login. |
| `url` | string | — | — | The target URL, e.g. http://192.168.1.1/cgi-bin/luci. brute: a template with ${username} and ${password}. |
| `method` | string | — | — | The HTTP method (default: POST for brute and login, GET for request). |
| `headers` | string | — | — | Headers, one "Name: value" per line. brute: placeholders are expanded here too. |
| `body` | string | — | — | The request body. brute: a template with ${username} and ${password}; omitted for login builds the form. |
| `contentType` | string | — | — | A Content-Type to send (e.g. application/x-www-form-urlencoded). |
| `redirect` | string | — | `manual` `follow` `error` | Redirect policy (default manual: a 302 is reported, not followed). |
| `maxRedirects` | integer | — | — | redirect:follow: how many hops to follow (0-20, default 5). |
| `insecure` | boolean | — | — | Accept a self-signed TLS certificate (default false). |
| `timeoutMs` | integer | — | — | Per-request timeout (100-300000, default 10000). |
| `maxBodyBytes` | integer | — | — | How much of a response body is read before it is cut (default 2 MiB). |
| `decompress` | boolean | — | — | Undo gzip/deflate/br response encoding (default true). |
| `cookie` | boolean | — | — | Use the plugin session jar, so a login here is sent by the next request (default false). |
| `cookieFile` | string | — | — | Read the cookie jar from this JSON file and write it back after the call. |
| `saveCookies` | boolean | — | — | Store the Set-Cookie of the response in the jar (default true). |
| `includeBody` | boolean | — | — | Return the response text (default true). |
| `bodyChars` | integer | — | — | request: how many response characters to return (default 4000). |
| `users` | string | — | — | brute: username list — inline (commas or newlines), a file with @path, or braces like {a,b}. |
| `passwords` | string | — | — | brute: password list in the same forms as users. |
| `combine` | string | — | `cartesian` `zip` `spray` | brute: cartesian (every pair), zip (by position) or spray (one password for every user). |
| `encoding` | string | — | `none` `url` `form` `json` | brute/login: how a credential is encoded where it is substituted (default none). |
| `concurrency` | integer | — | — | brute: parallel attempts (1-64, default 1; capped by the rate). |
| `delayMs` | integer | — | — | brute: wait before every attempt (default 0). |
| `jitterMs` | integer | — | — | brute: add up to this much random delay per attempt (default 0). |
| `rate` | integer | — | — | brute: attempts per second ceiling (default 0: none). |
| `retries` | integer | — | — | brute: how many times a failed connection is retried (0-5, default 0). |
| `maxAttempts` | integer | — | — | brute: refuse a product larger than this (default 100000). |
| `stopOnHit` | boolean | — | — | brute: stop after the first hit (default false). |
| `maxMisses` | integer | — | — | brute: stop after this many misses in a row, for a lockout policy (default 0: never). |
| `successStatus` | string | — | — | brute/login: status or class that means accepted, e.g. "302", "2xx" or "200,302". |
| `successRegex` | string | — | — | brute/login: a regular expression the accepted body matches. |
| `successCookie` | string | — | — | brute/login: a cookie name that only an accepted response sets, e.g. sysauth. |
| `successLocation` | string | — | — | brute/login: text the Location header of an accepted response contains. |
| `successLengthDelta` | integer | — | — | brute: a body length difference from the baseline that means accepted. |
| `successHeader` | object | 是 | — | brute: a response header (and text) that means accepted. |
| `failureStatus` | string | — | — | brute/login: a status that means rejected, e.g. "200" for a login page that re-renders its form. A failure rule refutes a success rule. |
| `failureRegex` | string | — | — | brute/login: a regular expression a rejected body matches, e.g. "login_password". The reliable verdict when both answers are 200. |
| `lockoutStatus` | string | — | — | brute: a status that means the target locked the account, e.g. "429" or "403". A lockout stops the run instead of grinding the rest of the list. |
| `lockoutRegex` | string | — | — | brute: a body expression that means the target locked the account, e.g. "超过.{0,8}次\|too many attempts\|try again later". A lockout is a stop, not a miss. |
| `baseline` | object | — | — | brute: the request a bad credential gets, measured before the run. Needed for successLengthDelta. |
| `userField` | string | — | — | login: the username form field (default "username"). |
| `passField` | string | — | — | login: the password form field (default "psd"). |
| `username` | string | — | — | login: the username to submit. |
| `password` | string | — | — | login: the password to submit. |
| `fields` | object | — | — | login: extra form fields, e.g. {csrf: "..."}. |
| `reveal` | boolean | — | — | brute: show every attempted password instead of masking the misses (default false). |
| `limit` | integer | — | — | brute: how many per-attempt rows to return (default 50, 0 for none). |
| `out` | string | — | — | Write the full result as JSON to this path. |

## `hypr_audio`

- **用途**：Record from the microphone.
- **action**：`sources` `record`

| 参数 | 类型 | 必填 | 取值 | 说明 |
| --- | --- | --- | --- | --- |
| `action` | string | 是 | `sources` `record` | The audio operation. |
| `device` | string | — | — | record: the source name or id; omitted records the default source. |
| `duration_ms` | integer | — | — | record: how long to record,  |
| `format` | string | — | `wav` `mp3` `opus` `flac` `m4a` | record: container (default wav). |
| `sample_rate` | integer | — | — | record: sample rate  |
| `channels` | integer | — | — | record: 1 for mono or 2 for stereo (default 2). |
| `path` | string | — | — | record: also write to this absolute path. |
| `save` | boolean | — | — | Keep a copy in the plugin cache (default true); false writes to the temporary directory. |

## `hypr_camera`

- **用途**：Drive the camera: "list" shows every video device, "info" shows the formats and sizes one device answers, "controls" shows the writable settings (brightness, contrast, white balance), "photo" takes one image, "record" records a bounded video, and "burst" takes several images at an interval.
- **action**：`list` `info` `controls` `photo` `record` `burst`

| 参数 | 类型 | 必填 | 取值 | 说明 |
| --- | --- | --- | --- | --- |
| `action` | string | 是 | `list` `info` `controls` `photo` `record` `burst` | The camera operation. |
| `device` | string | — | — | Device node or index ("/dev/video0" or "0"); omitted takes the first camera. |
| `width` | integer | — | — | Requested width (default 640); a size the device lacks is aligned to the nearest one. |
| `height` | integer | — | — | Requested height (default 480). |
| `fps` | integer | — | — | record: capture rate (default the device default). |
| `format` | string | — | `jpeg` `png` | photo: image format (default jpeg). |
| `quality` | integer | — | — | photo: jpeg quality 1-100 (default 85). |
| `duration_ms` | integer | — | — | record: how long to record, 100- |
| `frames` | integer | — | — | burst: how many images, 1- |
| `interval_ms` | integer | — | — | burst: gap between images, at least  |
| `mirror` | boolean | — | — | Mirror the image left to right (a selfie view). |
| `flip` | string | — | `none` `horizontal` `vertical` `both` | Flip the image (default none). |
| `controls` | object | — | — | Settings to apply first, e.g. {"brightness":60}. A name the device lacks is refused with the names it has. |
| `path` | string | — | — | Also write to this absolute path (photo and record). |
| `save` | boolean | — | — | Keep a copy in the plugin cache (default true). |
| `to_clipboard` | boolean | — | — | photo: put the image on the clipboard as PNG after taking it. |

## `hypr_send`

- **用途**：Send files to a chat client the way a person does it by hand:put the file list on the clipboard through a GTK4 `Gdk.FileList` provider (what afile manager copy leaves; `wl-copy` is the fallback, and a client pastes that as words),focus the chat window, and press Ctrl+V into it.`action:"files"` does the whole path and reports which steps ran.`action:"windows"` lists the chat windows that are open, by class or title.`action:"dry-run"` names the steps and the window without touching anything.A file whose path is not here is refused BEFORE the clipboard changes.`paste_once:true` serves one paste and exits, so an empty clipboard after thepaste is the confirmation; the default keeps the selection, as a file manager does.Nothing here is typed into the field: a path typed as text is sent as a message.The RECIPIENT cannot be chosen: the window title is always the application, never thechat name, so the file goes to whatever conversation is on screen (measured: a filewent into a group chat that happened to be open).
- **action**：`files` `windows` `dry-run`

| 参数 | 类型 | 必填 | 取值 | 说明 |
| --- | --- | --- | --- | --- |
| `action` | string | 是 | `files` `windows` `dry-run` |  |
| `paths` | array | — | — | files/dry-run: the files to send, absolute or relative to the plugin working directory. |
| `window` | string | — | — | Window selector to narrow the chat window by class or title (default the WeChat window). |
| `paste_once` | boolean | — | — | files: serve one paste and exit (default false, as a file manager copy keeps the selection). |
| `settle_ms` | integer | — | — | files: how long to wait after the paste before reading the clipboard (default 600, 200-10000). |
