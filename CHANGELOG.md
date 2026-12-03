# 变更记录

本项目遵循语义化版本：`major` 改配置键名、参数语义或 `dsh.bundle`；`minor` 加工具或 action；`patch` 只修 bug。

## 0.4.0

这一版把「能看」变成「能录、能听、能真的操作网页」。三个全新的能力面，加上 30 多个实测确认的 bug 修复。

### 新增：屏幕录制 `hypr_record`

27 个工具里第一个会**留下东西**的工具。`start` 开始录，`stop` 结束并读回文件，`status` 查正在录的那个。

- **三种容器真实录制**：`mp4` / `mkv` / `webm`，实测 webm + VP9、mkv + H.264、mp4 + H.264 都产出可播放文件（`ffmpeg -f null -` 解码零错误）。
- **编码器与容器匹配校验**：`webm` + `libx264` 在启动前就报 `INVALID_ARGUMENT` 并列出可用编码器，而不是等 muxer 报一句既不说编码器也不说容器的错。
- **录显示器或区域**：`target:monitor` 用 `-o` 指定输出；`target:region` 用 `-g 'x,y WxH'` 按逻辑坐标录制（实测 400×300 逻辑 → 500×374 物理）。
- **永远指定输出**：有两个显示器时 `wf-recorder` 会在 stdin 上问「录哪个」并等一个数字，看起来和正常录制一模一样。每次录制都显式命名输出。
- **自动停止**：`record.maxDurationMs` 到点停、`record.maxBytes` 超限停，都实测（2.5 s 上限 → 2667 ms / 785 KB；400 KiB 上限 → 524336 bytes）。停止后 `status` 报 `autoStopped` + `stopReason` + `stopLimit`，不再只剩一句「没在录」。
- **SIGINT 优雅停止**：实测 33 ms 停下、退出码 0、文件完整；超时升级 SIGTERM → SIGKILL 并明说文件可能不完整。
- **音频同录**：`audio:true` 加 `-a`，实测 h264 + aac 2ch；`audioDevice` 不配 `audio` 直接报错，而不是静默录出无声视频。
- **毫秒级文件名**：同一秒内两次录制不再互相覆盖（`recording-20261203-214022-379.mp4`）。
- **启动校验不靠猜**：`wf-recorder` 拒绝无效输出要 349 ms，固定等 300 ms 会误报「已开始」。现在等「退出或开始写文件」，2 s 上限。

### 新增：音频设备管理

以前只能碰 `@DEFAULT_AUDIO_SINK@`。现在能列出、切换、按设备调音量。

- **`hypr_act` 三个新 action**：`audio-sinks`、`audio-sources`、`audio-set-default`。
- **双后端**：`wpctl` 优先，`pactl` 兜底。pactl 后端能正确识别默认设备（之前硬编码 `false`，所有设备都显示「非默认」）。
- **设备选择器六条规则**：id → 精确 name → 精确 description → 大小写不敏感子串；多命中**报错并列出候选**，零命中报错并列出可用设备。从不猜第一个。
- **凡是音量/麦克风 action 都接受 `device`**：`volume-status`、`volume-set`、`volume-up/down/mute/unmute/toggle`、`mic-*` 都能指定设备。
- **静音是三态，且幂等**：`volume-mute` 静音、`volume-unmute` 取消静音、`volume-toggle` 显式翻转。实测两次 `volume-mute` 仍是静音（旧实现用 `toggle`，第二次反而把声音打开）。`mic-unmute` 同理。
- **相对音量一定落在 0-100%**：`delta:+200` 从 53% 曾走到 253%；`percent:150` 却被夹到 100%。现在两条路径都先算目标再夹（实测 ±500 都停在 0/100）。

### 新增：网页 DOM 真的能读能操作

`hypr_browser` 的 25 个 action 全部实测通过（见 `scripts/browser-dom-verify.mjs`，32 项断言）。

- **`tree` 返回 DOM 元素**：以前它调 `browsingContext.getTree`，返回的是标签页和 iframe 列表 —— 和 `tabs` 一模一样，**一个元素都没有**。现在走真正的 DOM 遍历，返回带 `role`/`name`/`rect`/`id` 的元素，并支持按 `role` 和文本过滤。
- **`key` 用码点**：`Enter` 曾被当成五个字面字符，Firefox 直接拒绝整个动作（100% 失败）。现在 `Enter`=`\uE007`、`Tab`=`\uE004`、`Escape`=`\uE00C`、方向键、F1–F12、修饰键全部映射。
- **`hover` 真的悬停**：以前传 `-1` 给 `click()`，`-1` 不是合法索引，**必然** `STALE_ELEMENT`。现在有独立 `hover()`，只发 `pointerMove` 不按键。
- **`prompt` 能处理原生对话框**：`session.new` 的空 capabilities 让 Firefox 用默认 `dismiss` **自动关掉每个对话框**，`handleUserPrompt` 无对话框可处理（100% `BROWSER_FAILED`）。现在 `unhandledPromptBehavior: {default:ignore}`，对话框留到调用者决定。
- **拒绝就是拒绝**：`accept:false` 以前省略字段，Firefox 用自己的默认值，`confirm()` 返回 **yes**。现在显式发 `accept:false`，实测页面显示「确认:no」。
- **`detach` 真正结束会话**：以前 `void detach()` 不等，进程退出时 `session.end` 没发出去，下次 attach 必然 `BROWSER_BUSY`（只能重启 Firefox，还会丢所有标签页）。现在 `dispose()` 是 async 并 await，实测下一个进程直接 attach 成功。
- **`detach` 的死代码**：`return` 后面的 `this.#context = null` 永远不执行，已提前。

### 新增：WebKitGTK 网页可达性探测

`hypr_app { action:probe-webview }` 诚实回答「WebKitGTK 的 DOM 能不能读」：

- **没监听** → `listening:false` + `ECONNREFUSED` + 3 条补救措施 + `WEBKIT_INSPECTOR_SERVER` 提示。
- **只是接受 TCP** → `listening:true` 但 **`domReachable:false`** —— 绝不把「端口通」谎报成「DOM 可读」。
- **真的回话** → `domReachable:true` + 真实 `handshake`。

### 新增：依赖缺失时一定能照做

`lib/core/dependency.js` 统一登记 25 个外部程序，每条都给「缺什么 + 什么功能失效 + 精确安装命令 + 替代方案」。

- 缺 `grim` / `wf-recorder` / `wl-paste` 报 **`NOT_SUPPORTED`** 并带 `sudo pacman -S …`，而不是 `CAPTURE_FAILED`（像屏幕拒绝截图）或空剪贴板（像剪贴板真的为空）。
- `hypr_act { action:capabilities }` 新增 `missing` 与 `installHint`，一次查清该装什么。

### 修复

- **a11y 的 tree 缓存从未命中**：`TTL` 只有 200 ms，比插件自己的 `service.init()` 还短。提到 3 s 并把缓存检查提到任何探针之前，实测缓存命中 **393 ms → 1 ms**。
- **`runGrim` 失败时泄漏管道**：spawn 失败不关 stdio，两个 socket 让进程挂死，测试跑完不退出。
- **perf 测试被残留 OBS 干扰**：单实例锁让新 OBS 直接退出，读到的是旧的最小化窗口；`killObs()` 现在等进程真正退出。
- **`record.maxDurationMs` / `maxBytes` / `recordWarnMs` 曾是假功能**：配置被读取和校验，但**没有任何代码用它们**，文档承诺的「自动停止」并不存在。
- **`recordingStatus` 缺 `monitor`**：指定非聚焦显示器时无法确认录的是哪一个。
- **`splitValues` 把注释当值**：`gen-docs` 因此不幂等，把注释渲染成 `volume-status / volume-up / …` 这种垃圾。
- 文档「用途」句随代码刷新：`hypr_record` 写明自动停止、`hypr_browser` 写明 tree 返回元素与 prompt、`hypr_act` 写明按设备与静音三态、`hypr_app` 写明「是否真的回答」。
- 清理 `docs/tools.md` 里 6 行历史垃圾。

### 计数

- 工具 **26 → 27**，`hypr_act` action **48 → 54**，测试 **266 → 311**，文档测试 **13**。
