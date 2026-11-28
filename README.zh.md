# dsh-hyprland

让 DeepSeek Harness 里的模型**原生、丝滑地完全操控 Hyprland 桌面**。

不需要给 Hyprland 写任何插件、不需要编译、不 spawn \`hyprctl\`：插件直接走 Hyprland
自己的 IPC socket 与标准 Wayland 虚拟指针协议。

## 能力

- **快**：一次 JSON 读约 0.2ms，一次 Lua 写约 2ms。
- **真输入**：点击/拖拽/滚轮走 \`zwlr_virtual_pointer_manager_v1\`，经过 Hyprland
  正常的命中测试、焦点与交付管线，和真鼠标一致。
- **丝滑**：浮动窗口移动/缩放默认 60Hz 缓动，最终精确落点。
- **看得见**：截图 1:1 逻辑像素，直接作为图片块交给支持图片的模型；可选实时查看页面。
- **安全**：不修改 \`~/.config/hypr\`、不重启会话、支持 dryRun、默认拒绝退出 Hyprland
  与 SIGKILL 窗口。
- **零依赖**：不 import 任何 harness 包，任何 profile 都能加载。

## 要求

- Hyprland **0.57+**（Lua 配置提供者）。
- \`grim\`（截图）、\`wl-copy\`/\`wl-paste\`（非 ASCII 输入）。
- Wayland 会话；插件自动发现 \`WAYLAND_DISPLAY\` 与实例签名。

## 安装

\`\`\`sh
dsh plugin --profile web add /path/to/dsh-hyprland
\`\`\`

重启 \`dsh web\`（或让 profile 插件管理器热应用）后，新会话即可看到 12 个 \`hypr_*\`
工具与 \`hyprland-control\` 技能。

## 工具

| 工具 | 作用 |
| --- | --- |
| \`hypr_state\` | 读版本/显示器/工作区/窗口/层/设备/绑定/子映射/光标/配置错误/插件/布局/输入可用性，\`raw\` 可达任意读命令。 |
| \`hypr_window\` | 聚焦/关闭/杀/浮动/全屏/置顶/伪平铺/居中/移动（缓动）/缩放/交换/轮换/标签/分组/层级/动态属性/信号。 |
| \`hypr_workspace\` | 切换/新建/重命名/移动/移窗/交换显示器工作区/特殊工作区/改编号。 |
| \`hypr_layout\` | 查看布局、按工作区或全局设置布局、发送布局消息（\`colresize\`/\`splitratio\`/\`orientation*\`/\`cyclenext\`…）。 |
| \`hypr_monitor\` | 聚焦/DPMS/配置（分辨率/位置/缩放/旋转/镜像/禁用/保留区/VRR）/假输出。 |
| \`hypr_input\` | 移动/点击/双击/右键/中键/拖拽/滚轮（虚拟指针）+ 组合键 + 文本输入。 |
| \`hypr_capture\` | 截显示器/窗口/区域/整布局，返回精确的像素↔逻辑坐标映射。 |
| \`hypr_events\` | 最近事件与事件等待（带字段过滤，无轮询）。 |
| \`hypr_config\` | 读写运行时配置、检索 400+ 选项、注册窗口/工作区/层/显示器规则、管理绑定、reload、读错误。 |
| \`hypr_exec\` | 启动应用（可带窗口规则）、等待窗口、发通知。 |
| \`hypr_lua\` | 在 Hyprland 自己的 Lua 状态里执行函数体。 |
| \`hypr_help\` | 内置参考：dispatcher/规则/事件/选择器/布局消息/坐标模型。 |

## 先读再点（现在推荐的工作方式）

看到屏幕有两种方式，成本差一个数量级：

| 方式 | 代价 | 得到什么 |
| --- | --- | --- |
| `hypr_capture` | 抓屏 + 编码 + 传输 + 视觉推理 | 一张图，坐标要自己量 |
| `hypr_read` | 一次无障碍遍历（热态约 0.3 秒） | 文字行 + 元素 id + 表格 |

`hypr_read` 返回三类东西：

```json
{
  "lines": [{ "text": "保存成功！", "role": "label", "logical": {"x": 866, "y": 470} }],
  "elements": [{ "id": "el:3:7", "role": "push button", "name": "保存", "destructive": false }],
  "tables": [{ "headers": ["年度", "学号"], "rows": [["2026", "2403290222"]] }],
  "modal": { "present": false }
}
```

然后**用 id 点，不要用坐标**：

```json
{ "target": "el:3:7", "expect": "保存成功！" }
```

`hypr_input` 会重新核对那个 id 还是同一个控件（角色 + 文字 + 位置），执行无障碍动作，再等
`expect` 的文本出现，返回 `verified: true` 或明确的失败原因。id 失效时返回 `STALE_ELEMENT`
并列出候选，而不是照着旧坐标乱点。

### 危险动作会被拦下

标签命中「删除 / 清空 / 退出 / 卸载 / 覆盖 / remove / delete / reset…」的控件，以及行数大于
1 的「全选」，在没带 `confirm: true` 时**直接拒绝且不点击**：

```
BLOCKED: Refusing to activate "删除": the label says "删除". Nothing was clicked.
Re-run with confirm: true if this is really what you want.
```

### 等状态，而不是睡固定时间

```json
{ "action": "text", "text": "保存成功！", "mode": "appear", "timeoutMs": 5000 }
{ "action": "text", "text": "页面正在加载中", "mode": "disappear" }
{ "action": "modal", "mode": "appear" }
```

超时是正常返回值（`matched: false`），不是错误。

### 表格

`hypr_a11y { "action": "tables" }` 直接给表头和数据行，不再靠肉眼读像素。

## Firefox 页面桥（DOM，WebDriver BiDi）

AT-SPI 给的是浏览器的外壳（地址栏、标签、菜单），拿不到网页里的字和按钮；这个插件因此还直连
**Firefox Remote Agent**（WebDriver BiDi），那是唯一能看见 DOM 的通道。

```json
{ "action": "status" }
{ "action": "enable", "confirm": true }
{ "action": "open", "url": "https://example.com" }
{ "action": "text" }
{ "action": "find", "role": "button", "query": "保存" }
{ "action": "click", "id": "el:0:5" }
{ "action": "fill", "role": "textbox", "text": "上午联调接口，下午写单元测试。" }
{ "action": "tables" }
{ "action": "wait", "mode": "appear", "text": "保存成功！" }
```

- **怎么挂上**：Firefox 必须带 `--remote-debugging-port=9222` 启动。`enable`（需 `confirm: true`）
  会先读出当前标签的 URL，重启浏览器，再把那个页面打开——重启前会等到进程真的退出，
  且 `force: true` 可清掉别的客户端占着的会话（Firefox 同时只允许一个 BiDi 会话）。
  不写任何 `prefs.js`。
- **读**：`text` 返回按阅读顺序合并的文本行；`find` 返回带 `id / role / name / value / rect` 的元素；
  `tables` 返回表头与数据行。全部在页面内一次遍历完成（实测 `text` 4–35ms）。
- **写**：`click` 走 `input.performActions` 真指针，再用 MutationObserver / 状态变化**校验**；
  `fill` 用原生 setter + `input`/`change` 事件（ExtJS、React、Vue 都能收到），并**读回全等**才报
  `verified: true`；中文直接写值，不用剪贴板。
- **护栏**：命中「删除/清空/退出/remove/reset…」的控件标成 `destructive`，未带 `confirm: true`
  一律拒绝，且页面零变化。
- **过期 id**：`click`/`fill` 带的 id 在页面上找不到时返回 `STALE_ELEMENT` 并提示重新 `find`，
  绝不按旧坐标乱点。
- 配置：`browser: { port, profile, allowRestart, allowEval, timeoutMs, settleMs }`；`allowEval` 默认**开启**（`evaluate` 可直接用，设 `false` 才禁用），
  `profile` 留空时按 `~/.config/mozilla/firefox/*.default-release` 自动找（会解压
  sessionstore 的 mozLz4 备份，用来恢复标签）。

验证：`node scripts/browser-verify.mjs` 用自带的 `test/fixtures/page.html` 跑 15 个严格场景
（读文字、按 id 点、中文写入读回、toast 等待、表格、破坏性控件被拒且页面不变、过期 id 被拒）。

## Computer use（像人一样用电脑）

插件同时具备"看"和"操作"：`hypr_look` 看清画面，`hypr_a11y` 拿到元素级坐标，
`hypr_input` 执行点击/拖拽/滚轮/按键/输入，再用 `hypr_a11y`/`hypr_events`/`hypr_wait` 验证。

### 开启无障碍

GTK/Qt 应用只有在进程内开启无障碍时才会暴露树结构。`hypr_exec` 支持 `env`：

```json
{"action": "run", "command": "nautilus", "env": {"GTK_MODULES": "gail:atk-bridge"}}
```

```json
{"action": "run", "command": "some-qt-app", "env": {"QT_LINUX_ACCESSIBILITY_ALWAYS_ON": "1"}}
```

Firefox 需要自己的 `accessibility.force_disabled=0`；终端和游戏通常不暴露，改用
`hypr_look` 看像素。

## 指针事件：完整清单

Wayland 定义了应用能收到的指针事件；Hyprland 另外定义了用户能绑定的键和能执行的 dispatcher。
下面每一条要么已实现，要么**明确不可能**，不含猜测：

| Wayland 事件 | 含义 | 这里 |
| --- | --- | --- |
| `enter` / `leave` | 焦点进入/离开表面 | 由 `move` 产生 |
| `motion` | 相对移动 | `pointer kind:"move" dx dy` |
| `motion_absolute` | 绝对定位 | `pointer kind:"move" at` |
| `button` | 按下/抬起 0x110..0x11f | `kind:"click"/"down"/"up" button` |
| `axis` | 纵向/横向滚动矢量 | `kind:"scroll" dx dy` |
| `axis_source` | wheel、finger、continuous、wheel_tilt | `source` |
| `axis_discrete` | 滚轮格（120 单位） | `steps` |
| `axis_stop` | 触摸板滚动结束 | `stop: true` |
| `axis_value120` | 高精度滚动（wl_pointer v8） | 本协议没有 |
| `frame` | 把上面的事件分组 | 自动 |
| `swipe_begin/update/end` | 触摸板滑动 | **无法注入**（用 `hypr_events` 读取） |
| `pinch_begin/update/end` | 触摸板捏合 | **无法注入**（用 `hypr_events` 读取） |
| `hold_begin/end` | 触摸板长按 | **无法注入**（用 `hypr_events` 读取） |

用户可绑定的键，以及 `hl.bind` 需要什么才能生效：

| 绑定键 | 含义 |
| --- | --- |
| `mouse:272` … `mouse:279+` | 任意 evdev 按键（272 左、273 右、274 中、275 侧） |
| `mouse_down` / `mouse_up` | 纵向滚轮（原始 delta > 0 为 down） |
| `mouse_left` / `mouse_right` | 横向滚轮（原始 delta < 0 为 left） |
| `switch:...`、`catchall` | 盖子开关、兜底 |

- 只有带 `mouse = true` 注册的绑定才会收到指针事件；`hypr_config bind` 现在会为
  `mouse:` / `mouse_` 键自动加上。
- 滚轮绑定**只对 `axis_source wheel`** 生效：触摸板滚动永远不会触发它
  （Hyprland 在 `onAxisEvent` 里判断 source）。
- `binds:scroll_event_delay`（默认 300ms）会丢弃过近的第二次滚轮，测试滚轮绑定需要
  `intervalMs: 350` 以上。

驱动指针本身的 dispatcher：`hl.dsp.cursor.move({x,y})`、`hl.dsp.cursor.move_to_corner({corner})`、
`hl.dsp.window.drag()`、`hl.dsp.window.resize()`、`hl.dsp.pass({window?})`。

`hypr_state what:["pointer"]` 会返回实时状态：光标、设备、按键与轴编码、能注入什么，
以及影响行为的选项（`follow_mouse`、`scroll_event_delay`、`drag_threshold`）。

## 无障碍：GTK、Qt、Firefox

常驻桥（`lib/a11y/bridge.py`）持有 AT-SPI 连接，读取只要 1–3ms（不是每次 100–300ms 起进程），
每个动作都回读节点验证。

| 接口 | 用途 |
| --- | --- |
| `Action` | `activate` 调用元素动作（`DoAction`），没有动作时如实返回 `NO_ACTION` 并回退到「聚焦 + 激活键」 |
| `Component` | `rect`/`center`、`focus`（`GrabFocus`）、`scroll-to`（`ScrollTo`） |
| `Text` / `EditableText` | `set-text`、`type`、`attributes` |
| `Value` | `value` 读写 `CurrentValue` |
| `Selection` | `select` |
| `Table` / `Hypertext` / `Document` | `table`、`links`、`document` |

### 为什么某个应用没桥接

`hypr_app action:"status"` 会列出每个应用的 toolkit、是否已桥接、以及它**需要的确切环境变量**：

| Toolkit | 环境 | 原因 |
| --- | --- | --- |
| GTK3 / GTK4 | `GTK_MODULES=gail:atk-bridge`、`NO_AT_BRIDGE=0` | GTK 只有加载桥模块才发布 ATK/AT-SPI 树 |
| Qt5 / Qt6 | `QT_LINUX_ACCESSIBILITY_ALWAYS_ON=1` | Qt 只认这个变量才启用 QSpiAccessibleBridge |
| Firefox / Gecko | `GNOME_ACCESSIBILITY=1`、`MOZ_ENABLE_WAYLAND=1` | Firefox 只在**启动时**读它，运行中无法补开 |

`hypr_app action:"relaunch"` 会停掉应用并用上述环境重启；`action:"enable"` 运行时翻转
`org.a11y.Status IsEnabled`（记入 ledger，`hypr_config restore-runtime` 可还原）。

### Web 内容：哪些是真的

| 应用 | 能否读页面 | 方式 |
| --- | --- | --- |
| Firefox | 能 | `document web` 节点，含角色、文本、矩形（已实测） |
| WebKitGTK / Tauri（clash-verge） | 不能 | AT-SPI 只暴露 GTK 外壳；本机没有 WebKitWebDriver，inspector 需要客户端握手 |

`hypr_app action:"probe-webview"` 会探测 `WEBKIT_INSPECTOR_SERVER` 并如实报告：端口可能在监听，
但没有二进制握手就读不到 DOM。这类窗口用 `hypr_look` 看像素、`hypr_input` 操作。

### 运行时改动可撤销，崩溃后也能恢复

插件对桌面的所有改动都只存在于合成器内存里（绑定、设备开关、工作区规则、配置值），
不写任何配置文件，所以重启即消失；ledger 为每个改动保留撤销。

现在 ledger 还会**同步写入** `~/.cache/dsh-hyprland/ledger.json`。如果进程在「改动」和
「撤销」之间被杀掉（测试跑到一半被中断），下次启动会把记录的状态应用一次并清空文件。
`safety.restoreOnStart`（默认 `true`）控制这个行为，`hypr_config action:"restore-runtime"`
也可以随时手动恢复。

Hyprland 不会回报每个设备的 `enabled` 状态，因此**未知的历史值按「启用」恢复**：
触摸板一直关着从来不是合理默认——之前它就是这样被留在关闭状态的。

## 动作，而不是快捷键

快捷键是私人的：有人 `XF86AudioRaiseVolume` 调 `pamixer`，有人调 `wpctl`，还有人根本没有媒体键。
但**动作的含义是通用的**，所以 `hypr_act` 按含义去实现，用机器上真实存在的后端，从不读取快捷键：

```json
{"action": "volume-up", "step": 5}
{"action": "touchpad-toggle"}
{"action": "notify", "title": "构建", "text": "完成", "icon": "ok"}
{"action": "screenshot", "mode": "region", "destination": "both"}
{"action": "zoom-toggle"}
```

| 分组 | 动作 | 后端 |
| --- | --- | --- |
| 音频 | `volume-*`、`mic-*` | wpctl，否则 pamixer |
| 媒体 | `media-*`、`play-pause` | playerctl |
| 背光 | `brightness-*`、`kbd-brightness-*` | brightnessctl |
| 无线 | `airplane-*` | rfkill |
| 触摸板 | `touchpad-*` | Hyprland `hl.device` |
| 通知 | `notify`、`notification-*`、`dnd-toggle` | Hyprland 浮层 / notify-send / swaync |
| 壁纸 | `wallpaper-*` | awww |
| 电脑操作 | `color-pick`、`screenshot`、`launcher`、`zoom-toggle` | grim/slurp、rofi、Hyprland |
| 电源 | `screen-lock`、`suspend`、`poweroff`、`reboot`（受 `safety.allowPower` 限制） | systemctl、hyprlock |

`action: "capabilities"` 会告诉你这台机器到底有哪些后端，不支持的动作会明确说出来，而不是假装成功。

## 发现：这个用户的配置和工具

`hypr_keys` 读取当前会话主人的配置，从而**发现**而不是猜测机器特有的工作流：

| 动作 | 返回 |
| --- | --- |
| `configs` | 所有可读的 Hyprland 配置（Lua 与 hyprlang，权限允许时也包括其他用户），含用途、类型、绑定数；hypridle/hyprlock/hyprpaper 也在内 |
| `list` | 每条绑定的组合键、可读描述、来源行、真正执行的表达式；Lua 的 for 循环/局部变量与 hyprlang 的 `$变量`/`bind`/`exec-once` 都会展开 |
| `scripts` | 用户脚本列表，含用途与它调用的工具 |
| `script` | 运行某个用户脚本并返回输出与退出码 |
| `press` | 重放某条绑定做的事（它的表达式） |

```json
{"action": "configs"}
{"action": "scripts"}
{"action": "script", "script": "WallpaperSelect.sh"}
```

### 点击：一个必须知道的合成器陷阱

合成指针点击**确实能到达应用**：点复选框会切换、点窗口会聚焦。真正的陷阱是**卡住的拖放**：
拖动进行中时 `CSeatManager::sendPointerButton` 会提前返回，Hyprland 会**静默丢弃所有合成按键**
（移动和悬停仍然有效，所以看起来像"点击坏了"）。Escape 能取消这种拖放，插件会安全地做：

```json
{"action": "pointer", "kind": "clear-drag"}
{"action": "pointer", "kind": "click", "at": {"x": 400, "y": 300}, "clearDrag": true}
```

`clear-drag` 会切到一个空工作区（不会闪浮层）、在那里发 Escape（应用收不到），
然后恢复原来的窗口与光标位置。


## 精准看屏

`hypr_look` 以显示器**原生**分辨率截图（1.25 缩放屏就是 1.25 倍），再用点采样缩放，
既不丢细节也不造细节。每次都会报告它真正使用的缩放：

```
layout = frame.xy + imagePixel / scale     scale = pixelRatio * zoom
```

| 字段 | 含义 |
| --- | --- |
| `pixelRatio` | 每个逻辑像素对应的原生像素数（本机 1.25） |
| `zoom` / `zoomRequested` / `capped` | 实际放大、请求放大、是否被可读上限压低 |
| `scale` | 换算只需要这一个数 |
| `width`/`height` | 图片精确尺寸 = frame x scale |

`markers`、`rectangles`、`measure` 按逻辑坐标画标注，所以点击目标可以**先看见再点**。
`probe` 从**原始**截图采样逻辑点并返回颜色，任何标注都改不了它。

- `grid` 默认只在边缘画**刻度**；`gridStyle:"lines"` 才画整条网格线（会遮住内容）。
- `decorate:false` 返回无标注的原始截图，用于像素级工作。
- `maxEdge`（默认 1800）限制长边，避免 harness 再压缩；需要更大放大可提到 4096。
- `hypr_pixel` 支持 `points: [{x,y}]`（最多 64 点）一次采样；带 `w`/`h` 时取平均色。

## 坐标

一切坐标都是**逻辑布局像素**：窗口 \`at/size\`、光标、截图 frame、\`hypr_input\` 共用同一空间。

\`\`\`
显示器逻辑盒 = { x, y, width / scale, height / scale }
图像像素 (px, py)  ->  逻辑坐标 (frame.x + px, frame.y + py)   # scale = 1
\`\`\`

\`hypr_capture\` 默认 scale 1，所以映射就是相加；\`hypr_input\` 也支持窗口/显示器的
比例坐标（\`fx\`/\`fy\`）。

## 项目结构

```
lib/core/      基础：错误码、配置、缓存、变更流、注册表、动作日志
lib/hypr/      Hyprland 传输与状态
lib/wayland/   虚拟指针协议
lib/a11y/      AT-SPI 常驻桥
lib/browser/   Firefox Remote Agent（BiDi）
lib/safety/    危险动作分类
lib/desktop/   领域能力
lib/tools/     26 个工具注册
lib/read.js    跨域读模型
```

索引：[docs/modules.md](docs/modules.md) · [docs/tools.md](docs/tools.md) · [docs/developers.md](docs/developers.md)

## 配置

全部可选：

\`\`\`yaml
instance: ""
runtimeDir: ""
waylandDisplay: ""
timeouts: { socket: 2000, lua: 3000, capture: 6000 }
events: { buffer: 500, reconnectMinMs: 250, reconnectMaxMs: 5000 }
input: { enabled: true }
capture: { format: jpeg, quality: 80, scale: 1, dir: "", maxBytes: 8388608, attach: auto, keepFiles: 50 }
a11y: { enabled: true, python: python3, timeoutMs: 8000 }
viewer: { enabled: true, fps: 5, scale: 0.5, quality: 60 }
safety: { allowExit: false, allowKill: false, allowUnlock: false }
dryRun: false
\`\`\`

在 profile 的 \`cordis.patch.yml\` 里覆盖：

\`\`\`yaml
- id: hyprland
  name: dsh-hyprland
  config:
    capture: { quality: 70 }
\`\`\`

## 安全与权限

- 不写 \`~/.config/hypr\`，运行时改动 reload 后消失。
- \`allowExit\`/\`allowKill\` 默认 false（退出 Hyprland 会同时结束本会话）。
- \`dryRun: true\` 下所有变更工具只返回计划。
- \`hypr_lua\`/\`hypr_exec\` 是全权兜底工具。
- 合成指针会移动共享光标，真人使用桌面时请勿自动化。
- 若开启 \`ecosystem.enforce_permissions\`，需给 grim 授权：
  \`hl.permission({ binary = "/usr/bin/grim", type = "screencopy", mode = "allow" })\`。

## 实时查看器

\`http://127.0.0.1:3080/dsh-hyprland/viewer\`：只读镜像，loopback-only，经 grim 按
配置帧率推流。

## 架构

\`\`\`
工具 -> service -> S1 socket（JSON 读、Lua 写）-> Hyprland
                -> S2 socket（事件）
                -> Wayland 虚拟指针（鼠标输入）
                -> grim / wl-copy（截图、剪贴板）
\`\`\`

- \`lib/hypr/client.js\` 每请求一条连接、用完立即关闭（Hyprland 同步处理连接，
  空闲连接会阻塞 5 秒）。
- \`lib/hypr/lua.js\` 每个 chunk 内嵌 JSON 编码器，并用 \`__DSH_\` 标记结果。
- \`lib/wayland/\` 是最小 Wayland wire 客户端（虚拟指针不需要传 fd）。

## 排错

- \`HYPRLAND_NOT_FOUND\`：Hyprland 没运行或看不到 socket；运行 \`node scripts/smoke.mjs\`。
- \`INPUT_UNAVAILABLE\`：compositor 未提供虚拟指针协议，或 \`input.enabled=false\`；
  键盘/窗口/布局/配置/截图仍可用。
- \`CAPTURE_FAILED\`：安装 grim 或授予 screencopy 权限。
- \`NOT_SUPPORTED\`：动作不适用（例如对平铺窗口做坐标移动，先 float 或改用 hypr_layout）。

## 锁屏状态

锁屏时锁屏客户端独占 seat：插件仍能移动光标并注入事件（到达合成器），但应用窗口收不到，
focus dispatcher 也不会改变焦点。`hypr_state` 会报告 `locked: true`，每个 `hypr_input`
结果都会带上 `locked: true` 与说明。自动化点击/输入前请先解锁。

需要验证真实投递时，用嵌套检查（会自己启动未锁定的合成器）：`scripts/nested-e2e.sh`。

## 限制

- 仅 Hyprland 0.57+（Lua 配置）。
- 不支持触摸板手势注入。
- 不支持虚拟键盘协议（需要 fd 传递）；文本用按键 + 剪贴板。
- 混合缩放的多显示器下 native 截图按单显示器映射，统一坐标请用 \`scale: 1\`。

## 验证

在 Hyprland 0.57.2（Lua 配置，eDP-1 1920x1080 @ scale 1.25）上实测：

| 检查 | 结果 |
| --- | --- |
| `node --test test/` | 135 个单元测试通过（含 状态缓存 / 变更总线 / 元素注册表 / 危险动作分类 / BiDi 传输 / mozLz4 / DOM 选择器） |
| `scripts/smoke.mjs` | 只读检查全通过（24 个工具注册、配置校验） |
| `scripts/acceptance.mjs --yes` | 48 个真实场景通过（窗口/工作区/布局/配置/规则/事件/Lua/截图/错误映射/安全） |
| `scripts/live-verify.mjs` | 40 个**严格**场景直接跑在**生产会话**：聚焦/工作区/移动/浮动/全屏/固定都用 `j/clients` 复核，还有磁带滚动、点击聚焦、rofi 选择、无障碍激活、剪贴板、取色、音量、亮度、触摸板、勿扰、缩放、截图、配置发现、脚本运行 |
| `scripts/nested-*` | 已移除：测试改为直接驱动真实会话，不再启动嵌套合成器 |
| `scripts/full-verify.mjs` | 41 项逐工具检查通过 |
| `scripts/browser-verify.mjs` | 15 个 Firefox 页面桥严格场景通过（自带 fixture，1.2s） |
| `hypr_read`（DOM 优先） | 走浏览器桥时 20–45ms（7 行文字 + 5 个元素）；退回 AT-SPI 时 0.2–0.8s |
| `hypr_browser text` / `find` / `tables`（DOM） | 4–35ms（每次都是页面内一次遍历） |
| `hypr_browser click`（含校验） | 90–130ms |
| `hypr_browser fill`（中文，含读回） | 12–25ms |
| `hypr_state summary` | 7ms（缓存前 22ms） |
| `hypr_a11y find` | 77–195ms（缓存前 588–914ms） |
| `hypr_wait text`（文本已存在） | 0.1–0.25s 返回 |
| JSON 读 | 单次约 0.2ms（50 次共 9.3ms） |
| Lua 写 | 往返约 1–4ms |
| 显示器截图 | JPEG 1536x864 约 50–110ms、约 100KB |
| 窗口截图 | 620x400 约 31ms，frame 与窗口矩形完全一致 |

会话锁屏时，真实会话的验收会跳过点击/键盘投递并明确说明；未锁屏的路径由嵌套脚本覆盖。

## 开发

\`\`\`sh
node --test test/                        # 单元测试（无需 Hyprland）
node scripts/smoke.mjs                   # 只读联调
node scripts/smoke-mutating.mjs --yes     # 可选变更联调
scripts/nested-test.sh                   # 嵌套 Hyprland 输入验证
\`\`\`

## 许可

GPL-3.0-only
