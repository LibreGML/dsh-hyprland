# 模块索引

> 每个模块一行：路径 ↔ 职责 ↔ 对外导出 ↔ 相关测试。
> 想找某个功能时，先在这里定位到文件，再去该文件的 `@module` 注释看导出细节。

## 分层

| 层 | 职责 | 允许依赖 |
| --- | --- | --- |
| `lib/core/` | 错误码、配置与默认值、状态缓存、变更流、元素注册表、动作日志、剪贴板、设备状态 | 无（最底层） |
| `lib/hypr/` | S1 请求、S2 事件、实例发现、Lua 执行、状态读取、按键与文本注入、崩溃恢复 | core |
| `lib/wayland/` | virtual pointer 协议（鼠标注入） | core |
| `lib/a11y/` | AT-SPI 常驻 python 桥、应用会话、动作调用 | core, hypr |
| `lib/browser/` | Firefox Remote Agent 的 BiDi 传输、页面会话、DOM 助手、sessionstore、启用与重启 | core |
| `lib/safety/` | 危险动作与批量选择分类 | core |
| `lib/desktop/` | 领域能力：act / keys / shell / capture / look / overview / pixel | core, hypr, a11y, browser, safety |
| `lib/tools/` | 26 个工具的注册、参数与渲染 | core, desktop, browser, safety |
| `lib/read.js` | 跨域读模型：DOM 优先、AT-SPI 兜底 | a11y, browser, safety |
| `lib/service.js` | 组合根：连接、缓存、浏览器会话、元素注册表、动作日志 | 全部下层 |
| `lib/index.js` | 插件入口：注册工具、技能、实时查看器 | tools, skill, viewer |

依赖方向是单向的：上层可以导入下层，下层永不导入上层。`lib/tools/` 只被 `lib/index.js` 引用。

## 工具 → 实现

| 工具 | 实现 | 主要依赖 |
| --- | --- | --- |
| `hypr_a11y` | `lib/a11y.js` | `lib/tools/a11y.js` |
| `act.js` | `—` | `lib/tools/act.js` |
| `hypr_app` | `lib/a11y/session.js` | `lib/tools/app.js` |
| `hypr_bar` | `lib/desktop/shell.js` | `lib/tools/bar.js` |
| `hypr_browser` | `lib/browser/session.js` | `lib/tools/browser.js` |
| `hypr_capture` | `lib/desktop/capture.js` | `lib/tools/capture.js` |
| `hypr_clipboard` | `lib/core/clipboard.js + lib/hypr/text.js` | `lib/tools/clipboard.js` |
| `hypr_config` | `lib/hypr/state.js + lib/hypr/lua.js` | `lib/tools/config.js` |
| `hypr_events` | `lib/hypr/events.js` | `lib/tools/events.js` |
| `hypr_exec` | `lib/desktop/act.js + lib/hypr/lua.js` | `lib/tools/exec.js` |
| `hypr_help` | `lib/help.js` | `lib/tools/help.js` |
| `hypr_input` | `lib/hypr/text.js + lib/wayland/virtual-pointer.js` | `lib/tools/input.js` |
| `hypr_keys` | `lib/desktop/keys.js` | `lib/tools/keys.js` |
| `hypr_layout` | `lib/hypr/lua.js + lib/hypr/state.js` | `lib/tools/layout.js` |
| `hypr_lock` | `lib/desktop/shell.js` | `lib/tools/lock.js` |
| `hypr_look` | `lib/desktop/look.js` | `lib/tools/look.js` |
| `hypr_lua` | `lib/hypr/lua.js` | `lib/tools/lua.js` |
| `hypr_monitor` | `lib/hypr/lua.js + lib/hypr/state.js` | `lib/tools/monitor.js` |
| `hypr_overview` | `lib/desktop/overview.js` | `lib/tools/overview.js` |
| `hypr_pixel` | `lib/desktop/pixel.js` | `lib/tools/pixel.js` |
| `hypr_read` | `lib/read.js` | `lib/tools/read.js` |
| `hypr_state` | `lib/hypr/state.js` | `lib/tools/state.js` |
| `hypr_wait` | `lib/core/change-feed.js + lib/read.js` | `lib/tools/wait.js` |
| `hypr_window` | `lib/hypr/lua.js + lib/hypr/state.js` | `lib/tools/window.js` |
| `hypr_workspace` | `lib/hypr/lua.js` | `lib/tools/workspace.js` |

## 常见问题 → 文件

| 我想找… | 看这里 |
| --- | --- |
| 某个配置项的默认值 | `lib/core/config.js` 的 `normalizeConfig` |
| 为什么某个动作被拒绝 | `lib/safety/risk.js` 的 `classify` / `guard` |
| 元素 id 从哪来、失效怎么判 | `lib/core/registry.js` |
| 点击后怎么校验 | `lib/browser/session.js` 的 `click` / `#awaitChange` |
| 中文怎么输入 | `lib/browser/dom.js` 的 `FILL_SOURCE`；AT-SPI 侧 `lib/a11y/actions.js` |
| 屏幕文字从哪读 | `lib/read.js`（DOM 优先）→ `lib/browser/session.js` → `lib/a11y.js` |
| 表格怎么读 | `lib/browser/dom.js` 的 `DESCRIBE_SOURCE`；AT-SPI `lib/a11y/bridge.py` 的 `op_tables` |
| 拉起带调试端口的 Firefox | `lib/browser/activate.js` |
| 重启后标签怎么恢复 | `lib/browser/sessionstore.js`（mozLz4 解压） |
| 动作日志与撤销 | `lib/core/action-log.js` |
| 状态读取为什么不再调 hyprctl | `lib/core/state-cache.js` + `lib/hypr/events.js` |
| 运行时改动怎么恢复 | `lib/hypr/ledger.js` + `lib/hypr/recover.js` |
| 截图怎么映射到逻辑坐标 | `lib/desktop/look.js`、`lib/desktop/capture.js` |

## 测试与脚本

| 入口 | 覆盖 |
| --- | --- |
| `node --test test/` | 155 个单元测试（配置、缓存、变更流、注册表、动作日志、BiDi 传输、mozLz4、DOM 选择器、按键字符表、Wayland 编码） |
| `scripts/smoke.mjs` | 只读连通性：版本、监视器、窗口、Lua、截图、配置项 |
| `scripts/acceptance.mjs` | 49 个真实会话场景（临时 GTK/Qt 窗口、Lua 状态、安全拦截） |
| `scripts/live-verify.mjs` | 41 个严格场景，直接跑生产会话并回到合成器核对 |
| `scripts/full-verify.mjs` | 42 项逐工具双向核对 |
| `scripts/browser-verify.mjs` | 22 个 Firefox 页面桥场景（自带 `test/fixtures/page.html`） |
| `scripts/bench.mjs [n] [--enforce]` | 21 项延迟与预算检查 |
