# dsh-hyprland 开发者指南

> 本文件由源码核对后生成，每个工具名、参数、配置键都能在 `lib/` 里找到实现。
> 模块索引见 [modules.md](./modules.md)，工具索引见 [tools.md](./tools.md)。

## 分层

```
lib/core/     基础：错误码、配置、缓存、变更流、元素注册表、动作日志、剪贴板、设备状态
lib/hypr/     Hyprland 传输：S1 请求、S2 事件、实例发现、Lua 执行、状态读取、按键文本注入、崩溃恢复
lib/wayland/  Wayland 协议：virtual pointer
lib/a11y/     AT-SPI：常驻 python 桥、会话、动作
lib/browser/  Firefox Remote Agent：BiDi 传输、页面会话、DOM 助手、sessionstore、启用
lib/safety/   危险动作分类与拦截
lib/desktop/  领域能力：act / keys / shell / capture / look / overview / pixel
lib/tools/    工具注册与参数（26 个）
lib/read.js   跨域读模型（DOM 优先、AT-SPI 兜底）
lib/service.js 组合根：连接、缓存、浏览器会话、元素注册表
lib/index.js  插件入口：注册工具、技能、实时查看器
```

依赖方向单向：`core → hypr/wayland/a11y/browser/safety → desktop → tools`。
`lib/core/` 不导入任何上层模块；`lib/tools/` 只被 `lib/index.js` 使用。

## 配置默认值（`lib/core/config.js`）

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `instance` / `runtimeDir` / `waylandDisplay` | 空 | 留空自动发现 |
| `timeouts.socket` / `lua` / `capture` / `spawn` | 2000 / 3000 / 6000 / 10000 | 毫秒 |
| `events.buffer` / `reconnectMinMs` / `reconnectMaxMs` | 500 / 250 / 5000 | 事件历史与重连退避 |
| `input.enabled` | **true** | 关闭后不注入指针与键盘 |
| `capture.format` / `quality` / `scale` / `maxBytes` / `keepFiles` | jpeg / 80 / 1 / 8388608 / 50 | 采集 |
| `capture.attach` | auto | 模型支持图片时才附图 |
| `viewer.enabled` / `fps` / `scale` / `quality` | true / 5 / 0.5 / 60 | 实时查看器 |
| `a11y.enabled` / `allowWrite` / `allowRelaunch` / `autoEnable` | true | 无障碍桥 |
| `a11y.python` / `timeoutMs` | python3 / 8000 | 桥进程 |
| `browser.enabled` / `port` / `allowRestart` | true / 9222 / true | Firefox Remote Agent |
| `browser.allowEval` | **true** | `evaluate` 默认可用；设 false 才禁 |
| `browser.timeoutMs` / `settleMs` / `profile` | 15000 / 500 / 空 | 会话与点击后的等待 |
| `safety.allowExit` / `allowKill` / `allowUnlock` / `allowPower` | **false** | 四个危险动作默认拒绝 |
| `safety.allowBulkSelect` | **false** | 表头「全选」在 >1 行时默认拦截 |
| `safety.restoreOnStart` | true | 启动时恢复上次被杀的运行时改动 |
| `perf.stateCacheMs` / `captureCacheMs` / `rssWarnMb` | 150 / 200 / 120 | 缓存与内存预警 |
| `dryRun` | false | 只报告不执行 |

**默认关闭的只有五项**（都是危险动作的授权）：`safety.allowExit`、`safety.allowKill`、`safety.allowUnlock`、`safety.allowPower`、`safety.allowBulkSelect`。
`safety.confirmDestructive` 与 `safety.requireVerified` **只是计划、未实现**：破坏性控件永远要求 `confirm:true`，`hypr_browser` 的点击与写入永远做校验，没有开关能放松。

## 工具（26 个）

| 工具 | action 取值 | 关键参数 | 源码 |
| --- | --- | --- | --- |
| `hypr_a11y` | apps, tree, find, text, tables, ensure, inspect, activate, set-text, type, value, select, focus, scroll-to, links, link-targets, table, document, attributes, hover, wait | app, role, query, state, interface, depth, maxNodes, index | `lib/tools/a11y.js` |
| `act.js` | — | step, percent, text, title, icon, timeout, path, mode | `lib/tools/act.js` |
| `hypr_app` | status, enable, disable, env-for, relaunch, probe-webview | name, toolkit, args, host, port | `lib/tools/app.js` |
| `hypr_bar` | status, toggle, reload |  | `lib/tools/bar.js` |
| `hypr_browser` | status, enable, attach, detach, tabs, select, tree, text, find, tables, click, fill, type, key, select-option, check, scroll, hover, wait, evaluate, open, reload, back, forward, prompt | port, profile, confirm, force, url, tab, query, role | `lib/tools/browser.js` |
| `hypr_capture` | — | target, monitor, window, region, scale, native_scale, format, quality | `lib/tools/capture.js` |
| `hypr_clipboard` | get, set, paste, history, decode, types | text, window, limit, method, id, primary | `lib/tools/clipboard.js` |
| `hypr_config` | get, set, describe, rules, bind, unbind, binds, reload, errors | path, value, values, query, limit, kind, rule, keys | `lib/tools/config.js` |
| `hypr_events` | recent, wait | name, match, limit, timeoutMs, snapshot | `lib/tools/events.js` |
| `hypr_exec` | run, notify | command, argv, env, rules, wait, text, durationMs, icon | `lib/tools/exec.js` |
| `hypr_help` | — | topic | `lib/tools/help.js` |
| `hypr_input` | pointer, key, text, scroll | kind, at, clearDrag, button, axis, source, steps, intervalMs | `lib/tools/input.js` |
| `hypr_keys` | configs, list, press, scripts, script | config, combo, query, script, args, limit, confirm | `lib/tools/keys.js` |
| `hypr_layout` | state, set, message, scroll, help | layout, workspace, message, direction, columns, layout_opts_direction | `lib/tools/layout.js` |
| `hypr_lock` | status, lock, clear | grace, command | `lib/tools/lock.js` |
| `hypr_look` | — | target, monitor, window, region, zoom, grid, gridStyle, gridStep | `lib/tools/look.js` |
| `hypr_lua` | — | code | `lib/tools/lua.js` |
| `hypr_monitor` | state, focus, dpms, configure, fake_output | monitor, dpms, mode, position, scale, transform, mirror, disabled | `lib/tools/monitor.js` |
| `hypr_overview` | — | maxWindows, columns, quality, attach, save | `lib/tools/overview.js` |
| `hypr_pixel` | — | x, y, w, h, points | `lib/tools/pixel.js` |
| `hypr_read` | — | target, window, app, sources, query, roles, tables, maxLines | `lib/tools/read.js` |
| `hypr_state` | — | what, window, limit, raw | `lib/tools/state.js` |
| `hypr_wait` | settle, window, gone, layer, layer-gone, a11y, text, modal, value | monitor, region, window, namespace, app, role, query, text | `lib/tools/wait.js` |
| `hypr_window` | focus, close, kill, float, fullscreen, pin, pseudo, center, move, resize, swap, cycle_next, tag, clear_tags, group_toggle, group_next, group_prev, group_active, group_lock, group_move, zorder, set_prop, signal, deny_from_group | window, x, y, relative, workspace, monitor, direction, follow | `lib/tools/window.js` |
| `hypr_workspace` | focus, create, rename, move, move_window, swap_monitors, toggle_special, change_id | workspace, name, monitor, window, follow, id, screenshot | `lib/tools/workspace.js` |

## 行为约定

- `hypr_read` 先走 Firefox DOM（`lib/browser/`），拿不到才退回 AT-SPI（`lib/a11y/`），两者都没有时只返回像素。
- `hypr_browser` 的 `click` 用 BiDi `input.performActions` 发真指针，并用页面内 MutationObserver 或状态变化校验；`fill` 用原生 setter + `input`/`change`，读回相等才报 `verified: true`。
- 元素 id（`el:<n>:<m>`）由 `lib/core/registry.js` 发放，点击前复验；失效返回 `STALE_ELEMENT` 而不是按旧坐标点。
- `hypr_act` 的 `history` 是内存里的语义日志（窗口、控件文字、角色、结果、URL/行数/勾选数），破坏性点击前带文字快照；`undo` 只回退本插件写进页面的值（文本、勾选、下拉），服务端已生效的操作明确报不可撤销。
- 默认值以 `lib/core/config.js` 的 `normalizeConfig` 为准；本文件与代码不一致时以代码为准。
