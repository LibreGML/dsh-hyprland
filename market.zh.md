# dsh-hyprland

**38 个工具，像坐在电脑前的人一样驱动 Hyprland**——不用快捷键就能读屏、按元素身份点击、注入真实的指针和
键盘输入、录屏、切换音频设备、驱动 Firefox 页面、**读整个 Firefox profile（当前标签页、表单历史、Cookie）**、
排列窗口、采样像素，并在点击之前拦住危险按钮。

作者：葛墨林 · 博客 https://libregml.github.io · 配置参考 https://github.com/LibreGML/ArchConfig

```bash
dsh plugin --profile web add dsh-hyprland
```

---

## 为什么有这个插件

截图 + “点 412,308” 是最慢的做法：模型要为一次编码、一次传输和一次视觉推理付费，最后还是在**猜**一个
布局一变就不对的坐标。这个插件用一次无障碍遍历（预热后约 0.3 s）同时回答**屏幕在说什么**和**哪个控件是哪个**，
并且按控件的**身份**点击，然后报告这一次点击**到底有没有生效**。

| | 截图循环 | 这个插件 |
| --- | --- | --- |
| 看一次的成本 | 0.3-2 s + 一次视觉推理 | **150-400 ms** |
| 点击目标 | 你猜的坐标 | **元素 id** |
| 点完之后 | 比较两张图 | **`expect` 返回 `verified`** |
| 没有树的时候（游戏、视频）| 还能用 | `hypr_look` / `hypr_pixel` |

---

## 看懂屏幕

- **`hypr_read`**——一次调用拿到**可见文本**（阅读顺序）、**可操作元素**（id / role / 名字 / 状态 / 矩形）
  和**表格**（表头 + 行）；Firefox 页面优先 DOM，原生窗口回退 AT-SPI。
- **`hypr_look`**——放大截图 + **带标签的网格**、光标、标记、矩形框和测量，并报告**图像像素 → 逻辑坐标**的映射。
- **`hypr_overview`**——所有可见窗口拼成**一张带标签的缩略图**。
- **`hypr_pixel`**——某点或某个矩形内**合成后的颜色**，一次最多 64 个点（含模糊和透明度）。
- **`hypr_capture`**——截图 + 精确的 `frame` 和 `scale`，把图像像素换算成点击坐标。

## 录屏，上限真的会停

- **`hypr_record`**——`mp4` / `mkv` / `webm`、录显示器或用逻辑坐标录区域、同时录音。
- **永远指明输出**：有两个显示器时 `wf-recorder` 会在 stdin 上问「录哪个」，看起来和正常录制一模一样——所以每次
  都显式命名输出，不会挂住。
- **`record.maxDurationMs` / `record.maxBytes`** 到点自动停，并**说明是哪个上限**触发的
  （`autoStopped` + `stopReason` + `stopLimit`），不会无人值守录一晚上。
- **编码器和容器不匹配在启动前就拒绝**，并列出它能用的编码器（`webm` + `libx264`）。
- **`stop` 用 ffprobe 读回文件**——编码、大小、帧率、时长——所以「录到了」是事实，不是指望。
- **实测**：webm + VP9、mkv + H.264、mp4 + H.264 都产出可播放文件（`ffmpeg -f null -` 解码零错误）；
  2.5 s 上限停在 2667 ms；400 KiB 上限停在 524336 bytes。

## 音频设备，任何 sink 或 source

- **`hypr_act`**——`audio-sinks` / `audio-sources` 列出每个设备的 **id / 名字 / 描述 / 音量 / 静音 /
  是否默认**，`audio-set-default` 切换输出或输入。
- **静音是三态**：`mute:true` 真的静音，`false` 真的取消静音——它不切换，所以对已静音的 sink 再 mute 不会变响。
- **音量夹在 0-100**，两个后端都一样，越过两端会报告被夹，而不是 `delta:+200` 从 53 % 走到 253 %。
- **选择器匹配到两个设备就是报错并列出候选**，绝不猜第一个。

## Firefox profile，直接从磁盘读

Firefox **不会**把这些交给页面——content context 里 `window.Places` 和 `ChromeUtils` 是 undefined，`about:`
页面也没法远程跳过去——所以只能读 profile 文件。每个数据库都**先复制再读**（Firefox 运行时锁着），而且全部**只读**。

- **`hypr_bookmarks`**——文件夹和数量、书签的文件夹路径和访问次数、按标题或 URL 搜索，`open` 还会返回
  `navigatedTo`：**重定向之后真实的 URL**（书签会跳转，旧 URL 会打不开）。
- **`hypr_history`**——访问记录最新在前（**微秒**时间戳）、`dedupe` 同一 URL 只留一条、`pages` 按访问次数或
  `frecency`（地址栏真实排序）排序、`since`/`until` 支持 `2h` 或 `2026-12-01`。
- **`hypr_firefox`**——**当前打开的标签页**（`mozLz4`，纯 JS 解压：8 字节 magic、4 字节大小、LZ4 raw
  block——`lz4` 命令行会拒绝它）、表单历史、`prefs.js`、站点权限、Cookie、扩展、网站图标、每站点缩放、
  证书覆盖。
- **`cookies` 默认不返回 value**，因为 value 是凭据；`includeValues:true` 是你明确的授权。
- **密码永远读不到**，因为 `logins.json` 是加密的。
- **一台真机实测**：3610 次访问 / 1705 个 URL、1244 条表单、368 条偏好、654 个 Cookie、35 个扩展、
  1263 个网站图标、7 条缩放、1 条证书覆盖。

## 驱动 Firefox 页面

- **`hypr_browser`**——走 WebDriver BiDi 的 25 个 action：`tree` 返回**真实 DOM 元素**、`text` / `find` /
  `tables`、`click` / `fill` / `type` / `key` / `select-option` / `check` / `scroll` / `hover` /
  `wait` / `evaluate`。
- **`fill` 用原生 setter 并读回值**，因为直接写 `input.value` 会让 React 和 Vue 的状态过期。
- **点击用 DOM 变化验证**，不是比较两张截图。
- **`prompt` 处理原生 `alert` / `confirm` / `prompt`**——Firefox 默认会把它们关掉，那等于悄悄取消了页面问的事。
- **命名键按 code point 发**（`Enter` = `\uE007`）；发名字会被 Firefox 拒绝。

## 动手

- **`hypr_input`**——通过真实的 Wayland 虚拟指针移动 / 点击 / 拖拽 / 滚动（命中测试、焦点和拖窗口全都生效）、
  键盘组合、中文输入、把光标停到屏幕角落。
- **`target` 按元素 id 点击**，会重新确认这个 id 还是同一个控件，**`expect` 返回 `verified`**——一次往返，
  而不是点击、截图、比较。
- **`modifiers:["SUPER"]` + `kind:"drag"`** 拖动浮动窗口，落点误差在 1 px 内。
- **`hypr_a11y`**——GTK / Qt / Firefox 的无障碍树，21 个 action，包括这个页面的内容到底有没有发布出来。

## 桌面本身

- **`hypr_snapshot`**——5 个 action：记住窗口在哪、和快照对比、再逐个窗口放回去；只重排**仍存在**的窗口，
  compositor 重不开已关闭的应用
- **`hypr_system`**——8 个 action：电池百分比与剩余时间、负载、内存与 swap、温度、磁盘、运行时长、
  最重进程，全部读 `/proc` 与 `/sys`，不装程序也不要权限；桌面没有电池就返回 `available:false` 和原因
- **`hypr_devtools`**——13 个 action：Firefox 的 DevTools 后端（自有协议，RDP 端口 6000）——
  `status`、`tabs`、`target`、`network`（每个请求的头、体、cookie、耗时、大小、缓存与 ServiceWorker
  状态、重定向、发起者与调用栈）、`request`、`har`（HAR 1.2）、`console`、`evaluate`（取回值，不只给
  resultID）、`cookies`（页面能读到的 cookie）、`replay`（重放已记录请求，可改方法/头/体，或在页面内
  带真实会话重放）、`clear`，以及用独立 profile 的 `start`/`stop`。后端没报的字段是 `null` 并列入
  `unavailable`，**不写 0**。
- **`hypr_dom`**——6 个 action：完整 DOM 与完整样式——`tree`（每个节点，含 shadow root，给出精确计数
  与是否截断）、`node`、`computed`（**全部** CSSOM 属性，不是挑出来的几个）、`styles`（每条匹配规则
  的来源文件与行号，以及哪条声明输给了哪条）、`sheets`、`query`（等同 `querySelectorAll`）。
  `request`（任意方法/头/体，重定向默认**不跟随**，因为登录成功的 302 就是证据；自动补
  `Content-Length`，因为 CGI 网关没有它会 500）、`brute`（用户与密码字典，内联/`@文件`/`{a,b}`/`{1..9}`
  展开，带并发、延迟与每秒上限，判定用状态、正则、与 baseline 的长度差、会话 cookie、Location、
  响应头；`failureStatus`/`failureRegex` 是否定规则，命中即判失败）、`login`（一次表单提交，保留
  会话 cookie 给下一次请求）。命中显示密码，未命中打码。
- **`hypr_state`**——显示器、工作区、窗口、焦点、设备、键位、层、子映射、光标、44 条动画（14 条被覆盖）、
  工作区规则、窗口装饰、全局快捷键；**读缓存按事件代数失效，不是按定时器**（实测：新窗口立刻出现，关掉的立刻消失）。
- **`hypr_window`**——29 个 action：聚焦、关闭、浮动、全屏（并读出状态）、置顶、伪平铺、居中、移动、调整大小、
  交换、分组（含组锁定）、层序、属性（**读和写**）、信号。
- **`hypr_workspace`**——聚焦、创建、重命名、移动窗口、交换显示器的工作区、特殊工作区。
- **`hypr_config`**——400+ 配置项、窗口 / 工作区 / 层 / 显示器规则、运行时键位；每次修改都可撤销，
  从不写 `~/.config/hypr`。
- **`hypr_keys`**——读**你自己的** Hyprland 配置、键位和用户脚本，并能跑其中一个键位。
- **`hypr_layout`**、**`hypr_monitor`**、**`hypr_bar`**、**`hypr_lock`**、**`hypr_tray`**、**`hypr_clipboard`**。

## 系统操作，不用快捷键

- **`hypr_act`**——54 个 action，每一个都实现在这台机器上**真有的后端**上（wpctl、pamixer、playerctl、
  brightnessctl、rfkill、swaync、awww）：音量、麦克风、媒体、亮度、键盘背光、飞行模式、触摸板、键盘布局、
  通知、免打扰、壁纸、取色、截图、启动器、缩放、锁屏、挂起、关机。
- **`capabilities`** 在 action 失败之前列出还缺哪些程序，而不是一句空泛的 `NOT_SUPPORTED`。
- **`history`** 是一份语义化的操作日志，**`undo`** 把本插件刚写的值放回去——服务器已经执行过的会说明无法撤销。
- **从不读你的快捷键**：400 多个 dispatcher 存在，而一个配置可以把它们全部重绑，所以 action 是从合成器本身读的。

## 诚实的边界

- **`snap` 在 Hyprland 0.57.2 上被静默忽略**——已有窗口、新窗口、`float` 加 `snap`、
  `hyprctl keyword windowrule` 四路都没让窗口动一下，所以 `hypr_window` **没有** snap action，而不是提供一个假装成功的。
- **只能列工作区规则**：`hyprctl` 对 `windowrules` 和 `layerrules` 都回 `unknown request`，而且规则加上去之后删不掉。
- **层表面点不了**：Wayland 的 layer surface 不是窗口。

## 安全

- **危险控件**（删除 / 移除 / 清空 / 重置 / 卸载 / 退出登录）**没有 `confirm:true` 就拒绝**，页面不会变。
- **多行表格的全选**默认拒绝。
- **退出 Hyprland、SIGKILL 窗口、清正在用的锁屏和电源操作**各自需要独立开关——五个默认全关。
- **每次运行时修改**都记进持久账本，重启后恢复；**从不写 `~/.config/hypr`**。


## 等待与兜底

- **`hypr_wait`**——9 个 action：等像素稳定（`settle`）、等窗口出现或消失、等层表面（`layer` / `layer-gone`）、
  等文本、等原生弹窗（`modal`）或等某个输入框读回某个值。**超时是答案**，不是错误
  （`settled:false` / `matched:false`）。
- **`hypr_events`**——`recent` 返回缓冲区里的合成器事件，`wait` 在匹配的瞬间返回（不轮询）并可附带一份新快照，
  `send` 把事件投给所有在监听的客户端。可按 class、标题、地址、工作区、显示器和负载正则过滤。
- **`hypr_app`**——`status` 报告这台机器**真的支持什么**（无障碍内容、浏览器桥、OCR、每个应用用的工具箱和它
  需要的准确环境）；`relaunch` 用那个环境重启应用，加 `a11y:true` 会补上 Electron / Gecko 暴露树需要的开关；
  `probe-webview` 报告 WebKit 检查器**有没有回答**，而不只是端口开没开。
- **`hypr_exec`**——`run` 通过合成器启动（窗口规则会生效），或直接用 `argv` 并返回 pid；`notify` 弹一条通知；
  还有其它工具都覆盖不到的合成器开关：屏幕尺寸或缩放变了之后的 `force_renderer_reload`、`force_idle`，以及
  某个卡住的客户端占着输入抓取时的 `release_input_capture`。
- **`hypr_lua`**——在 Hyprland **自己的持久状态**里（和你的配置同一个状态）跑一段 Lua 函数体，所以每个 `hl.*`
  API 都能用。这是类型化工具覆盖不到时的兜底。
- **`hypr_help`**——内置参考：坐标模型、dispatcher 表、窗口 / 工作区规则、事件名、每种布局的消息词汇。
- **`hypr_http`**——3 个 action：Send HTTP to a target that is not a browser page, and run a credential list against it.
- **`hypr_audio`**——2 个 action：Record from the microphone.
- **`hypr_camera`**——6 个 action：Drive the camera: "list" shows every video device, "info" shows the formats and sizes one device answers, "controls" shows the writable settings (brightness, contrast, white balance), "photo" takes one image, "record" records a bounded video, and "burst" takes several images at an interval.
- **`hypr_send`**——3 个 action：Send files to a chat client the way a person does it by hand:put the file list on the clipboard (`text/uri-list`, what a file manager copy leaves),focus the chat window, and press Ctrl+V into it.`action:"files"` does the whole path and reports which steps ran.`action:"windows"` lists the chat windows that are open, by class or title.`action:"dry-run"` names the steps and the window without touching anything.A file whose path is not here is refused BEFORE the clipboard changes.`paste_once:true` serves one paste and exits, so an empty clipboard after thepaste is the confirmation; the default keeps the selection, as a file manager does.Nothing here is typed into the field: a path typed as text is sent as a message.\n
  **遇到不熟的 dispatcher 先问它，不要猜。**

## 环境要求

Hyprland 0.40 或更新、Wayland 会话、截图需要 `grim`、无障碍需要 `python3` 和 `gi.repository.Atspi`、
录屏需要 `wf-recorder`。缺哪个程序由 `hypr_act { action: "capabilities" }` 说明。

## 更多

- 模块索引：[docs/modules.md](docs/modules.md)
- 工具参考：[docs/tools.md](docs/tools.md)
- 开发者指南：[docs/developers.md](docs/developers.md)
- 错误参考：[docs/errors.md](docs/errors.md)

## 许可证

GPL-3.0-only
