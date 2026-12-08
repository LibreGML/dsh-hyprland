# 错误码

> 所有失败都抛 `HyprlandError`，`error.code` 是下表的取值。共 **38** 个码。
> 机器可读：[index.json](./index.json)；工具与参数：[tools.md](./tools.md)。

## 一览

| code | 含义 | 谁抛 | 怎么办 |
| --- | --- | --- | --- |
| `A11Y_UNAVAILABLE` | 无障碍不可用 | `lib/a11y.js` `lib/a11y/client.js` `lib/a11y/session.js` …(4) | `a11y.enabled` 为 false，或桥进程无法启动（缺 `python3` 或 `gi.repository.Atspi`） |
| `BLOCKED` | 被安全策略拦截 | `lib/a11y/session.js` `lib/browser/activate.js` `lib/browser/rdp-writer.js` …(15) | 破坏性控件缺 `confirm: true`，或触发了 `safety.*` 开关 |
| `BROWSER_BUSY` | 另一个 BiDi 会话占着 agent | `lib/browser/transport.js` | Firefox 同时只允许一个会话；关掉旧会话或用 `enable` 重启 |
| `DEVTOOLS_UNAVAILABLE` | 该端口没有 DevTools 后端 | `lib/browser/rdp.js` `lib/devtools/launch.js` | 用 `hypr_devtools { action:"start" }`，或自己加 `--start-debugger-server 6000` 启动 |
| `DEVTOOLS_DISCONNECTED` | DevTools 连接已断 | `lib/browser/rdp.js` | 已录到的请求仍可 `har` 导出；重连后继续 |
| `DEVTOOLS_TIMEOUT` | 请求在超时内没答复 | `lib/browser/rdp.js` | 后端可能卡住；`devtools.requestTimeoutMs` 可调大 |
| `DEVTOOLS_PROTOCOL` | 后端拒绝了请求类型 | `lib/browser/rdp-a11y.js` `lib/browser/rdp-debugger.js` `lib/browser/rdp-dom.js` …(9) | 该 Firefox 版本没有这个接口（如 `getStyleSheets`）；升级或换读取方式 |
| `DEVTOOLS_NOT_ATTACHED` | 当前 target 没有该 actor | `lib/browser/rdp-debugger.js` `lib/browser/rdp-target.js` `lib/tools/devtools.js` | 先 `hypr_devtools { action:"target" }` 选一个 tab |
| `DEVTOOLS_TOO_LARGE` | body 超过上限被截断 | `lib/browser/rdp-network.js` | 提高 `devtools.bodyLimitBytes`，或读 `contentSize` 拿真实大小 |
| `BROWSER_FAILED` | 页内操作失败 | `lib/browser/http.js` `lib/browser/rdp-storage.js` `lib/browser/session.js` …(5) | BiDi 返回 error；消息带原文，常见于页面已跳转 |
| `BROWSER_NOT_ATTACHED` | 尚未连接到 Firefox 页面 | `lib/browser/transport.js` | 先 `hypr_browser { action: "attach" }` 或 `"enable"` |
| `BROWSER_TIMEOUT` | 页面无应答或等待超时 | `lib/browser/http.js` `lib/browser/rdp-storage.js` `lib/browser/transport.js` | 调大 `browser.timeoutMs`，或等页面稳定 |
| `BROWSER_UNAVAILABLE` | 调试端口没有应答 | `lib/browser/http.js` `lib/browser/transport.js` | Firefox 没带 `--remote-debugging-port`；用 `enable` 重启 |
| `CAPTURE_FAILED` | 截图失败 | `lib/browser/bookmarks.js` `lib/browser/firefox.js` `lib/core/clipboard.js` …(11) | grim 不存在、区域无效或合成器拒绝 |
| `CAPTURE_TOO_LARGE` | 截图超过 `capture.maxBytes` | `lib/core/clipboard.js` `lib/desktop/capture.js` | 调大 `capture.maxBytes`、调小 `capture.scale`，或只截一个区域 |
| `DRY_RUN` | `dryRun` 下拒绝执行写操作 | `lib/service.js` `lib/tools/lua.js` | 关掉 `dryRun` 再执行 |
| `EVENTS_DISCONNECTED` | 事件流断开且未重连 | `lib/hypr/events.js` | S2 socket 关闭；正在重连，或实例已退出 |
| `HYPRLAND_ACTION_FAILED` | 动作执行失败 | `lib/desktop/act.js` `lib/desktop/audio.js` `lib/desktop/keys.js` …(12) | 合成器接受了请求但返回失败；消息带原因 |
| `HYPRLAND_ERROR` | hyprctl 命令失败 | `lib/hypr/client.js` | 退出码非 0；消息带 stderr |
| `HYPRLAND_LUA_ERROR` | Lua 执行失败 | `lib/hypr/client.js` | `hypr_lua` 的代码抛错或语法错；消息带 Lua 原文 |
| `HYPRLAND_NOT_FOUND` | 没有可用的 Hyprland 实例 | `lib/hypr/instance.js` | 找不到实例签名或 socket；检查 Hyprland 是否在跑、`$XDG_RUNTIME_DIR` 是否正确 |
| `HYPRLAND_REFUSED` | 合成器拒绝请求 | `lib/hypr/client.js` `lib/service.js` | Hyprland 返回 error；消息里带合成器原文 |
| `HYPRLAND_TIMEOUT` | 请求超时 | `lib/hypr/client.js` | 合成器没在 `timeouts.socket` 内应答；调大超时或检查是否卡住 |
| `HYPRLAND_UNKNOWN_COMMAND` | 合成器不认识该命令 | `lib/hypr/client.js` `lib/hypr/errors.js` | 版本不支持这个 dispatcher 或读命令 |
| `INPUT_FAILED` | 输入注入失败 | `lib/tools/clipboard.js` `lib/tools/input.js` `lib/wayland/wire.js` | Wayland 协议层返回失败；消息带原因 |
| `INPUT_UNAVAILABLE` | 没有可用的输入通道 | `lib/desktop/act.js` `lib/desktop/audio.js` `lib/desktop/tray.js` …(6) | `input.enabled` 为 false，或 virtual pointer / AT-SPI 不可用 |
| `INTERNAL` | 插件内部错误 | `lib/core/open.js` `lib/desktop/act.js` `lib/desktop/shell.js` …(8) | 上述都不匹配；带消息与堆栈报 issue |
| `INVALID_ARGUMENT` | 参数不合法或缺失 | `lib/a11y/session.js` `lib/browser/bookmarks.js` `lib/browser/brute.js` …(74) | 按 [tools.md](./tools.md) 的参数表修正；这是最常见的错误 |
| `NOT_SUPPORTED` | 缺少必需的外部程序（`grim` / `wf-recorder` / `wl-copy` / `ffprobe` / `slurp` / `playerctl` / `brightnessctl` / `rfkill` / `awww` / `wofi` / `fuzzel` …） | `lib/browser/bookmarks.js` `lib/browser/firefox.js` `lib/browser/rdp-a11y.js` …(22) | 例如 Qt 应用没有导出无障碍、某个键位没有对应编码 |
| `STALE_ELEMENT` | 元素 id 已失效 | `lib/browser/session.js` | 控件已不在页面；重新 `hypr_browser { action: "find" }` 或 `hypr_read` 取新 id |
| `WINDOW_NOT_FOUND` | 按选择器找不到窗口 | `lib/desktop/act.js` `lib/desktop/look.js` `lib/desktop/tray.js` …(8) | 选择器不匹配任何窗口；先用 `hypr_state` 或 `hypr_window` 列出 |

## 按类别的排查顺序

1. **参数错**（`INVALID_ARGUMENT`）：先对照 [tools.md](./tools.md) 的参数表，90% 的报告是这一条。
2. **环境错**（`HYPRLAND_NOT_FOUND` / `A11Y_UNAVAILABLE` / `INPUT_UNAVAILABLE` / `BROWSER_UNAVAILABLE` / `NOT_SUPPORTED`）：先跑 `hypr_act` 的 `capabilities` action，它列出每个缺失的程序与安装命令；缺 `grim` / `wf-recorder` / `wl-copy` 时，错误消息本身就带 `sudo pacman -S …`。
3. **策略错**（`BLOCKED` / `DRY_RUN`）：看 `safety.*` 与 `dryRun`，**不要为了通过而加 `confirm: true`**。
4. **时序错**（`STALE_ELEMENT` / `BROWSER_BUSY` / `BROWSER_TIMEOUT`）：重新读一次页面或等状态，而不是重试同一个 id。
5. **未知**（`INTERNAL`）：带 `code` 与消息开 issue。

## 相关开关

| 开关 | 默认 | 关掉后的表现 |
| --- | --- | --- |
| `safety.allowExit` | false | 退出 Hyprland 报 `BLOCKED` |
| `safety.allowKill` | false | `hypr_window { action: "kill" }` 报 `BLOCKED` |
| `safety.allowUnlock` | false | 清除活锁屏报 `BLOCKED` |
| `safety.allowPower` | false | suspend / poweroff / reboot 报 `BLOCKED` |
| `safety.allowBulkSelect` | false | 表头全选在 >1 行时报 `BLOCKED` |
| `browser.allowEval` | **true** | 设 false 后 `evaluate` 报 `BLOCKED` |
| `a11y.enabled` | true | 设 false 后无障碍类调用报 `A11Y_UNAVAILABLE` |
| `input.enabled` | true | 设 false 后输入类调用报 `INPUT_UNAVAILABLE` |
| `dryRun` | false | 设 true 后写操作报 `DRY_RUN` |
