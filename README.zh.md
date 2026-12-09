# dsh-hyprland

**面向 DeepSeek Harness 的 Hyprland 电脑操作插件。**

[![License: GPL-3.0](https://img.shields.io/badge/LICENSE-GPL--3.0-blue?style=flat-square)](LICENSE)
[![Tools](https://img.shields.io/badge/TOOLS-38-informational?style=flat-square)](#功能)
[![Tests](https://img.shields.io/badge/TESTS-682%20passing-success?style=flat-square)](#验证)
[![Hyprland](https://img.shields.io/badge/HYPRLAND-0.57%2B-7aa2f7?style=flat-square)](https://hyprland.org)
[![Node](https://img.shields.io/badge/NODE-%E2%89%A522-339933?style=flat-square)](https://nodejs.org)

把屏幕读成**文字与元素**而不是像素，按**元素身份**点击而不是坐标，通过 WebDriver BiDi 直接驱动
**Firefox 里的页面**，并在指针移动之前拒绝破坏性控件。38 个工具，不依赖任何快捷键，不改动你的桌面配置。

---

## 能力

核心只有一个循环：**读屏、对读到的内容动手、再验证是否真的生效**。其余工具按它多久会用到排序。

38 个工具、每个 action 都是从源码数出来的。这里没有吹的东西：每一行都写清这个 action 真的做什么，
做不到的会明说做不到。

### 1. 读屏

| 工具 | action | 返回 |
| --- | --- | --- |
| `hypr_read` | — | 一次调用拿到**可见文本**（阅读顺序）、**可操作元素**（id / role / label / state / rect）和**表格**（表头 + 行）；优先 DOM，回退 AT-SPI |

### 2. 对读到的内容动手

| 工具 | action | 保证 |
| --- | --- | --- |
| `hypr_input` | `pointer` `key` `text` `scroll`（4）| 真实的虚拟指针和键盘组合；`target` 按元素 id 点击，`expect` 等结果并返回 `verified`；`modifiers:["SUPER"]` + `kind:"drag"` 拖动浮动窗口（误差 1 px 内）|

### 3. 知道有什么

| 工具 | action | 说明 |
| --- | --- | --- |
| `hypr_state` | 段：`summary` `version` `monitors` `workspaces` `windows` `activewindow` `activeworkspace` `layers` `devices` `binds` `submap` `cursor` `configerrors` `plugins` `animations` `workspacerules` `decorations` `globalshortcuts` `layouts` `input` `pointer` `instances` `raw` | 读缓存按**事件代数**失效，不是按定时器 |
| `hypr_window` | `focus` `close` `kill` `float` `fullscreen` `pin` `pseudo` `center` `move` `resize` `swap` `cycle_next` `tag` `clear_tags` `group_toggle` `group_next` `group_prev` `group_active` `group_lock` `group_move` `zorder` `set_prop` `signal` `deny_from_group` `bring_to_top` `fullscreen_state` `toggle_swallow` `group_lock_active` `get_prop`（29）| 坐标移动是缓动的，且只作用于浮动窗口；`get_prop` 把 `set_prop` 写的读回来 |
| `hypr_workspace` | `focus` `create` `rename` `move` `move_window` `swap_monitors` `toggle_special` `change_id`（8）| 特殊（便签）工作区用 `special:名字` |
| `hypr_snapshot` | `capture` `list` `diff` `restore` `delete`（5）| 记住窗口在哪并放回去；只重排**仍存在**的窗口，绝不重开已关闭的应用 |
| `hypr_system` | `capabilities` `battery` `load` `memory` `thermal` `disk` `uptime` `processes`（8）| 电池、负载、内存、温度、磁盘、运行时长与最重进程，全部读 `/proc` 与 `/sys`，不装任何程序 |
| `hypr_devtools` | `status` `tabs` `target` `network` `request` `har` `console` `evaluate` `cookies` `replay` `clear` `start` `stop`（13）| Firefox 的 DevTools 后端（自有协议）：完整网络抓包（头、体、cookie、耗时、缓存、发起者、调用栈）并导出 HAR 1.2；`cookies` 读页面 cookie，`replay` 重放已记录的请求 |
| `hypr_dom` | `tree` `node` `computed` `styles` `sheets` `query`（6）| 完整 DOM 与完整样式：每个节点、每个计算属性、每条匹配规则，以及哪条声明输给了哪条 |
| `hypr_http` | `request` `brute` `login`（3）| 给不是浏览器页面的目标发原始 HTTP：一次可测量的请求、限速下的dict（按状态、正则、长度差、cookie、Location、响应头判定，失败特征可否定命中，锁定特征会停下整个 run）、一次表单登录并保留会话 jar |

### 4. 没有树的时候：像素

| 工具 | action | 返回 |
| --- | --- | --- |
| `hypr_look` | — | 放大截图 + **带标签的网格**、光标、标记、矩形框和测量；报告 **图像像素 → 逻辑坐标** 的映射 |
| `hypr_capture` | — | 截图 + 精确的 `frame` 和 `scale`，把图像像素换算成点击坐标；超过 `capture.maxBytes` 报 `CAPTURE_TOO_LARGE` |
| `hypr_pixel` | — | 某点或某个矩形内**合成后的颜色**，一次最多 64 个点，含模糊和透明度 |
| `hypr_overview` | — | 所有可见窗口拼成**一张带标签的缩略图**：每格标注 class、标题和位置 |

`hypr_look`、`hypr_capture`、`hypr_overview` 会把图片附给模型；`save` 在插件缓存里留一份。

### 5. Firefox 里的那个页面

| 工具 | action | 保证 |
| --- | --- | --- |
| `hypr_browser` | `status` `enable` `attach` `detach` `tabs` `select` `tree` `text` `find` `tables` `click` `fill` `type` `key` `select-option` `check` `scroll` `hover` `wait` `evaluate` `open` `reload` `back` `forward` `prompt`（25）| 走 WebDriver BiDi：点击是**真实指针动作**并用 DOM 变化验证，`fill` 用原生 setter 并**读回值**，`prompt` 处理原生弹窗（否则页面卡住）|

`enable` 会带 `--remote-debugging-port` 重启 Firefox，所以要 `confirm:true`。命名键按 **code point** 发送（`Enter` = `\uE007`）。

### 6. Firefox profile 的其余部分

直接读 profile 文件。Firefox **不会**把这些交给页面：content context 里 `window.Places` 和 `ChromeUtils` 是
undefined，`about:` 页面也没法远程跳过去。每个数据库都**先复制再读**（Firefox 运行时是锁着的），而且全部
**只读**：写入会和运行中的 Firefox 抢。**密码永远读不到**，因为 `logins.json` 是加密的。

| 工具 | action | 返回 |
| --- | --- | --- |
| `hypr_bookmarks` | `list` `search` `open` `profiles`（4）| `places.sqlite` 里的书签树：文件夹和数量、书签的文件夹路径和访问次数；`open` 还会返回 `navigatedTo`，也就是重定向之后真实的 URL |
| `hypr_history` | `visits` `pages` `search` `open` `profiles`（5）| 访问记录（**微秒**时间戳，最新在前），`dedupe` 同一 URL 只留一条，`pages` 按访问次数或 `frecency` 排序，`since`/`until` 支持 `2h` 或 `2026-12-01` |
| `hypr_firefox` | `profile` `session` `formhistory` `prefs` `permissions` `cookies` `extensions` `favicons` `zoom` `certificates`（10）| **当前打开的标签页**（`mozLz4`：8 字节 magic + 4 字节大小 + **LZ4 raw block**，纯 JS 解压）、表单历史、`prefs.js`（明文）、站点权限、cookies（**默认不带 value**，要 `includeValues:true`）、扩展、网站图标、每站点缩放、证书覆盖 |

**一台真机上的实测**：3610 次访问 / 1705 个 URL、1244 条表单、368 条偏好、654 个 cookie、
35 个扩展、1263 个网站图标、7 条缩放。

`cookies` 默认不返回 value，因为 value 是凭据，`includeValues:true` 是你明确的授权。

### 7. 其它工具箱的树

| 工具 | action | 说明 |
| --- | --- | --- |
| `hypr_a11y` | `apps` `tree` `find` `text` `tables` `ensure` `inspect` `activate` `set-text` `type` `value` `select` `focus` `scroll-to` `links` `link-targets` `table` `document` `attributes` `hover` `wait`（21）| GTK / Qt / Firefox 的无障碍树：角色、标签、文本、精确矩形，以及这个页面的内容到底有没有发布出来。`apps` 会说明每个应用的工具箱和它需要的准确环境 |
| `hypr_tray` | `status` `menu` `click`（3）| 状态栏托管的 tray 项、它们的 dbusmenu 菜单项，以及按 id 或标签触发一个 |

### 8. 录屏

| 工具 | action | 返回 |
| --- | --- | --- |
| `hypr_record` | `start` `stop` `status`（3）| 走 **wf-recorder**：`start` 开一个会话，**必须指明输出**；`stop` 发 SIGINT 并**用 ffprobe 读回文件**（编码 / 大小 / 帧率 / 时长 / 字节）；`status` 查正在录的那个 |

- **三种容器**：`mp4` / `mkv` / `webm`；webm + VP9、mkv + H.264、mp4 + H.264 都产出**可播放**文件（`ffmpeg -f null -` 解码零错误）。
- **编码器和容器匹配校验**：`webm` + `libx264` 在启动前就报 `INVALID_ARGUMENT`，并列出它能用的编码器。
- **自动停止**：`record.maxDurationMs` 和 `record.maxBytes` 到点就停（实测 2.5 s → 2667 ms；400 KiB → 524336 bytes），`status` 会报 `autoStopped` + `stopReason` + `stopLimit`。
- **录区域**：`-g 'x,y WxH'` 用逻辑坐标（400×300 逻辑 → 500×374 物理）。
- **同时录音**：`audio:true` 产出 h264 + aac 双声道；`audioDevice` 不配 `audio` 会直接报错，而不是静默录出无声视频。
- **不覆盖**：文件名精确到毫秒，同一秒内两次开始不会撞名。

### 9. 摄像头

| 工具 | action | 说明 |
| --- | --- | --- |
| `hypr_camera` | `list` `info` `controls` `photo` `record` `burst`（6）| 把摄像头当外设：**list** 列出所有视频设备，**info** 查一台设备支持的格式和尺寸，**controls** 查可写参数（亮度、对比度、饱和度、色相、伽马、锐度、白平衡、电源频率、背光补偿），**photo** 拍一张，**record** 录一段有时长上限的视频，**burst** 按间隔连拍多张 |

- **尺寸是就近对齐，不是拒绝**：设备只支持 640×480 而要 1280×720 就拍 640×480，返回值里同时给出 `width`、`height`、`aligned`、`requested`。
- **每种拍照形态**：`format:"png"`、`mirror:true`、`flip:"vertical"|"both"`、`quality:1-100`，`quality` 超出范围直接拒绝，`save:false` 写到临时目录。
- **图片是验证过的**：拍完读回文件核对字节数，所以 ffmpeg 退出码 0 却没产出图片时报 `CAMERA_FAILED`。
- **`to_clipboard:true`** 先转 PNG 再写剪贴板，因为用 `image/png` 声明 JPEG 字节是任何客户端都读不出来的选区。
- **这个插件不独占 V4L2**（两个 `ffmpeg` 同时开 `/dev/video0` 都成功，实测），所以「设备忙」这个错误码永远不会触发，也就不定义它。

### 10. 麦克风

| 工具 | action | 说明 |
| --- | --- | --- |
| `hypr_audio` | `sources` `record`（2）| **sources** 列出这台机器的输入设备并指出默认那个，**record** 录一段有时长上限的音频，可选 wav / mp3 / opus / flac / m4a |

- **输入源是校验的，绝不替换**：PulseAudio 兼容层对未知源名不报错，而是录**默认**源，传 `"No Such Source"` 实测录回 98414 字节的内置麦克风。未知源名报 `INVALID_ARGUMENT` 并列出真实存在的源。
- **argv 里永远没有 `fps`**：这一版是限时录制，所以 `duration_ms` 一定会结束录制。
- **短于 44 字节头的 wav 报 `AUDIO_FAILED`**，不会把空文件当成成功。
- **被取消的录制报 `ABORTED`**，绝不是 `AUDIO_FAILED`：主动取消的调用方不需要故障报告。

### 11. 音频设备

`hypr_act` 覆盖声卡，不需要快捷键：`audio-sinks` / `audio-sources` 列出每个设备的 **id / 名字 / 描述 /
音量 / 静音 / 是否默认**，`audio-set-default` 切换输出或输入。

| action | 做什么 |
| --- | --- |
| `volume-status` `volume-up` `volume-down` `volume-set` | wpctl 或 pactl 的音量，夹在 0-100 |
| `volume-mute` `volume-unmute` `volume-toggle` | **三态**：`mute:true` 真的静音，`false` 真的取消静音（不是切换）|
| `mic-status` `mic-mute` `mic-unmute` | 麦克风，同样的规则 |
| `audio-sinks` `audio-sources` `audio-set-default` | 列出每个设备的音量和静音状态，并切换默认设备 |

选择器按 id → 名字 → 描述 → 子串匹配；**匹配到两个就是报错并列出候选**，绝不猜第一个。

### 12. 系统操作，不用快捷键

| 工具 | action | 说明 |
| --- | --- | --- |
| `hypr_act` | `capabilities` `history` `undo` `volume-*`（11）`mic-*`（3）`media-*`（5）`brightness-*`（4）`kbd-brightness-*`（4）`airplane-*`（2）`touchpad-*`（4）`keyboard-layout*`（2）`dismiss-notification` `audio-*`（3）`notify` `notification-*`（2）`dnd-toggle` `wallpaper-*`（3）`color-pick` `screenshot` `launcher` `launcher-close` `zoom-toggle` `screen-lock` `suspend` `poweroff` `reboot`（54）| 每个 action 都实现在这台机器上**真有的后端**上（wpctl、pamixer、playerctl、brightnessctl、rfkill、swaync、awww）——**从不读你的快捷键**。`capabilities` 会说明还缺哪些程序 |
| `hypr_keys` | `configs` `list` `press` `scripts` `script`（5）| 读**你自己的** Hyprland 配置、键位和脚本，并能跑其中一个键位 |
| `hypr_exec` | `run` `notify` `open` `force_renderer_reload` `force_idle` `release_input_capture` `no_op`（7）| 通过合成器启动（窗口规则会生效）或弹一条通知；`open` 把文件、目录或 `http`/`https`/`mailto`/`tel` URL 交给 `xdg-open`，而 **`javascript:`、`data:`、`file:` 和未知协议一律 `BLOCKED`**，什么都不运行 |
| `hypr_bar` | `status` `toggle` `reload`（3）| 读状态栏的层和模块标签；隐藏和重载靠信号 |
| `hypr_lock` | `status` `lock` `clear`（3）| `clear` 只清**崩了**的锁屏，绝不清正在用的 |
| `hypr_clipboard` | `get` `set` `paste` `history` `decode` `types` `has-image` `get-image` `set-image`（9）| Wayland 剪贴板和 cliphist 历史；`paste` 会一直占着剪贴板，直到客户端读完；`get-image` / `set-image` 走 `image/png`，**读回来的字节与原文件完全一致**（实测 384581 → 384581）|

### 13. 输入设备

`hypr_input` 还能读**物理**设备，这是 Wayland 下唯一能看到真实按键的途径（X11 的 XRecord 没了，
而合成事件永远到不了这一层：发一个快捷键再读 `event3` 是 0 字节，实测）。

| action | 做什么 |
| --- | --- |
| `devices` | 每个 `/dev/input/event*` 的名字、phys、类别（keyboard / mouse / touchpad / lid / jack / …）、按键数和是否可读 |
| `device-info` | 一台设备的能力：按键、相对轴、绝对轴、开关和标识 |
| `capture` | 限时读一台设备：**事件类型、按键名、按下 / 松开 / 重复、轴、时间戳**；`keys` 缩小范围，`until:true` 在 `keys` 中任一被按下时立刻返回 |

- **位图是从右往左读的**：最后一个十六进制字是 0-63 位，从左往右读会把这台机器上每台设备的按键名都读错。
- **什么都没发生时 `count:0`** 是答案不是失败：没人碰键盘是常态。
- **被取消的读取报 `stopped:"aborted"` 并保留已收集的事件**，而不是抛错。
- **只有按下才命中 `until`**：等松开就等于在人松手之后才报热键。

### 13c. 给聊天工具发文件

`hypr_send` 一次调用做完人手工做的事：**像文件管理器复制那样把文件列表放到剪贴板**、
**点一下聊天窗口**、**按 Ctrl+V**。

| action | 做什么 |
| --- | --- |
| `files` | 全路径：把文件列表放到剪贴板、聚焦聊天窗口、往里按 Ctrl+V，并把剪贴板读回 |
| `windows` | 当前打开的聊天窗口，按 class 或 title 找（微信是 class `wechat`、title `Weixin`）|
| `dry-run` | 只报三个步骤和窗口，什么都不动 |

- **走 GTK4 的 `Gdk.FileList` provider，不能只用 `text/uri-list`**：`wl-copy` 会同时宣告
  `text/plain`（同样的字节），微信 Linux 客户端读到的就是这段文字，把 URI **当消息文字**粘进输入框
  （实测）；换成文件管理器那种 provider 之后，同一个客户端显示的是**文件卡片**（实测）。
  没有 `python3-gi` 的机器回退到 `wl-copy`。
- **空格和中文名会百分号编码**（`file:///tmp/%E6%B5%8B%E8%AF%95%20...`），因为没转义的空格
  会让客户端在空格处停住。
- **缺失的文件在剪贴板变化之前就拒绝**，不会出现少了一个文件却没提示的粘贴。
- **`paste_once:true` 走 `wl-copy`**：provider 会把列表一直保持到被替换，所以一次性请求交给
  回退路径，而不是交一个永远不会自动清空的列表。
- **从不声称已发送**：没有聊天客户端会把这个报告给本层，所以能证明的是剪贴板（实测
  `wl-paste --type text/uri-list` 字节级一致，粘贴后它不变或为空）。
- **home 之外的文件会列进 `outsideHome`**：微信对 `/tmp` 里的文件**不保证**成卡片——同一份
  文件、同一个 provider，一次按**路径文字**粘贴、另一次是文件卡片（两次都实测到），所以
  `/tmp` 路径测的是剪贴板、不是发送。要稳定发送，把文件放在 `$HOME` 下。
- **聊天客户端自己的内嵌 WebView 不是聊天窗口**：微信的 `com.tencent.wechatappex` 窗口标题也是
  `WeChat`，粘贴落进了那个搜索页而聊天输入框仍是空的（实测）；按 class 判定，并且 class 就是
  客户端的窗口排在最前。
- **窗口焦点不等于输入框焦点**：粘贴前先点输入框（窗口高度 92% 处）并等 300ms；不点的时候粘贴完全
  落空，而调用仍会报成功（实测）。指针的归一化基准是 `layoutBox()`，不是窗口自身几何——传窗口几何会把
  点击送到别处。
- **按键派发的选择器要先解析**：`send_shortcut` 收原始 `class:wechat` 答 ok:true 却不粘贴，经
  `windowSelector()` 解析成 `address:0x...` 后才落（实测）。
- **只粘贴一次**：客户端拿到列表后仍留在剪贴板，重试会粘第二份（实测）。
- **不能指定收件人**：窗口标题永远是 `Weixin`，不是会话名，所以这一层**无法选择**聊天——
  文件进的是屏幕上**当前打开的那个**。实测停在群聊时贴进了群、停在私聊时贴进了私聊。结果里的
  `openChat` 是客户端自己报的标签，`note` 会说明这一点。
- **客户端锁屏时会拒绝（best-effort）**：标签里出现 `is locked` 就以 `NOT_SUPPORTED` 拒绝。
  a11y 树没刷新时会报上一次的状态，所以这条不做保证；读不到树时也不做判断。

### 14. 对不是页面的目标发 HTTP

| 工具 | action | 说明 |
| --- | --- | --- |
| `hypr_http` | `request` `brute` `login`（3）| 从这台机器发原始 HTTP：一次可测量的请求（方法、头、body、重定向、cookie 罐、gzip/br 解码）、**字典跑**（带判定规则 `successStatus`、`successRegex`、`successCookie`、`successLocation`、`successLengthDelta`、`successHeader` 及对应的 `failure*` 反驳条件，还有 `lockoutStatus`/`lockoutRegex` 用于在锁定后停手）和**表单登录**（保持会话）|

- **默认不跟随重定向**：返回值给出 `location` 而不是跟过去，这正是登录流程需要的。
- **缺 `Content-Length` 会自动补上**：实测 LuCI 登录缺这个头会在 `protocol.lua:421` 报 500。
- **速率、抖动、重试和 `stopOnHit`** 给字典跑设上界；遇到锁定会以 `stopped:"lockout"` 停下，而不是报密码错误。

### 15. 观察与等待

| 工具 | action | 说明 |
| --- | --- | --- |
| `hypr_wait` | `settle` `window` `gone` `layer` `layer-gone` `a11y` `text` `modal` `value` `element`（10）| 等像素、窗口、层、文本、弹窗和输入框的值；超时是答案，不是错误 |
| `hypr_events` | `recent` `wait` `send`（3）| 事件流，可按字段过滤；超时返回 `matched:false`，不是错误 |
| `hypr_app` | `status` `enable` `disable` `env-for` `relaunch` `probe-webview`（6）| 报告这台机器支持什么：无障碍内容、浏览器桥、OCR；`relaunch` 加 `a11y:true` 会补上 CEF/Gecko 需要的开关 |

### 16. 布局与显示器

| 工具 | action | 说明 |
| --- | --- | --- |
| `hypr_layout` | `state` `set` `message` `scroll` `help`（5）| 按工作区或全局设布局、发送实时布局消息、在滚动式布局里移动 |
| `hypr_monitor` | `state` `focus` `dpms` `configure` `fake_output`（5）| 模式、位置、缩放、旋转、镜像、预留区、VRR、色彩管理 |
| `hypr_config` | `get` `set` `describe` `rules` `rules-list` `animations` `bind` `unbind` `binds` `reload` `errors` `global` `submap`（13）| 400+ 配置项、窗口 / 工作区 / 层 / 显示器规则、运行时键位、44 条动画——全部可撤销 |

### 17. 兜底手段

| 工具 | action | 说明 |
| --- | --- | --- |
| `hypr_lua` | — | 在 Hyprland 自己的持久状态里跑一段 Lua 函数体 |
| `hypr_help` | `all` `computer` `pointer` `coordinates` `dispatchers` `rules` `events` `selectors` `layouts` | 内置参考文档，不用猜 dispatcher |

**减少的是查找成本，不是安全。** `hypr_act` 有 54 个 action、`hypr_window` 有 29 个，每一个都是 Hyprland
自己暴露的 `hl.dsp` 条目，所以模型能做到和按快捷键一样的事。

## 安装

```bash
dsh plugin --profile web add dsh-hyprland
```

重启 `dsh web` 后，每个新会话都会出现这 38 个工具与 `hyprland-control` 技能。

**环境要求**

| 需要 | 用途 |
| --- | --- |
| Hyprland **0.57+**（Lua 配置提供者） | 所有改动走 `hl.dsp` / `hl.config` |
| Wayland 会话 | 自动发现实例签名与 `WAYLAND_DISPLAY` |
| `grim` | 截图 |
| `wl-copy` / `wl-paste` | 剪贴板与非 ASCII 输入 |
| `python3` + `gi.repository.Atspi` | 无障碍桥 |
| `python3` + `gi.repository.Gtk 4.0` | `hypr_send` 的 GTK4 剪贴板 provider（缺它回退到 `wl-copy`，微信会把路径当文字粘） |
| `ffmpeg` | `hypr_camera` 与 `hypr_audio`（拍照、录像、连拍、录音） |
| `v4l2-ctl` | `hypr_camera` 的格式与可写参数（只有设备名和三种尺寸不需要它） |
| `wpctl` | `hypr_audio sources`（录 wav / mp3 / opus 只需 ffmpeg） |
| `upower` | `hypr_system battery.health`（设计容量、循环次数、速率）；缺它 `/sys` 的数字照常返回 |
| `xdg-open` | `hypr_exec open` |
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

所有套件全绿。没有一个用例是 mock 的：它们跑在真实合成器、真实 GTK / Qt 窗口和真实 Firefox 上。

| 套件 | 覆盖 |
| --- | --- |
| `node --test test/` | **685** 个单测（682 通过、2 跳过）：配置默认值、状态缓存、变更流、元素注册表、动作日志、BiDi 传输、mozLz4、DOM 选择器、按键表、Wayland 编码，以及摄像头 / 麦克风 / 输入设备的守卫 |
| `scripts/smoke.mjs` | **14** 项只读连通性检查 |
| `scripts/acceptance.mjs` | **49** 个真实 GTK / Qt 窗口场景，含安全拒绝 |
| `scripts/live-verify.mjs` | **41** 个严格场景，每个都从合成器重新读回 |
| `scripts/full-verify.mjs` | **42** 项逐工具检查，双向验证 |
| `scripts/browser-verify.mjs` | **22** 个页面桥场景，跑在自带的 fixture 上 |
| `scripts/reversible-verify.mjs` | **18** 个往返：每个 action 都从它自己的真值源读回 |
| `scripts/roundtrip-verify.mjs` | **11** 个完整「读→动→验」往返，跨四个通道 |
| `npm run verify:devices` | **148** 项：摄像头、麦克风、输入设备、类 USB 电池健康、剪贴板图像、录制、会话恢复 |
| `npm run verify:devices:guards` | **53** 项：参数与设备守卫（null 项、不可能的尺寸、`"null"`、负容量、被取消的调用）|
| `npm run verify:devices:stress` | **111** 项：每个设备 action 都走工具层，含并发、重复调用和描述符统计 |
| `hypr_send` | `files` `windows` `dry-run` (3) | Send files to a chat client the way a person does it by hand:put the file list on the clipboard through a GTK4 `Gdk.FileList` provider (what a file manager copy leaves; `wl-copy` is the fallback, and a client pastes that as words),focus the chat window, and press Ctrl+V into it.`action:"files"` does the whole path and reports which steps ran.`action:"windows"` lists the chat windows that are open, by class or title.`action:"dry-run"` names the steps and the window without touching anything.A file whose path is not here is refused BEFORE the clipboard changes.`paste_once:true` serves one paste and exits, so an empty clipboard after thepaste is the confirmation; the default keeps the selection, as a file manager does.Nothing here is typed into the field: a path typed as text is sent as a message. |

`scripts/*-verify.mjs` 里会改动桌面的脚本需要 `--yes`；不带就拒绝执行，不碰你的桌面。

## 架构

```
lib/core/      错误码、配置、状态缓存、变更流、元素注册表、动作日志、剪贴板、设备状态
lib/hypr/      S1 请求、S2 事件、实例发现、Lua 执行、状态读取、按键文本注入、崩溃恢复
lib/wayland/   虚拟指针协议
lib/a11y/      常驻 AT-SPI 桥（python）、会话、动作
lib/browser/   Firefox Remote Agent：BiDi 传输、页面会话、DOM 助手、sessionstore、启用
lib/safety/    危险动作与批量选择分类
lib/desktop/   领域能力：act、keys、shell、capture、look、overview、pixel
lib/tools/     38 个工具定义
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
