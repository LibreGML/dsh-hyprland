# dsh-hyprland

**面向 DeepSeek Harness 的 Hyprland 电脑操作插件。**

[![License: GPL-3.0](https://img.shields.io/badge/LICENSE-GPL--3.0-blue?style=flat-square)](LICENSE)
[![Tools](https://img.shields.io/badge/TOOLS-30-informational?style=flat-square)](#功能)
[![Tests](https://img.shields.io/badge/TESTS-311%20passing-success?style=flat-square)](#验证)
[![Hyprland](https://img.shields.io/badge/HYPRLAND-0.57%2B-7aa2f7?style=flat-square)](https://hyprland.org)
[![Node](https://img.shields.io/badge/NODE-%E2%89%A522-339933?style=flat-square)](https://nodejs.org)

把屏幕读成**文字与元素**而不是像素，按**元素身份**点击而不是坐标，通过 WebDriver BiDi 直接驱动
**Firefox 里的页面**，并在指针移动之前拒绝破坏性控件。30 个工具，不依赖任何快捷键，不改动你的桌面配置。

---

## 功能

核心是一个循环：**读屏幕、对读到的东西动手、校验它落地**。其余按这个循环需要它的先后排列。

### 1. 看懂屏幕

| 工具 | 动作 | 返回 |
| --- | --- | --- |
| `hypr_read` | — | **一次调用**读出屏幕文字（阅读顺序）、可操作元素（id / 角色 / 名称 / 状态 / 矩形）与表格（表头 + 数据行）；优先走 DOM，退回 AT-SPI |

### 2. 对读到的东西动手

| 工具 | 动作 | 保证 |
| --- | --- | --- |
| `hypr_input` | `pointer` `key` `text` `scroll` (4) | 真实虚拟指针与键盘组合；`target` 按元素 id 点击，`expect` 等结果出现并回报 `verified`；`modifiers:["SUPER"]` 配 `kind:"drag"` 可拖动浮动窗口（误差 1 px 内） |

### 3. 知道有什么存在

| 工具 | 动作 | 说明 |
| --- | --- | --- |
| `hypr_state` | `summary` `version` `monitors` `workspaces` `windows` `activewindow` `activeworkspace` `layers` `devices` `binds` `submap` `cursor` `configerrors` `plugins` `layouts` `input` `pointer` `raw` | 读取按事件代数缓存，不靠定时器 |
| `hypr_window` | `focus` `close` `kill` `float` `fullscreen` `pin` `pseudo` `center` `move` `resize` `swap` `cycle_next` `tag` `clear_tags` `group_toggle` `group_next` `group_prev` `group_active` `group_lock` `group_move` `zorder` `set_prop` `signal` `deny_from_group` `bring_to_top` `fullscreen_state` `toggle_swallow` `group_lock_active` `get_prop` (29) | 坐标移动带缓动，且只对浮动窗口生效 |
| `hypr_workspace` | `focus` `create` `rename` `move` `move_window` `swap_monitors` `toggle_special` `change_id` (8) | 特殊工作区使用 `special:名字` |

### 4. 没有树的时候：像素

| 工具 | 动作 | 返回 |
| --- | --- | --- |
| `hypr_look` | — | 带刻度网格、光标、标记、矩形与测距的放大视图，并给出「图像像素 → 逻辑坐标」的换算 |
| `hypr_capture` | — | 截图并返回精确的 `frame` 与 `scale`，可直接把图像像素换算成点击坐标 |
| `hypr_record` | `start` `stop` `status` (3) | 经 wf-recorder 录屏：`start` 开始并**指定输出**（否则 wf-recorder 会在 stdin 上问录哪个显示器），`stop` 发 SIGINT 并用 ffprobe 读回文件，`status` 查正在录的那个 |
| `hypr_bookmarks` | `list` `search` `open` `profiles` (4) | 从 places.sqlite 读 Firefox 书签：`list` 返回文件夹与书签、`search` 按标题或 URL 匹配、`open` 直接打开；只读，写入会和运行中的 Firefox 冲突 |
| `hypr_history` | `visits` `pages` `search` `open` `profiles` (5) | 从 places.sqlite 读 Firefox 历史：`visits` 按时间倒序返回访问记录、`pages` 按访问次数或 frecency 返回页面、`search` 按标题或站点匹配、`open` 直接打开；只读 |
| `hypr_firefox` | `profile` `session` `formhistory` `prefs` `permissions` `cookies` `extensions` `favicons` `zoom` `certificates` (10) | 读 Firefox profile 的其余部分：当前打开的标签页（mozLz4）、表单历史、偏好设置、站点权限、Cookies（只有 `includeValues` 才带值）、扩展、网站图标、每站点缩放、证书覆盖；只读 |
| `hypr_pixel` | — | 一点或一个区域的合成后颜色，一次最多 64 点，含模糊与透明度 |
| `hypr_overview` | — | 把每个可见窗口拼成一张总览图，每格烧上类名、标题与几何 |

### 5. Firefox 里的页面

| 工具 | 动作 | 保证 |
| --- | --- | --- |
| `hypr_browser` | `status` `enable` `attach` `detach` `tabs` `select` `tree` `text` `find` `tables` `click` `fill` `type` `key` `select-option` `check` `scroll` `hover` `wait` `evaluate` `open` `reload` `back` `forward` `prompt` (25) | Firefox 页面走 WebDriver BiDi：点击是真指针并用 DOM 变更校验，`fill` 用原生 setter 并读回 |

### 6. 其他 toolkit 的树

| 工具 | 动作 | 说明 |
| --- | --- | --- |
| `hypr_a11y` | `apps` `tree` `find` `text` `tables` `ensure` `inspect` `activate` `set-text` `type` `value` `select` `focus` `scroll-to` `links` `link-targets` `table` `document` `attributes` `hover` `wait` (21) | GTK / Qt / Firefox 无障碍树：角色、名称、文本、精确矩形，以及页面内容是否可读 |
| `hypr_tray` | `status` `menu` `click` (3) | 工具栏托管的托盘图标、它们的 dbusmenu 菜单项，以及按标签触发一项 |

### 7. 系统动作，不用快捷键

| 工具 | 动作 | 说明 |
| --- | --- | --- |
| `hypr_act` | `capabilities` `history` `undo` `volume-status` `volume-up` `volume-down` `volume-set` `volume-mute` `volume-unmute` `volume-toggle` `mic-status` `mic-mute` `mic-unmute` `media-status` `play-pause` `media-next` `media-previous` `media-stop` `brightness-status` `brightness-up` `brightness-down` `brightness-set` `kbd-brightness-status` `kbd-brightness-up` `kbd-brightness-down` `kbd-brightness-set` `airplane-status` `airplane-toggle` `touchpad-status` `touchpad-toggle` `touchpad-enable` `touchpad-disable` `keyboard-layout-status` `keyboard-layout` `dismiss-notification` `audio-sinks` `audio-sources` `audio-set-default` `notify` `notification-status` `notification-panel-toggle` `dnd-toggle` `wallpaper-status` `wallpaper-set` `wallpaper-random` `color-pick` `screenshot` `launcher` `launcher-close` `zoom-toggle` `screen-lock` `suspend` `poweroff` `reboot` (54) | 每个动作都针对本机真实存在的后端实现（wpctl、pamixer、playerctl、brightnessctl、rfkill、swaync、awww），从不读取你的快捷键 |
| `hypr_keys` | `configs` `list` `press` `scripts` `script` (5) | 读**你的** Hyprland 配置、绑定与脚本，并能执行某个绑定 |
| `hypr_exec` | `run` `notify` `force_renderer_reload` `force_idle` `release_input_capture` `no_op` (6) | 经合成器启动应用（窗口规则生效）或推送通知 |
| `hypr_bar` | `status` `toggle` `reload` (3) | 读状态栏层与模块文字；隐藏与重载通过信号完成 |
| `hypr_lock` | `status` `lock` `clear` (3) | `clear` 只清崩溃残留，绝不清活着的锁屏 |
| `hypr_clipboard` | `get` `set` `paste` `history` `decode` `types` (6) | Wayland 剪贴板与 cliphist 历史；`paste` 会等客户端读完再恢复剪贴板 |

### 8. 录屏与音频设备

| 工具 | 动作 | 返回 |
| --- | --- | --- |
| `hypr_record` | `start` `stop` `status` (3) | 经 **wf-recorder** 录屏：`start` 开始并**必须指定输出**；`stop` 发 SIGINT 并用 **ffprobe 读回**（编码 / 分辨率 / 帧率 / 时长 / 字节）；`status` 查正在录的那个 |
| `hypr_act` | `audio-sinks` `audio-sources` `audio-set-default` `volume-*` `mic-*` | **列出、切换、按设备调音量**：wpctl 优先、pactl 兜底；`mute` 是三态（`false` 明确取消静音） |

**真机验证过的录制能力**

- **三种容器**：`mp4` / `mkv` / `webm`，实测 webm + VP9、mkv + H.264、mp4 + H.264 全部产出**可播放**文件（`ffmpeg -f null -` 解码零错误）。
- **编码器与容器匹配校验**：`webm` + `libx264` 在启动前报 `INVALID_ARGUMENT` 并列出可用编码器。
- **自动停止**：`record.maxDurationMs` 到点停、`record.maxBytes` 超限停（实测 2.5 s → 2667 ms；400 KiB → 524336 bytes），`status` 报 `autoStopped` + `stopReason` + `stopLimit`。
- **区域录制**：`-g 'x,y WxH'` 按逻辑坐标（400×300 逻辑 → 500×374 物理）。
- **音频同录**：`audio:true` → h264 + aac 2ch；`audioDevice` 不配 `audio` 直接报错。
- **不覆盖**：毫秒级文件名，同一秒两次录制互不覆盖。

**音频设备**：`audio-sinks` / `audio-sources` 列出每个设备的 **id / name / 描述 / 音量 / 静音 / 是否默认**；选择器支持 id → name → 描述 → 子串，多命中**报错并列候选**，绝不猜第一个。
### 9. 观察与等待

| 工具 | 动作 | 说明 |
| --- | --- | --- |
| `hypr_wait` | `settle` `window` `gone` `layer` `layer-gone` `a11y` `text` `modal` `value` (9) | 等画面稳定、窗口、层、文本、对话框与字段值 |
| `hypr_events` | `recent` `wait` `send` (3) | 事件流与字段过滤；超时是正常答案，不是错误 |
| `hypr_app` | `status` `enable` `disable` `env-for` `relaunch` `probe-webview` (6) | 报告本机支持情况：无障碍内容、浏览器桥、OCR；`relaunch` 加 `a11y:true` 会补上 CEF/Gecko 栈需要的开关 |

### 10. 布局与显示器

| 工具 | 动作 | 说明 |
| --- | --- | --- |
| `hypr_layout` | `state` `set` `message` `scroll` `help` (5) | 按工作区或全局设置布局、发送布局消息、沿滚动布局移动 |
| `hypr_monitor` | `state` `focus` `dpms` `configure` `fake_output` (5) | 分辨率、位置、缩放、旋转、镜像、保留区、VRR、色彩管理 |

### 11. 逃生通道

| 工具 | 动作 | 说明 |
| --- | --- | --- |
| `hypr_config` | `get` `set` `describe` `rules` `rules-list` `animations` `bind` `unbind` `binds` `reload` `errors` `global` `submap` (13) | 400+ 选项、窗口 / 工作区 / 层 / 显示器规则、运行时绑定，全部可撤销 |
| `hypr_lua` | — | 在 Hyprland 自己的常驻 Lua 状态里执行函数体 |
| `hypr_help` | `all` `computer` `pointer` `coordinates` `dispatchers` `rules` `events` `selectors` `layouts` | 内置参考文档，不用猜 dispatcher |

---

## 安装

```bash
dsh plugin --profile web add dsh-hyprland
```

重启 `dsh web` 后，每个新会话都会出现这 30 个工具与 `hyprland-control` 技能。

**环境要求**

| 需要 | 用途 |
| --- | --- |
| Hyprland **0.57+**（Lua 配置提供者） | 所有改动走 `hl.dsp` / `hl.config` |
| Wayland 会话 | 自动发现实例签名与 `WAYLAND_DISPLAY` |
| `grim` | 截图 |
| `wl-copy` / `wl-paste` | 剪贴板与非 ASCII 输入 |
| `python3` + `gi.repository.Atspi` | 无障碍桥 |
| Firefox 140+ | 仅 `hypr_browser` 需要（Remote Agent） |

不需要 OCR、字体或截图存储；除 `~/.cache/dsh-hyprland` 外不写任何文件。

---

## 配置

全部选项都是可选的；默认值定义在 `lib/core/config.js`。**不在这里列出的键不会生效。**

```yaml
hyprland:
  # 去哪找
  instance: ""            # Hyprland 签名，留空自动发现
  runtimeDir: ""           # 留空用 XDG_RUNTIME_DIR
  waylandDisplay: ""       # 留空自动发现
  timeouts: { socket: 2000, lua: 3000, capture: 6000, spawn: 10000 }

  # 读屏幕
  capture:
    format: jpeg           # jpeg / png / webp
    quality: 80            # 1-100
    scale: 1               # 0.05-1
    dir: ""                # 留空用插件缓存
    maxBytes: 8388608      # 1024 - 64M，超过即失败
    attach: auto           # auto / always / never
    keepFiles: 50          # 0-1000
  viewer: { enabled: true, fps: 5, scale: 0.5, quality: 60 }

  # 动屏幕
  input: { enabled: true }
  keys: { config: "" }     # 你的 Hyprland 配置，留空自动发现
  browser:
    enabled: true
    port: 9222             # 1024-65535，Firefox Remote Agent
    profile: ""            # 留空自动发现
    allowRestart: true      # 允许 `enable` 重启 Firefox
    allowEval: true         # 开启：`evaluate` 无需任何配置即可用
    timeoutMs: 15000
    settleMs: 500

  # 无障碍
  a11y:
    enabled: true
    allowWrite: true
    allowRelaunch: true
    autoEnable: true
    python: python3
    timeoutMs: 8000

  # 事件与缓存
  events: { buffer: 500, reconnectMinMs: 250, reconnectMaxMs: 5000 }
  perf:   { stateCacheMs: 150, captureCacheMs: 200, rssWarnMb: 120 }

  dryRun: false

  # 默认关闭的五个闸门
  safety:
    allowExit: false
    allowKill: false
    allowUnlock: false
    allowPower: false
    allowBulkSelect: false
    restoreOnStart: true    # 崩溃后恢复运行时改动
```

默认关闭的**只有五个** `safety.*` 闸门。`browser.allowEval` 默认**开启**：
`hypr_browser { action: "evaluate" }` 无需任何配置即可用。`safety.confirmDestructive`
与 `safety.requireVerified` **不存在**：破坏性控件永远要求 `confirm: true`，浏览器写入永远校验。

---

## 安全

- 标签含「删除 / 移除 / 清空 / 重置 / 卸载 / 退出 / remove / delete / reset」的控件，未带
  `confirm: true` 一律**拒绝**——指针不动，历史里留下这次拒绝与点击前的文字快照。
- `hypr_browser` 的点击用 DOM 变更或状态变化校验，`fill` 读回值；元素 id 失效时返回
  `STALE_ELEMENT` 与候选，而不是按旧位置乱点。
- 表头「全选」在行数大于 1 时默认拒绝（`safety.allowBulkSelect`）。
- 退出 Hyprland、SIGKILL 窗口、清除活锁屏、关机重启各有独立开关。
- 运行时改动写入持久 ledger，崩溃或重启后自动恢复；**从不写入** `~/.config/hypr`。

---

## 性能

用 `scripts/bench.mjs` 在 Hyprland 0.57.2（eDP-1 1920×1080 @ scale 1.25）实测；区间反映页面大小与缓存冷热。

| 操作 | 中位数 |
| --- | --- |
| `hypr_state` summary | **4–5 ms** |
| `hypr_browser` text / find / tables（DOM） | **4–160 ms** |
| `hypr_a11y` tree，306 节点（实测；`withRect:false` 约快一半） | **400 ms / 218 ms** |
| `hypr_a11y` find（桥重写前为 588–914 ms） | **31–930 ms** |
| `hypr_a11y` text | **35–160 ms** |
| `hypr_clipboard` get | **2–4 ms** |
| `hypr_capture` / `hypr_look` | 490–860 ms（grim + 编码） |
| 无障碍桥常驻内存 | **36 MiB** |

---

## 验证

七套脚本全部通过；没有模拟对象，全部跑在真实合成器与真实 Firefox 上。

| 套件 | 覆盖 |
| --- | --- |
| `node --test test/` | **255** 个单元测试：配置默认值、状态缓存、变更流、元素注册表、动作日志、BiDi 传输、mozLz4、DOM 选择器、按键表、Wayland 编码 |
| `scripts/smoke.mjs` | 14 项只读连通性检查 |
| `scripts/acceptance.mjs` | **49** 个真实 GTK / Qt 窗口场景，含安全拦截 |
| `scripts/live-verify.mjs` | **41** 个严格场景，每一步都回合成器复核 |
| `scripts/full-verify.mjs` | **42** 项逐工具双向核对 |
| `scripts/browser-verify.mjs` | **22** 个页面桥场景（自带 fixture） |
| `scripts/reversible-verify.mjs` | **18** 项往返：每个动作都从它自己的事实来源重读 |
| `scripts/roundtrip-verify.mjs` | **11** 项完整往返：读 → 动 → 校验，跨四条通道 |

---

## 架构

```
lib/core/      错误码、配置、状态缓存、变更流、元素注册表、动作日志、剪贴板、设备状态
lib/hypr/      S1 请求、S2 事件、实例发现、Lua 执行、状态读取、按键文本注入、崩溃恢复
lib/wayland/   虚拟指针协议
lib/a11y/      常驻 AT-SPI 桥（python）、会话、动作
lib/browser/   Firefox Remote Agent：BiDi 传输、页面会话、DOM 助手、sessionstore、启用
lib/safety/    危险动作与批量选择分类
lib/desktop/   领域能力：act、keys、shell、capture、look、overview、pixel
lib/tools/     30 个工具定义
lib/read.js    跨域读模型（DOM 优先、AT-SPI 兜底）
lib/service.js 组合根 · lib/index.js 插件入口
```

依赖方向单向：`core → hypr / wayland / a11y / browser / safety → desktop → tools`；
`lib/core/` 不导入任何上层模块。

---

## 文档

- [docs/llms.txt](docs/llms.txt) — 助手入口：每个答案在哪
- [docs/index.md](docs/index.md) — 导航：哪个问题看哪个文件
- [docs/tools.md](docs/tools.md) — 每个工具：action、全部参数的类型/必填/默认、返回、拦截条件
- [docs/modules.md](docs/modules.md) — 分层、每模块的导出与依赖、「某个功能在哪」
- [docs/symbols.md](docs/symbols.md) — 每个导出符号 → 文件，以及反向
- [docs/errors.md](docs/errors.md) — 每个错误码：含义与怎么办
- [docs/developers.md](docs/developers.md) — 可执行的不变量、全部配置默认值、加工具的清单
- [docs/marketplace.md](docs/marketplace.md) — 收录规则、版本号与发版流程
- [CHANGELOG.md](CHANGELOG.md) — releases, and what changed in each
- [docs/index.json](docs/index.json) — 同样的索引的机器可读版本

---

## 作者

**葛墨林**
博客 — <https://libregml.github.io>
配置参考 — <https://github.com/LibreGML/ArchConfig>

## 许可

GPL-3.0-only，见 [LICENSE](LICENSE)。
