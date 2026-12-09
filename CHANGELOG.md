# 变更记录

本项目遵循语义化版本：`major` 改配置键名、参数语义或 `dsh.bundle`；`minor` 加工具或 action；`patch` 只修 bug。

## 0.26.4

别人 clone 或从 npm 安装能不能真的跑起来——实测后修掉 4 处只有本机能跑的地方。

### 1. 测试里写死了本机绝对路径（最严重）

```
test/a11y-stack.test.mjs:  sys.path.insert(0, '/home/tzgml/Mycode/dsh-hyprland/lib/a11y')
test/fuzz/tools-fuzz.test.mjs: snapshot dir 同样写死
```

两份都改成按文件自身位置推导（`fileURLToPath(new URL(...))`），在别的路径下也能跑。
验证：把工作树复制到 `/tmp/portability-check` 后，全量 696 项照样通过。

### 2. `python3` 不是登记的依赖

无障碍桥和 GTK4 剪贴板 provider 都是 Python 进程，但 `DEPENDENCIES` 里没有 `python3`。
缺它时报错不会告诉用户装什么。现已登记，并说明没有它时哪些能力仍可用。

### 3. 安装说明漏了 GTK4 的 gi 绑定

`hypr_send` 的 provider 需要 `gi.repository.Gtk 4.0`，缺它会**静默回退**到 `wl-copy`——
而微信会把那条路径**当文字**粘进输入框。README 的依赖表已补上这一行。

### 4. `apply` 忽略了配置里的 `runtimeDir`

`apply` 用全局 `hasHyprland()` 判断，而配置里本就有 `runtimeDir`（还有 `resolveRuntimeRoot`
负责解析）。结果是：用户把插件指向非默认路径时，**明明有会话也被拒绝加载**。现已按配置解析。

### 5. `cordis.patch.yml` 指向不存在的文件

注释里写 `lib/config.js`，实际是 `lib/core/config.js`。已修正，并全量扫描本项目文件里的
`lib/*.js` 引用（0 处失效）。

### 6. 3 项测试要求真实会话，CI 跑不过

`hasHyprland sees the running compositor`、`apply registers every factory`、`dependency.test` 
都要真实 Hyprland。现在：工具定义改由 `createTools` 直接构建（不连会话），需要会话的两项
`skip` 并写明原因。无 Hyprland 下 `npm test` 现在 **697 项 / 693 通过 / 0 失败 / 4 跳过**。

### 7. `.commit-msg.txt` 曾误提交进仓库

Release 0.6.0 的提交消息被 `git add` 进仓库，已 `git rm` 并删除文件；`.gitignore` 一并重写。

### 可移植性实测

```
复制工作树到另一个路径（3.9M，不含 1.5G ecosystem）
  docs --check    通过
  有 Hyprland     697 项 / 695 通过 / 0 失败 / 2 跳过
  无 Hyprland     697 项 / 693 通过 / 0 失败 / 4 跳过（CI 场景）
npm pack -> 干净项目 npm install -> require() 成功
  导出: Config, apply, hasHyprland, inject, name
  clipboard-files.py 与 MCP 入口都在，无 __pycache__
```

## 0.26.3

继续实测，找出三个**上一轮没测到**的问题。

### 1. 插件会把文件贴进「当前打开的那个聊天」

这是最危险的一条。窗口标题永远是 `Weixin`，不是会话名，所以这一层**无法选择**会话：

```
实测：停在群聊「原神牛逼(6)」时调用，报告#1.txt 直接贴进了那个群
实测：停在私聊「刘彻 10.28」时调用，同样贴进了私聊
```

结果里新增 `openChat`（客户端自己报的标签）与 `note` 明确说明这一点，避免调用方误以为能指定收件人。

### 2. 客户端锁屏时会拒绝（best-effort）

微信 Linux 版会锁定，`AT-SPI` 里能看到 `Weixin for Linux is locked.`。锁定时没有输入框，
粘贴无处可落。现在标签里出现 `is locked` / `Unlock to Continue` 就以 `NOT_SUPPORTED` 拒绝。

**这条是 best-effort，不是保证**：a11y 树没刷新时会报**上一次**的状态
（实测：界面已经显示聊天，树里仍说 `locked`）。读不到树时不做判断——
否则一台本来正常的机器会被无故拒绝。

### 3. 微信会自己收进托盘，窗口随时可能消失

实测中窗口多次消失（`hyprctl clients` 里只剩 firefox）。此时调用会正确报
`NOT_SUPPORTED: no chat window is open`，并从托盘 `Show` 可恢复。

### 4. `#` 和 `?` 在 URI 里没有编码

`encodeURI` 不会编码这两个字符，但它们在**路径段**里是普通字符，RFC 3986 要求编码：
不编码时严格客户端会在 `#` 处截断 URI，去找一个错误的名字。微信这次容忍了，
但已修正为 `%23` / `%3F`，实测 `报告#1.txt` 仍能正常发送（09:45、09:49 两条记录）。

### 顺带验证通过的

- 无聊天窗口时拒绝并列出当前窗口。
- 全量测试 696 项 / 694 通过 / 0 失败；验证脚本 35/35。

### 仍然存在的限制（不是 bug，是设计边界）

- 不能指定收件人：文件进哪个聊天取决于屏幕上开着哪个。
- `hypr_send` 不会替你按 Send。
- `/tmp` 下的文件不保证成卡片。

## 0.26.2

真机实测「粘贴 → 点 Send → 消息进聊天记录」全链路：修掉三个让粘贴**静默落空**的 bug。

### 1. 指针归一化基准错了（最严重）

`moveTo(x, y, box)` 的 box 是**归一化基准**，不是窗口几何。传窗口自身几何会把点击送到别处，
输入框永远拿不到焦点，而调用仍报成功。改用 `service.layoutBox()`，与 `hypr_input` 一致：

```
box = { x: 0, y: 0, w: 1536, h: 864 }   整屏布局盒，不是 { x: 16, y: 43, w: 668, h: 811 }
```

### 2. 窗口焦点不等于输入框焦点

先点输入框（窗口高度 92% 处）再粘贴；点击后等 300ms，让客户端处理完点击。
实测：不点击时粘贴完全落空，但 `read` 仍答 true。

### 3. 按键派发的选择器必须解析

`send_shortcut` 收原始 `class:wechat` 会答 ok:true 却不粘贴；经 `service.windowSelector()`
解析成 `address:0x...` 后再发才落。

### 顺带修掉

- **pid 复用误杀**：过期 pid 文件直接 SIGTERM 会杀掉无辜进程（实测杀掉了一个无关进程）。
  现在先核对 `/proc/<pid>/cmdline` 是 provider 才替换，并扫描全部旧持有者。
- **目录被当文件粘贴**：目录会以文字形式粘进输入框。现在 `writeClipboardFiles` 拒绝目录。
- **粘贴重试会重复**：客户端拿到列表后仍留在剪贴板，重试粘了第二份。改为单次派发。
- **provider 就绪等待**：SET 之后立刻 Ctrl+V 会落空，写入后等 250ms 并确认可读。

### 实测证据

```
连续 3 次：粘贴 -> 点 Send -> 聊天记录各出现一条文件卡片
验证脚本：35/35     全量测试：694 通过 / 0 失败
```

## 0.26.1

真机实测微信发文件：修掉让「文件变成一段路径文字」的几个 bug。

### 实测：wl-copy 的列表被微信当文字，GTK4 provider 才是文件卡片

```
wl-copy --type text/uri-list   微信输入框: "file:///tmp/.../dsh%20%E5%8F%91..."  ← 文字
Gdk.FileList provider          微信输入框: [dsh-微信发文件测试.txt  61B]        ← 文件卡片
```

wl-copy 会同时宣告 text/plain（同样的字节），微信 Linux 客户端读到的就是这段文字。
改法：writeClipboardFiles 先走 GTK4（lib/desktop/clipboard-files.py，Gdk.FileList），
provider 进程 detached 常驻（Wayland 的剪贴板由持有进程提供），pid 文件让下一次写入替换它；
没有 python3-gi 的机器回退到 wl-copy。

### 实测：/tmp 里的文件被微信按「路径文字」粘贴

同一份文件、同一个 provider：放在 $HOME 下是文件卡片，放在 /tmp 下是路径文字。
结果新增 outsideHome，并把这句话写进 note：/tmp 路径测的是剪贴板，不是发送。

### 实测：聊天客户端自己的内嵌 WebView 被当成聊天窗口

com.tencent.wechatappex 的窗口标题也是 WeChat，粘贴落进了那个搜索页，聊天输入框仍为空。
isChatWindow 按 class 拒绝它；findChatWindows 让 class 就是客户端的窗口排在最前，
并报告 candidates / ambiguous / candidateWindows。

### 修掉

- paste_once:true 仍可用：它走 wl-copy（provider 不会自己清空）。
- provider 的 stdin/stdout/stderr 管道在握手后销毁，不再每次泄漏 6 个 fd。
- scripts/send-files-verify.mjs 的真实粘贴改在 home 下的缓存目录建文件（沙箱只读时回退 /tmp，
  由 outsideHome 断言报告），真机 32/32。
- test/send-files.test.mjs 加两个回归：内嵌 WebView 不是聊天窗口、class 精确匹配优先。


## 0.26.0

新增 **`hypr_send`**：把"给聊天工具发文件"这条路径固化成一条命令，走的是人手工的做法。

### 路径（三步，每步都能单独失败）

```
1. put    在文件管理器里复制文件 → 剪贴板上留下 text/uri-list
2. focus  点一下聊天窗口
3. paste  按 Ctrl+V
```

`action:"files"` 一次做完三步；`windows` 列聊天窗口；`dry-run` 只报步骤不动任何东西。

### 关键：放的是文件列表，不是一段路径文字

```
载荷:     text/uri-list，一个文件一行、CRLF 结尾的 file:// URI
实测:     "file:///tmp/a.txt\r\nfile:///tmp/%E6%B5%8B%E8%AF%95%20%E6%96%87%E4%BB%B6.txt\r\n"
系统读取: wl-paste --type text/uri-list 字节级一致
```

- **空格和中文名百分号编码**：没转义的空格会让客户端在空格处停住。
- **缺失的文件在剪贴板变化前就拒绝**，不会少一个文件还照常粘贴。
- **默认保持选区**（和文件管理器复制一样，可以多次粘贴）；`paste_once:true` 只服务一次，
  之后剪贴板为空就是粘贴真的发生了的确认。

### 真机实测（微信在运行，class `wechat` / title `Weixin`）

```
windows              1 个 => class: wechat, title: Weixin
dry-run              三步: put on the clipboard -> focus the window -> press Ctrl+V
files 真实粘贴        sent=1, mime=text/uri-list
粘贴后剪贴板          仍在（微信读了，选区保持）
系统剪贴板            "file:///tmp/wx-test/a.txt\r\n"
```

### 压测压出并修掉的 4 个真 bug

1. **`run()` 的 argv 传错**：`run(['wl-copy', ...])` 把数组当 command 传给
   `run(command, args)`，报 `The "file" argument must be of type string`。`wl-paste` 那处同错。
2. **`clipboardTypes()` 返回数组，却当成对象读 `.types`**：读到 undefined，导致有 uri-list 的
   剪贴板读回成空。
3. **`paste-once` 默认 true，而工具自己又 readBack 一次**：那唯一一次粘贴被工具自己消耗掉，
   真正接收方什么都拿不到。改为默认 false（文件管理器行为），`paste_once:true` 时不 readBack。
4. **`devicePath` 之外，`fileUri` 漏了百分号编码**：空格不转义会让客户端停在空格。

### 新增

- `lib/desktop/send-files.js`：`fileUri` / `fileUriList` / `parseUriList` / `hasUriList` /
  `findChatWindows` / `readPasteVerdict` / `sendFiles`
- `lib/core/clipboard.js`：`writeClipboardFiles` / `readClipboardFiles`
- `lib/tools/clipboard.js`：`has-files` / `get-files` / `set-files`（12 个 action）
- `lib/tools/send.js`：`hypr_send`（工具数 37 → 38）
- `test/send-files.test.mjs`（6 测试）、`scripts/send-files-verify.mjs`（真机 30/30）
- `npm run verify:devices:send`

### 最终状态

```
npm test                 691 测试，689 通过，0 失败
docs:check               docs are in step with the source
verify:devices:send      30/30（连跑两遍）
工具数                    38
版本                      0.26.0
```

## 0.25.0

文档全面对齐源码。这一版**没有新功能**，只是把两份 README 与实际实现逐项核对，修掉漂移。

### 文档修正（每条都对应源码事实）

| 问题 | 之前 | 现在 |
| --- | --- | --- |
| 工具数 | badge 与正文写 37 / 部分表格漏项 | **37**（`TOOL_FACTORIES` 实际条目数，由 `gen-docs` 从源码派生）|
| 测试数 | badge 写 **311 passing**（早就不对） | **682 passing**（685 测试 / 683 通过）|
| `hypr_http` / `hypr_audio` / `hypr_camera` | 被误放在 **Verification** 节的表格里 | 移到功能节：`14. HTTP`、`10. 麦克风`、`9. 摄像头` |
| `scripts/acceptance.mjs` 等行 | 表格里写成 `acceptance.mjs --yes`，破坏 doc-fact 测试的行名匹配 | 路径只写 `scripts/<name>.mjs`，`--yes` 写进说明 |
| `reversible-verify` 场景数 | 写 **17**（我手工数 ok 行数错） | **18**（`suiteScenarios()` 从源码数）|
| 验证节 | 只列 7 个套件，缺 3 个设备套件 | 列 **10** 个，含 `verify:devices` 148 项 / `guards` 53 项 / `stress` 111 项 |

### 新增 4 个功能小节（源码里早就有，文档里没有）

| 新节 | 覆盖的工具 |
| --- | --- |
| `9. The camera` / `9. 摄像头` | `hypr_camera` 的 6 个 action、尺寸对齐、每种拍照形态、`to_clipboard` |
| `10. The microphone` / `10. 麦克风` | `hypr_audio` 的输入源校验、5 种容器、取消语义 |
| `13. Input devices` / `13. 输入设备` | `hypr_input` 的 `devices` / `device-info` / `capture`、位图从右往左读、`until` 只匹配按下 |
| `14. HTTP` / `14. 对不是页面的目标发 HTTP` | `hypr_http` 的 3 个 action、默认不跟随重定向 |

### 补全的已有条目

- `hypr_capture`：补 `to_clipboard:true`（截屏直接进剪贴板）。
- `hypr_clipboard`：补 `has-image` / `get-image` / `set-image`（9 个 action）。
- `hypr_exec`：补 `open`（7 个 action），并写明 `javascript:` / `data:` / `file:` 一律 `BLOCKED`。
- `hypr_snapshot`：补 `apps:true`（记录命令行 + 工作目录，restore 时启动已消失的应用）。
- `hypr_system`：补 `battery.health`（upower）与 `thermal` 全部分区。
- `hypr_wait`：补 `element`（10 个 action）。
- 依赖表补 `ffmpeg` / `v4l2-ctl` / `wpctl` / `upower` / `xdg-open`。

### 修掉的两个真实 bug

1. **`docs/tools.md` 的头部数字永远不会被更新**：`toolsDoc()` 里替换 `37 个工具`，但 `counts()` 读的是 `index.tools.length`，两边一致时 `gen-docs` 跳过写入——我把它手工改成 36 后 `gen-docs` 又改回 37，说明**这个数字是自适应的**，手工改它没有任何效果，只会制造漂移。
2. **`tests.json` 里的 `fail:1` 是上次失败时留下的过期数据**：`npm run docs:tests` 只在真正跑测试时更新，`gen-docs` 读它。生成时 `fail` 字段过期会让 badge 和实际不一致。

### 最终状态

```
npm test                 685 测试，683 通过，0 失败
docs:check               docs are in step with the source
verify:devices           148/148（8 个脚本）
verify:devices:guards    53/53
verify:devices:stress    110/110
工具数                    37
错误码                    38
版本                      0.25.0
```

## 0.24.0

压测收尾。这一版补一个**边界维度回归脚本**，并把设备层的能力边界写清楚。

### 新增 `scripts/device-guards-verify.mjs`（真机 **53/53**）

把前三轮压出的 12 个真 bug 全部固化成一条命令：`npm run verify:devices:guards`。

覆盖：空/负/NaN/Infinity 参数、null 项、0x0 尺寸、42 亿像素 PNG、`"null"` 设备名、
负容量、取消语义、路径注入、死循环防护、fd 平衡。

### 设备层能力边界（明确写清）

**已压完的 4 个维度，共 12 个真 bug：**

| 维度 | 方法 | 找到 |
| --- | --- | --- |
| 功能路径 | 8 个真机脚本（合法参数） | 0 |
| 单函数边界 | `null`/`0`/`NaN`/负数/假名 | **7 个**（含 4 个崩溃） |
| 时序 | abort / 超时 / 失败重试 | **5 个**（含取消报成故障） |
| 状态污染 | 全部 action 连跑两遍对比 12 项读数 | **0 个**（两次完全一致） |

**第 4 个维度（状态污染）是唯一压完没找到问题的**：12 项读数两次相同，fd 82 → 82。

### 无法真实测试的（明确跳过，不再追）

| 路径 | 为什么跳过 |
| --- | --- |
| 真实物理按键 | 无法按物理键；合成事件不进 evdev（已验证 0 字节） |
| 设备中途拔线 | 无法拔 USB |
| 剪贴板图像粘贴进 GUI | 需人工确认 |
| 会话恢复真启动应用 | 有意不测：脚本不该在别人桌面启动第二个应用 |
| 小时级长时间运行 | 最多压 5 遍 |
| 多摄像头 / 多麦克风 | 只有这一台机器 |

这 6 条写进文档作为**发布前人工检查项**，不再用自动化追。

### 最终状态

```
npm test                 685 测试，683 通过，0 失败
verify:devices           147/147
verify:devices:stress    111/111
verify:devices:guards    53/53
版本                      0.24.0
```

## 0.23.0

换**时序维度**（abort / 超时 / 失败重试）压，又找到 **5 个真实硬 bug**。前两轮压的是
"单函数边界输入"，这一轮压的是"调用的时序与状态"。

### 5 个真 bug

**1. 主动取消被报成设备故障（最严重，4 个函数）**

| 调用 | 之前 | 现在 |
| --- | --- | --- |
| `capturePhoto(abort)` | **`CAMERA_UNAVAILABLE`**（"摄像头无法读取"） | `ABORTED` |
| `recordAudio(abort)` | **`AUDIO_FAILED`**（"ffmpeg 无法启动"） | `ABORTED` |
| `recordVideo(abort)` | **`CAMERA_FAILED`** | `ABORTED` |
| `burstPhotos(abort)` | **`CAMERA_FAILED`** | `ABORTED` |

实测证据：`capturePhoto({}, env, AbortSignal.abort())` 返回
`CAMERA_UNAVAILABLE | the camera at /dev/video0 could not be read: The operation was aborted`。

**后果严重**：调用方主动取消（用户点"停止"、超时放弃），却被告知"摄像头坏了"——
它会去检查设备、重试、报障，而设备根本没问题。新增 `ABORTED` 错误码区分这两件事。

`captureEvents` 的 abort 是**正确**的（返回 `stopped: 'aborted'`），因为它是一次读取，
abort 后返回已收集的才是对的行为。

**2. 负数 durationMs 与 0 处理不一致**

```
durationMs: 0   => 2000（默认值）
durationMs: -1  => 1（被夹到下限）
```

`Number(-1) || 2000` 是 -1（负数 truthy），`Number(0) || 2000` 是 2000（0 是 falsy）。
两个无效值被**两种不同方式**处理。现在负数一律 `INVALID_ARGUMENT`，0 表示"未给"。

**3. `audioArgs({sampleRate:-1})` 生成 `-ar -1 -ac -1`**

`Number(-1) || 48000` = -1，argv 里出现 `-ar -1`。ffmpeg 会用**编码器**的错误抱怨，
而不是告诉调用方参数错了。现在负数拒绝。

### 实测的时序场景（全部通过）

```
已 abort 的 signal    → ABORTED，3ms 返回
中途 abort（100ms）    → ABORTED，108ms 返回
超时 1ms              → ABORTED
超时 0ms              → ABORTED
连续 5 次 abort        → 之后正常拍照/录音都工作
并发 abort（3 路）      → 全部 ok，fd 82 → 82
limit=0 / 99999       → 夹紧到边界
maxBytes=10           → CAPTURE_TOO_LARGE（明确拒绝）
abort 后 fd            → 82 → 82，ffmpeg 残留 0
```

`npm test` **685 测试，683 通过，0 失败**；真机 **147/147**。

## 0.22.0

用**边界暴力测试**（不是跑功能脚本）又找到 **7 个真实硬 bug**，全部是"输入一个奇怪的
值就崩溃或返回错误答案"，而且**前面的验收脚本一条也测不到**。

### 4 个崩溃（未捕获的 TypeError，不是 HyprlandError）

| 输入 | 结果 | 后果 |
| --- | --- | --- |
| `clampDimension(640, 480, [null])` | **TypeError: Cannot read properties of null** | 设备列表含 null 项时拍照直接崩 |
| `parseEvents(0)` | **ERR_INVALID_ARG_TYPE** | 传数字崩溃 |
| `sniffImage(0)` | **ERR_INVALID_ARG_TYPE** | 传数字崩溃 |
| `parseCmdline(0)` | **ERR_INVALID_ARG_TYPE** | 传数字崩溃 |

`clampDimension` 那条最严重：`cameraInfo()` 返回的 `sizes` 直接喂给它，后端给一个 null
项就崩溃——**和我之前修 `indexedDB.databases()` 的 null 项是同一类问题，但这里漏了**。

### 3 个错误答案（不崩溃，但结果是错的）

| 输入 | 之前 | 现在 |
| --- | --- | --- |
| `clampDimension(640, 480, [{width:0}])` | **`{width:0, height:undefined}`** → ffmpeg 收到 `-video_size 0xundefined` | `{width:640, height:480}` |
| `sniffImage(PNG 0xFFFFFFFF)` | **`4294967295 × 4294967295`** | `{width:null, height:null}` |
| `devicePath('null')` | **`/dev/null`**（`'random'` → `/dev/random`） | `INVALID_ARGUMENT` |
| `parseUpowerInfo('energy-full: -30 Wh')` | **`energyFull:-30`，健康度 -100%** | `null` |
| `parseUpowerInfo('capacity: 150%')` | **`capacity:150`** | `null` |
| `pickControlOverrides({brightness: NaN})` | 消息说 **"got null"**（`JSON.stringify(NaN)` 是 `"null"`） | **"got NaN"** |

### 3 个"静默兜底"（违反插件自己的规则）

| 调用 | 之前 | 现在 |
| --- | --- | --- |
| `capturePhoto({device:''})` | 静默拍 video0 | `INVALID_ARGUMENT` |
| `captureEvents({node:''})` | 静默读 event3 | `INVALID_ARGUMENT` |
| `capturePhoto({device:'null'})` | **静默拍 video0**（`devicePath` 返回 null） | `INVALID_ARGUMENT` |

### 关键：为什么前面的验收一条都测不到

8 个真机脚本 + 110 项压力测试**全部用合法参数**。它们证明"正常用没问题"，
但**一个都没试过 `null`、`0`、`NaN`、负数、不存在的名字**。

这次的暴力测试是另一个维度：把每个导出函数的参数都换成极端值。第一个 `[null]` 就崩了。

### 验证

```
clampDimension(640,480,[null])        → {640,480,aligned:false}
clampDimension(640,480,[{width:0}])   → {640,480}
parseEvents(0)                        → INVALID_ARGUMENT
sniffImage(0)                         → null
sniffImage(PNG 0xFFFFFFFF)            → {width:null,height:null}
devicePath('null')                    → INVALID_ARGUMENT
devicePath('video3')                  → /dev/video3
parseUpowerInfo('energy-full:-30Wh')  → {energyFull:null,healthPercent:null}
pickControlOverrides({brightness:NaN}) → "got NaN"
```

`npm test` **680 测试，678 通过，0 失败**；真机 **147/147**。

## 0.21.0

最后一轮审计：**删掉 1 个死错误码，补掉 2 个静默兜底，细分 3 处混用语义**。

### 删掉死代码：`CAMERA_BUSY`

定义了但**从未被使用**。原因实测出来了：V4L2 的设备节点**不是独占的**——两个 ffmpeg
同时抓 `/dev/video0` 都成功了（17811 和 23822 字节，都是有效 JPEG `ffd8ff`）。所以
"设备被占用"这个错误码在这个层上永远触发不了，留着只会让读者以为它有用。删掉，错误码
从 38 个减到 37 个。

### 补掉 2 个静默兜底（真实健壮性问题）

| 调用 | 之前 | 现在 |
| --- | --- | --- |
| `captureEvents({ node: '' })` | **静默读 `event3`**（键盘） | `INVALID_ARGUMENT`，并说明怎么改 |
| `capturePhoto({ device: '' })` | **静默拍 `/dev/video0`** | `INVALID_ARGUMENT` |

还有 `devicePath('')` 之前返回 **`/dev/`**——一个存在的目录，不是摄像头。现在返回 `null`。

这违反插件自己定的"不静默降级"：调用方传空字符串是**想指定设备但传错了**，兜底会让它
拿到另一个设备的数据，而且看起来完全正常。

### 细分 3 处混用语义

| 之前 | 现在 |
| --- | --- |
| `CAMERA_UNAVAILABLE: 'refused the capture: <stderr>'` | 按 stderr 分成**设备消失**（拔线/驱动释放）、**被占用**、**尺寸/格式被拒**、**无权限**、其他 |
| `AUDIO_UNAVAILABLE: 'the source refused'` | 分成**被占用**、**源消失**（`AUDIO_UNAVAILABLE`）与**录制中断**（`AUDIO_FAILED`） |

"refused" 三个字丢掉了调用方唯一需要的信息：拔了线要插回去，被占用要等，尺寸不对要改参数。

### 实测的故障注入

```
摄像头 不存在的节点      → CAMERA_UNAVAILABLE | there is no camera node at /dev/video99
摄像头 空 device         → INVALID_ARGUMENT  | device is empty: name a camera...
事件流 不存在的设备      → EVDEV_UNAVAILABLE | there is no input device at ...（列出全部可用）
事件流 空 node           → INVALID_ARGUMENT  | node is empty...
音频 不存在的源          → INVALID_ARGUMENT  | there is no audio source named...（列出可用）
4 次调用后 fd            82 → 82 平衡
```

### 最终状态

```
npm test                 674 测试，672 通过，0 失败
npm run verify:devices   147/147
npm run verify:devices:stress  110/110
错误码                    37 个（无死代码）
版本                      0.21.0
```

## 0.20.0

这一版是**把压测本身也压测**：连跑多遍后发现 3 个「不稳定的测试」和 1 个真实资源泄漏。

### 真实 bug：`captureEvents` 泄漏文件描述符

`createReadStream` 在字符设备上把 fd 交给 `destroy()` 之后**并没有真正关闭**：

```
实测 fd: 82 → 83（每次调用 +1）
实测单测文件: 一个已通过的测试让整个文件跑了 99 秒才结束
报错: "Promise resolution is still pending but the event loop has already resolved"
```

修法：改为 `openSync(O_RDONLY | O_NONBLOCK)` + `readSync` 轮询 + `finally` 里 `closeSync`。
**实测 fd 82 → 82，单测文件从 99 秒降到 0.7 秒**。

这个 bug 只有在「重复调用」和「进程退出」时才暴露——单次调用看起来完全正常。

### 3 个「不稳定的测试」（测试假设错误，会掩盖真失败）

连跑 5 遍时检查数在 107/108/110/111 间浮动，查出三处：

| 位置 | 错误 | 后果 |
| --- | --- | --- |
| `device-stress` 的 `repeated event reads` | 失败时 push `false`，循环外又 push `true` | **同一次运行既报失败又报成功** |
| `device-stress` 的 `input capture` | 断言 `count === 0` | 真实按键是合法答案，实测 `count=2` 让正确代码报错 |
| `evdev-verify` 的两处 | 同上 + 固定 3 KB 照片阈值 | `320x240` 合法照片只有 2822 字节 |
| `evdev.test.mjs` | 断言 `count === 0` | 同上 |

修法：改为断言**结构**而不是数量——`stopped === 'duration'`、事件字段完整、`matched` 只在按键时非空。
照片阈值改为**按像素算**（`pixels/150`，底线 600）。

### 4 个「资源检查」的误报

| 检查 | 误报原因 | 修法 |
| --- | --- | --- |
| 子进程泄漏 | `execFileSync('ps')` 把自己 fork 的 ps 也算了进去，两次采样 1→2 | 直接读 `/proc/*/stat` 解析 ppid，**不 fork 任何进程** |
| 子进程泄漏 | `open`/`restore` 启动的进程是**故意 detached** 的 | 白名单排除，只追真正的泄漏源 |
| ffmpeg 残留 | 已单独按名字检查 | 保留 |

### 稳定性验证（连跑）

```
device-stress --quick   5 遍 → 110/110 × 5
device-stress 完整版     → 110/110
evdev 单测              3 遍 → 14/14，耗时 0.74s / 0.77s / 0.72s
evdev-verify            3 遍 → 21/21 × 3
verify:devices 全部       147/147
```

### 新增 npm 脚本

```
npm run verify:devices           # 8 个设备真机验收（147 项）
npm run verify:devices:stress    # 综合压测（110 项）
```

`npm test` **670 测试，668 通过，0 失败**。

## 0.19.0

设备功能的**大规模压测**：新增一个综合脚本，把 32 个工具 action 全部走一遍，并压出 4 个
"测试自己的假设错误"（都会让正确的代码报错，也会让真实的 bug 被假成功掩盖）。

### 新增：`scripts/device-stress-verify.mjs`（真机 **110/110**）

覆盖 32 个 action，并且每条都带**必须拒绝**的反向断言：

| 类别 | 检查 |
| --- | --- |
| 摄像头 | 6 个 action + 8 种拍照形态（png/mirror/flip/320x240/q40/亮度/临时目录）+ 14 种参数拒绝（quality 200/0、width 0、frames 0/101、interval 50、duration 50/600001、fps 0、错控制名、越界值、未知 action、文本型数字、小数宽度） |
| 麦克风 | 2 个 action + 7 种容器/参数（wav/mp3/opus/flac/m4a/mono16k/临时）+ 7 种拒绝 |
| 输入事件 | 3 个 action + 设备分类 + `until` 热键 + 4 种拒绝 |
| 硬件状态 | battery（含 health）+ thermal（全部区 + hottest 是最值）+ **其他 6 个读数不受影响** |
| 剪贴板 | has-image / get-image / set-image / **字节级往返一致** / 3 种拒绝 |
| 截屏 | 截图 + `to_clipboard` + 默认不碰剪贴板 |
| 录制 | 无音频 + 带麦克风 + 音轨验证 + 合成判定 |
| 打开 | 1 个成功 + 5 种拒绝 |
| 快照 | capture apps + restore dry run 不启动 |
| **并发** | 5 路跨模块并发（拍照+录音+温度+电池+读事件）+ 2 路同时拍照（一成一拒 CAMERA_UNAVAILABLE） |
| **重复** | 6 次连续拍照 + 3 次连续读事件 |
| **资源** | fd 泄漏、子进程泄漏、ffmpeg 残留、wf-recorder 残留 |

### 压测压出的 4 个"测试假设错误"（真 bug，会掩盖真问题）

这 4 个都会让**正确的代码报错**，更危险的是会让失败的检查**报成功**：

1. **`childCount()` 用 `execFileSync('ps')` 数子进程** —— 它自己 fork 的 ps 被算进去了，两次采样同一个稳定状态得到 1 → 2。改为直接读 `/proc/*/stat` 解析 ppid，**不 fork 任何进程**。
2. **`repeated event reads` 失败时 push 两次** —— 循环内 push `false`，循环外又 push `true`，同一次运行**既报失败又报成功**，还让检查数在 107/108 间浮动。
3. **断言"无输入时 count 必须为 0"** —— 有三处这样断言（evdev-verify 两处、stress 一处）。真实按键是**合法答案**，实测 `count=2` 让正确的读取报错。
4. **固定 3 KB 的照片阈值** —— `320x240` 的合法照片只有 2822 字节。改为**按像素数算**（`pixels/150`，底线 600），实测 640x480 是 19000 字节、320x240 是 2822 字节，都通过。

**第 2、3 条最危险**：一个会掩盖真失败（失败也报成功），一个会把真实输入当成 bug。

### 稳定性验证

```
device-stress --quick   连跑 5 遍 → 110/110, 110/110, 110/110, 110/110, 110/110
device-stress 完整版      → 110/110（原 107 项 + 3 项事件结构校验）
evdev-verify            连跑 3 遍 → 21/21, 21/21, 21/21
verify:devices 全部 8 个   → 27+16+21+21+15+14+17+17 = 147 项全过
```

### 新增 npm 脚本

```
npm run verify:devices           # 8 个设备真机验收（147 项）
npm run verify:devices:stress    # 综合压测（110 项）
```

`npm test` **670 测试，668 通过，0 失败**。

## 0.18.0

设备与外设层：**10 项功能全部实现**，每一项都在真机上验证过。

### 新增两个工具

| 工具 | 能力 |
| --- | --- |
| `hypr_camera` | `list` / `info` / `controls` / `photo` / `record` / `burst`：拍照、录像、连拍、10 个参数调节、镜像翻转 |
| `hypr_audio` | `sources` / `record`：枚举输入源、录 wav/mp3/opus/flac/m4a |

**实测数据**：摄像头 640x480 JPEG 21386 字节、PNG 魔数 `89504e47`、录像 220KB mp4；麦克风 48kHz stereo WAV 391522 字节、mp3 `ID3` 头、opus `OggS` 头。

### 扩展四个工具

| 工具 | 新增 |
| --- | --- |
| `hypr_input` | `devices` / `device-info` / `capture`：读 `/dev/input/event*`（**Wayland 下唯一能拿到物理按键的途径**）、设备能力、按键/鼠标/触摸板事件流、`until` 热键等待 |
| `hypr_system` | `battery.health`（upower：设计 30Wh / 现有 14.14Wh / **循环 102 次** / 健康 47.1%）、`thermal.zones`（全部 4 个温度区 + `hottest`） |
| `hypr_clipboard` | `has-image` / `get-image` / `set-image`：**PNG 字节级往返一致**（384581 → 384581） |
| `hypr_capture` | `to_clipboard`：截屏直接进剪贴板（JPEG 自动转 PNG） |
| `hypr_camera` | `to_clipboard`：拍照直接进剪贴板 |
| `hypr_record` | `mic` / `micDevice`（wf-recorder `-a`，实测 `h264,video` + `aac,audio`）、`camera` |
| `hypr_exec` | `open`：`xdg-open`，**`javascript:`/`data:`/`file:` 一律 BLOCKED** |
| `hypr_snapshot` | `apps:true`：记录每个窗口进程的 cmdline + cwd，restore 时**只启动已消失的**应用 |

### 压测压出并修掉的 3 个真 bug

1. **`run` 用 UTF-8 解码破坏二进制**：图像经过 `toString('utf8')` 变成一串 U+FFFD，写出一个任何查看器都打不开的文件。改为保留 `Buffer`。
2. **音频源名不存在时静默录默认源**：PulseAudio 兼容层对未知源名不报错，直接录了内置麦克风（实测 98414 字节）。现在按 `listAudioSources` 校验，未知源报 `INVALID_ARGUMENT` 并列出可用源。
3. **`classify` 把音频插孔当成合盖开关**：内核层两者都是 "switch"，实测 6 个设备都被归成 `switch`。现在按具体 switch 码区分 `lid` / `tablet-mode` / `jack`。

### 两个重要的"做不了"（有实测证据）

- **三源合成录制**：本机 ffmpeg 无 `pipewire` 输入；`kmsgrab` 报 "Failed to open DRM device"（需 CAP_SYS_ADMIN）；`x11grab` 虽返回成功，但抓的是 XWayland 空根窗口（**4863 字节纯色** vs grim 的 **950582 字节**真实桌面）。所以 `compositeSupport()` 返回 `composite:false` 并写明原因，**不静默降级**。
- **合成事件不进 evdev**：发 `sendshortcut` 后读 `event3` 是 0 字节，只能捕获真实物理输入 —— 这一点写进了文档。

### 真机验收（8 个脚本，147 项全过）

```
camera             27/27      audio-capture      16/16
evdev              20/20      hardware           21/21
clipboard-image    15/15      record-composite   14/14
open               17/17      session-restore    17/17
```

`npm test` **670 测试，668 通过，0 失败**。

## 0.17.0

这一版是**全面严格压测**：把压测套件从 49 项扩到 **83 项**，压出并修掉 2 个严重 bug。

### 压测压出的 2 个严重 bug

**1. 并发 evaluate 全部失败（最严重）**

同一个 actor 上两个 `evaluateJSAsync` 同时发出时，两个请求都会超时。根因是 DevTools 协议**没有
请求 id**：`evaluateJSAsync` 的首包不带任何能对应到请求的字段，两个并发请求各自认领了对方的
`evaluationResult`，于是两边都等不到自己的答案。

修法：`RdpClient` 增加 `exclusive(actor, body)` **按 actor 串行化**。实测修复后：
- 串行 4 次 → 全对
- 并发 2 个 → 全对（修复前超时）
- **并发 20 个 evaluate → 36ms 全部正确**（值 `0,2,4,6,...` 一一对应）
- 失败的事务不会毒化队列，不同 actor 之间不互相等待

**2. 长字符串被静默截断到 1000 字符**

`"y".repeat(200000)` 只读回 1000 字符，且 `truncated` 标记为 false——调用方以为拿到了全文。
后端把长字符串作为 grip 返回：`{type:"longString", actor, length:200000, initial:"yyy…"}`，
只有前 1000 字符在 `initial` 里，其余要发 `substring` 给那个 actor。

修法：新增 `completeLongString()` 补齐全文。**关键细节**：`substring` 必须发到 longString actor，
如果在持有 consoleActor 队列时发出会**死锁**（自己等自己，实测超时），所以全文补全放在队列外。
实测 200000 字符完整读回。

### 压测套件扩展（49 → 83 项）

新增覆盖：

| 类别 | 新增检查 |
| --- | --- |
| 新功能 | `resolve-url` 三种形态 + 两种拒绝；`compatibility` + 拒绝；`pick-color` 不谎报颜色；`cancel-pick-color` |
| **并发** | 12 并发 evaluate 各自读到自己的值；4 并发 query 各答自己的节点；3 并发 storage 各答自己的 key；3 并发 tree 计数一致 |
| 健壮性 | 未连接的 client 报 `DEVTOOLS_DISCONNECTED`；语法错误回 `SyntaxError`；抛异常回 `Error`；**200k 字符串完整**；对象回 preview；`maxNodes:1` 报截断；空 actor 拒绝 |

### 顺带修正

- 并发 storage 检查原本读 `session` 的 `utf`，但该套件前面已 `clear('session')`——这是**测试自身的
  顺序错误**，改为读 `local` 的三个 key。

`npm test` **608 测试，607 通过，0 失败**；真机压测 **83/83**。

## 0.16.0

这一版是**认真审计后的补完**：把 96 个后端能力逐项对照代码，找出 3 个从没试对参数而已被误判为
"不可用"的真实缺口，全部实现。

### 审计方法与结果

用 `requestTypes` 逐个 actor 取后端声明的完整能力（root 13 / tab 7 / frame 96），再与代码里
实际发出的 `type` 逐一比对：**96 个能力里 55 个已实现，41 个未实现**。剔除连接层（`connect`/`getRoot`/
`listTabs`）与已实测不可用的 36 项后，剩下 5 项是"参数没试对就判死"的，实测后发现 4 项真能用。

### 新增（真机 9/9 全过）

| 新增 | 实测结果 |
| --- | --- |
| `resolve-url` | `{base, url}` → `{value}`：`../z` → `<origin>/z`，`a/b` → `<origin>/a/b`，绝对 URL 原样返回 |
| `compatibility` | `{declaration:{type,value}}` → compatibility actor + `getTraits`：CSS 兼容性数据 |
| `pick-color` | `pickColorFromPage` 空包接受，**颜色在点击后以事件到达**，所以答案只说"已武装" |
| `cancel-pick-color` | 取消等待中的取色 |

**关键教训**：此前把 `resolveRelativeURL`、`getCompatibility`、`pickColorFromPage` 判成"超时/不可用"，
实际是**参数或匹配条件写错**——`resolveRelativeURL` 传 `{url}` 得到的是 frameUpdate（不是 `value`），
必须传 `{base, url}` 才回 `{value}`。`pickColorFromPage` 本来就只回空包（接受即成功），
把"空包"当成"没回答"是测量错误。

### 仍然确认不可用

- `compatibility.getNodeCssIssues` / `getCSSDeclarationBlockIssues`：传 `targetBrowsers` 会**超时**
  （内部要去取远程 caniuse 数据），传其他字段报 `can't access property "map", v is undefined`。
- 其余 36 项与此前记录一致（样式写入、UA/视口/触摸仿真、偏好、帧变量、动画播放器、分配记录、
  `sendHTTPRequest`、`getStackTrace`、`releaseObjects`、`skipBreakpoints`/`dumpThread`/`dumpPools`）。

`npm test` **605 测试，604 通过，0 失败**；`docs:check` 同步。

## 0.15.0

这一版是**严格压测**：把 79 个已实现的能力全部跑一遍，包括边界、失败路径、超时与并发，
压出并修掉 4 个会在边界上给错答案的 bug。

### 新增：`scripts/full-pass-verify.mjs`（真机 **62/62 全过**）

一个脚本走完六个 reader 的每一条读，并且每条都带**必须拒绝**的反向断言（`refuses()` 校验返回码，
不拒绝即 FAIL），覆盖：关闭的连接、空选择器、组合选择器、无 `confirm` 的删除/替换/改标签、
非法 position、空 `removeNodes`、非法标签名、未记录的请求 id、断点行号 0、空 autocomplete、
非 `local/session` 的 store、`NetworkActivity` 监听、未知 simulate 检查、匹配不到的选择器。

### 压测压出并修掉的 4 个 bug

1. **`query()` 曾经只按 tree 匹配**：这个后端的 `html` 节点报 `numChildren:0`，对它的 `children`
   返回空，所以**任何嵌套节点都查不到**（实测算到 30 个节点却查不到 `#box`）。现在直接走 walker 的
   `querySelector`（带 `node`），实测 `#box` → DIV。
2. **`setInnerHTML` / `setOuterHTML` 少一个必填字段**：只发 `innerHTML` 报 `undefined passed`，
   要 `innerHTML` + `value`（`outerHTML` + `value`）才成功。实测写入后重读 `#x` 拿到了新节点。
3. **`insertAdjacentHTML` 的 position 是驼峰**：`beforebegin` 被拒（`Invalid position value. Must be
   either 'beforeBegin', 'beforeEnd', 'afterBegin' or 'afterEnd'`），而且 `html` 与 `value` 两个字段都要。
4. **`removeNode` / `duplicateNode` 的应答形状**：删除返回 `{nextSibling}`、克隆返回 `newMutations`
   里的节点，读 `node` 会拿到 null。

### 同时加固的健壮性

- `indexedDB.databases()` 里 entry 为 null 时不再 `.map` 抛错，改为跳过并保持计数正确。
- 异步轮询的 JSON 解析失败**累计 3 次就报错**，不会在截止时间前一直静默重试。
- `query()` 保留本地选择器校验：后端会把不支持的选择器当“没匹配到”（`div > p` 返回 0），
  所以组合选择器在本地先拒。

`npm test` **603 测试，602 通过，0 失败**；真机压测 **62/62**；debugger **14/14**；sys **21/21**；
storage **12/12**；a11y **11/11**；extra **9/9**；picker **11/11**；工具层 **17/17 + 12/12**。

## 0.14.0

这一版补上无障碍树的**交互侧**和控制台的显式监听：都是实测可用、此前未实现的最后一批。

### 新增（真机 11/11 + 工具层 12/12 全过）

| 新增 | 实测结果 |
| --- | --- |
| `a11y-pick` | 用指针拾取节点，返回几何（`x/y/w/h`）、`role`、`name` 与该节点的审计 |
| `a11y-cancel-pick` | `{cancelled:true}` |
| `a11y-highlight` / `a11y-unhighlight` | 高亮节点（`highlighted:true`，进度事件 `40%`）/ 取消 |
| `a11y-accessible-for` | 某个节点的审计：**CONTRAST 17.34/AAA**、`KEYBOARD`、`TEXT_LABEL` |
| `a11y-tabbing-order` | `hideTabbingOrder` 可用；`showTabbingOrder` 报 `undefined passed`，**标 unsupported** |
| `a11y-start-audit` | `{started:true}` |
| `console-listen` / `console-unlisten` | `ConsoleAPI` / `PageError` 可用；`NetworkActivity` 已移除（报 `INVALID_ARGUMENT` 并说明用 `network`） |

### 实测确认的细节

- `showTabbingOrder` 对空包和 `{options:{visible:true}}` 都报 `undefined passed where a value is
  required`，只有 `hideTabbingOrder` 能调——所以显示 tab 序如实标 `unsupported`，不假装支持。
- `NetworkActivity` 不再是 console listener（`use Watcher actor's watchResources`），本地先拒并说明替代。

### 当前覆盖率（实测请求 132 个）

**79 个已实现（60%）**，其余 53 个**全部是实测证明不可用**的：样式写入 6 个、UA/视口/触摸仿真 2 个、
偏好 6 个（root 全不认）、帧与变量 5 个、动画播放器 3 个、分配记录 4 个、`takeCensus`/`residentUnique` 2 个、
`addStyleSheet` 1 个、高亮器 1 个、`sendHTTPRequest`/`getStackTrace` 2 个、`webExtension eval`/`reload` 2 个、
`getStyleSheets` 4 个、`querySelectorAll` 1 个、`document`/`retainNode`/`innerHTML`/`outerHTML` 4 个、
`getCompatibility`/`resolveRelativeURL`/`pickColorFromPage` 3 个、`skipBreakpoints`/`dumpThread`/`dumpPools` 3 个、
`releaseObjects` 1 个、`refLow start/stop` 2 个、`getUsedFontFaces` 1 个、`getAccessibleFor` 等已在 a11y 里实现。

`npm test` **597 测试，596 通过，0 失败**。

## 0.13.0

这一版是**穷尽的最后一批**：上一版之后把实测的 131 个请求与代码逐一对照，剩 7 项可用未实现，
这一版全部补上。

### 新增：`rdp-extra.js`（真机 9/9 全过）

| 新增 | 实测结果 |
| --- | --- |
| `fonts` | `getAllUsedFontFaces` 返回**真实字体列表**（Maple Mono NF CN，含 version/CSSGeneric）——指纹读的是字体，比 UA 更强 |
| `manifest` | `fetchCanonicalManifest` 返回完整 manifest（`name/start_url/display/scope/icons`）；没有时 `manifest:null` 是真实答案 |
| `simulate` | 无障碍模拟器，参数是 `{options:{types:[...]}}`；返回 `{value:false}` = **没有违规（通过）**，不是"没有结果" |
| `query-selector` | **`querySelector` 用 `{selector, node}` 可用**！之前误判为不可用——缺 `node` 时回空包，补上文档元素就能查到（实测 `#d` → `DIV`） |
| `document-element` | 返回根元素（`HTML`，childCount 3） |
| `supports-highlighters` | `{value:true}` |
| `reconfigure` | 调试器选项可改 |

### 实测确认的新参数细节（写进代码）

1. **`querySelector` 必须带 `node`**：不带时接受但回空包（`{from: walker}`），所以默认用 `documentElement`。
2. **`simulate` 必须带 `options.types`**：不带时回 `can't access property "length", options.types is undefined`。
3. **`getAnimationPlayersForNode` 无论传 `actor` 还是 `nodeActor` 都回 `nodeActor is null`**：本构建不可用，返回 `unsupported:true` + 原因。
4. **`getUsedFontFaces` 不可用**（`contentDocument is null`），只有 `getAllUsedFontFaces` 可用：不假装支持单节点版本。
5. **`threadActor.skipBreakpoints` 返回格式不符**（要求 RetVal），`dumpThread`/`dumpPools` 需要别的参数或超时：不实现。

### 最终能力边界（这一版之后）

**脚本可自动化的 devtools 能力已穷尽**：16 个 action、**33 个 sysAction**（a11y 6 个 + extra 7 个）、
10 个 debugAction、10 个 storageAction、60 个参数、6 个 reader 模块（dom/network/debugger/writer/system/storage/a11y/extra）。

**剩下未实现的都是实测证明不可用的**：样式写入、UA/视口/地理/触摸仿真、偏好、帧与变量读取、
`getStyleSheets`、`querySelectorAll`、动画播放器、分配记录 drain、`takeCensus`、`residentUnique`、
`addStyleSheet`、`getHighlighterByType`、`sendHTTPRequest`、`webExtension eval`。

`npm test` **597 测试，596 通过，0 失败**。

## 0.12.0

这一版是**把 devtools 的能力边界真正穷尽**：上一版之后逐 actor 对照，发现三个从未实现的真实缺口，
以及一个影响所有中文读数的编码 bug。

### 修掉：RDP 分片截断多字节字符（影响所有中文）

`FrameDecoder` 把接收到的字节**逐 chunk 解码成字符串**再拼接：一个中文字符占三字节，
chunk 边界落在字符中间时 `toString('utf8')` 会产生 U+FFFD，名字变成 `æäº¤è®¢å•`。
现在缓冲区是 **Buffer**，整帧到齐后才解码一次。实测 `提交订单` 的 codepoints 从乱码变回
`63d0 4ea4 8ba2 5355`，完全正确。

### 新增：页面自身的无障碍树 `rdp-a11y.js`（11 个真机步骤全过）

`hypr_a11y` 读的是**桌面的 AT-SPI**，页面内容在它那里覆盖有限。这一层读的是 Firefox 为页面
自己建的树（浏览器自己的无障碍检查器看到的那棵）。

- `a11y-tree`：一次走完整棵树，实测 **13-19 个节点**，并按 role 统计；`maxNodes`/`depth` 设上限。
- `a11y-controls`：只列**能点的**控件（带 name 的 button/link/checkbox/…），实测 **4 个**。
- `a11y-hydrate`：一个节点的 properties/states/actions/attributes（含 DOM tag）。
- `a11y-audit`：浏览器自己的无障碍检查（对比度/键盘可达/文本标签）。
- `a11y-relations`：节点指向谁、谁指向它（embeds / containing document）。

### 实测确认的新细节（写进代码）

| 实测 | 结果 |
| --- | --- |
| `accessibilityActor` | `bootstrap` `getTraits` `getWalker` `getSimulator` |
| `getWalker` | **必须传 `parentAccessible`**，`"root"` 是页面的 document |
| `walker.children` | **必须发到 node 自己**，发到 walker 时每一层都回同一个 document |
| `hydrate` | 展开子节点的前提；但它**只回 properties，不回 role/name**（`role:""`），所以要和已知的节点合并 |
| `accessible` 节点 | `audit` `children` `getRelations` `hydrate` `snapshot` |
| `snapshot` | **一次回整棵子树**（40 个节点的树是一次请求，不是 40 次） |
| `simulator` | 只有 `simulate`，返回 `{type:"audited", audit:{CONTRAST:{value:9.39, score:"AAA"}}}` |
| 中文 name | 修复后 codepoints 完全正确 |

### 这一版仍然确认不可用的（逐请求实测）

- `reflowActor.start`/`stop` 超时
- `addStyleSheet` / `addNewRule` / `getRule` 超时（样式写入整块不可用）
- `getHighlighterByType` 需要更多参数
- `consoleActor.startListeners` 的 `NetworkActivity` 已移除（"use Watcher actor's watchResources"）
- `getStyleSheets` 被移除、`querySelectorAll` 全形态被拒
- `objectsManagerActor.releaseObjects`、`networkContentActor.getStackTrace` 需要参数
- `toggleTouchSimulator` spec 声明但**未实现**

`npm test` **595 测试，594 通过，0 失败**；真机 a11y **11/11**、工具层 **6/6**。

## 0.11.0

这一版是**能力边界的收尾**：把最后三项（样式写入、仿真、偏好）逐项实测到底，结论写进代码，
不假装支持。

### 实测确认不可用（Firefox 161.0.1，逐请求验证）

| 能力 | 实测证据 |
| --- | --- |
| **样式写入** | `addNewRule` / `getRule` / `addStyleSheet` / `isPositionEditable` / `getAttributesInOwnerDocument` **全部超时**；`addNewRule` 无 node 时 `node is null`（page-style.js:1495）。请求名在 `pageStyle.requestTypes` 里，但**调不通** |
| **触摸模拟** | `toggleTouchSimulator` 回 **“Spec for 'responsive' specifies a 'toggleTouchSimulator' method that isn't implemented by the actor”**——spec 声明了但没有实现；`navigator.maxTouchPoints` 仍是 **0** |
| **UA / 视口 / 设备 / 地理 / 时区** | `consoleActor` 不认 `emulate`/`setUserAgent`/`userAgent`；frame 的 15 个 actor 里**没有** emulation/viewport/device actor；`responsiveActor` 只有 2 个请求且都不可用 |
| **偏好（about:config）** | root 与 tab descriptor 都不认 `getPreferences`/`getPreference`/`listPreferences`/`preference`/`getPreferencesActor`/`getDeviceActor`——**全部 `unrecognizedPacketType`** |
| **manifest** | `fetchCanonicalManifest` 可调用，但无 manifest 的页面返回 `{manifest:null}` |

### 本轮同时验证并确认可用的最终清单

| 模块 | 真机验证 |
| --- | --- |
| 调试器 `rdp-debugger.js` | 14/14（attach 沉默成功、source 文本可读、断点可设、interrupt/resume 可用） |
| 系统 `rdp-system.js` | 21/21（内存分解、进程、worker、扩展、CSS 库、a11y、追踪、autocomplete、image） |
| 存储 `rdp-storage.js` | 12/12（真的读到 `token: secret-abc`） |
| HTTP/爆破 `rdp-http`+`brute` | 410 条字典真实跑通，锁定止损验证 |
| DOM 写入 `rdp-writer.js` | 纯函数 + 协议（47 个 walker 写入请求） |

### 这一版的最终能力边界（写进文档，供后续维护者对照）

**能读的**：源码、DOM、计算样式、匹配规则、样式表、网络全文、控制台、cookie、内存、进程、
worker、扩展、存储（localStorage/sessionStorage/IndexedDB/Cache）、CSS 属性库、a11y 特性、追踪。

**不能读的**：断点处的变量（暂停无 frame）、`about:` 页面的存储、被移除的 `getStyleSheets`。

**能写的**：DOM（47 个 walker 请求，破坏性要 `confirm`）、HTTP 请求、存储、页面内 JS 求值。

**不能写的**：样式（全部超时）、偏好、UA/视口/地理/触摸模拟。

`npm test` 591 通过；真机三套（debugger 14/14、sys 21/21、storage 12/12）全绿。

## 0.10.0

这一版加的是**页面存了什么**：localStorage、sessionStorage、IndexedDB 与 Service Worker 缓存。
一个把 token 放进 `localStorage` 的前端，抓包看不到它，但下一次请求带着它。

### 新增：存储 `hypr_devtools action:"storage"`（10 个 storageAction）

真机 Firefox 161.0.1 实测：真的读到了 `token: secret-abc`、`user: alice`。

- **`read`**：一次遍历整个 store（不是每 key 一次往返），返回每个 key 的值与字节数；
  `limit` / `maxChars` 先设上限并按 `truncated` 报告截断。
- **`get`** / **`write`** / **`remove`**：写之后**回读**，所以报的是页面现在是什么。
- **`clear`**：返回清掉几条与剩余几条。
- **`databases`** / **`indexeddb`**：IndexedDB 的库与对象仓库，**异步在页面里 await**
  （`getAll()` + `getAllKeys()`），一个库只 open 一次（open 两次会 blocked）。
- **`caches`** / **`cache`**：Service Worker 缓存的名称与其中的 URL。
- **`snapshot`**：一次调用给全部四处，调用者收集会话只走一步。

### 实测暴露并修掉的 4 个 bug

1. **这个后端没有 `storageActor`**：frame 的 17 个 actor 里没有它；
   `webExtensionInspectedWindowActor.eval` **五种参数形态全部超时**（它只对被扩展审查的窗口有效）。
   所以存储走 `consoleActor.evaluateJSAsync`——这是本构建给的唯一通道。
2. **`evaluationResult.result` 直接就是原始值**（`{result:"v1"}`、`{result:"{\"a\":1}"}`），
   不是 `{type, value}` 对象。`summarizeResult` 读 `.type` 得到 `''`，
   所有原始值都变成 `{type:""}` 而值丢失——这是本轮最关键的 bug。
3. **Promise 的值在 `preview.ownProperties['<value>']`**，`awaitPromise:true` 被忽略，
   异步读永远 pending。现在从 preview 取 settled 值，并用“页面挂结果 + 轮询”作为兜底。
4. **`snapshot` 不能并发**：一个求值器是一条连接，四个并发请求全部 `did not answer`，
   改成顺序。

真机：`storage-verify.mjs` **12/12 通过**；`test/rdp-storage.test.mjs` 4 个纯函数测试。
`about:` 页面的存储按设计不可用（`NS_ERROR_NOT_AVAILABLE`），这是浏览器行为，不是缺陷。

## 0.9.0

这一版加的是**浏览器本身**：页面之外的内存、进程、扩展与追踪。真机 Firefox 161.0.1 逐项实测。

### 新增：系统读数 `hypr_devtools action:"sys"`（22 个 sysAction）

- **内存**（`memory`）：`measure` 返回完整分解（total / domSize / styleSize / jsObjectsSize /
  jsOtherSize / otherSize 与两个毫秒数），**毫秒数在 161 上是字符串**（`"0.3"`），所以转成数字；
  占比（`domShare` / `jsShare`）由 total 派生。未报的字段是 `null` 并列入 `unavailable`，**不写 0**。
  `memory-gc` / `memory-cycle` / `memory-heap-snapshot`（写插件自己的路径，不接受调用者给的路径）。
- **多进程**（`processes`）：实测 7 个描述符（1 个父进程 + 6 个内容进程），父进程与内容进程分开计数。
- **worker**（`workers`）：实测 3-5 个；`debuggable` 统计有 `threadActor` 的那些。
- **扩展**（`addons`）：实测 11 个（6 个 system），`temporarilyInstalled` 区分临时加载的扩展。
- **Service Worker**（`service-workers`）：`{registrations:[]}`，空列表是真实答案。
- **元素截图几何**（`prepare-capture`）：实测 `{rect, messages, windowDpr:1.25, windowZoom:1}`，
  和 `hypr_look` 的 pixelRatio 一致。
- **API 发现**（`autocomplete`）：`document.ch` 返回 5 个属性，`matchProp:"ch"`；cursor 越界先拒。
- **图片转 data URL**（`image`）：实测返回 `{data, size:{naturalWidth, naturalHeight, resized}}`。
- **CSS 属性库**（`css-properties`）：`color` 实测 `isInherited:true` 与全部取值。
- **a11y 特性**（`a11y-traits`）、**性能追踪**（`trace-start`/`trace-stop`）、**清控制台缓存**。

### 实测确认不可用（写进代码，不假装支持）

| 能力 | 实测结果 | 代码处理 |
| --- | --- | --- |
| `residentUnique` | 超时（同页 `measure` 正常） | 返回 `supported:false` + 原因 |
| `takeCensus` | 30 秒超时 | 返回 `unsupported:true` + 原因，不报成“没有对象” |
| 分配记录 drain | `Cannot call drainAllocationsLog without setting trackingAllocationSites to true`（它是后端的设置，不是请求字段） | 返回 `unsupported:true` + 原因 |
| `saveHeapSnapshot` 的 `path` | 回 `snapshotId` 但 `path:null` | `written:false`，不假装写了文件 |
| **样式写入** | `addNewRule` / `getRule` / `addStyleSheet` / `isPositionEditable` / `getAttributesInOwnerDocument` **全部超时**（请求名存在但调不通） | 不实现，记录在案 |
| `getCompatibility` / `resolveRelativeURL` | 超时 | 不实现 |

`scripts/debugger-verify.mjs` 真机 14/14；系统能力真机 **21/21**；工具层 **17/17**。
`test/rdp-system.test.mjs` 7 个纯函数测试；`test/rdp-debugger.test.mjs` 5 个。

## 0.8.0

这一版加的是**调试器**：其他读取器看的是页面产生了什么，而一个加密后再提交的登录页什么都不产生——
只有停下解释器读变量才看得到输入。同版加了 DOM 的写入侧。

### 新增：调试器 `hypr_devtools action:"debug"`（20 个 debugAction）

真机 Firefox 161.0.1 逐项实测，参数的形状是这么定的：

- **`attach` 的 `options` 必填**，且 `eventBreakpoints` 必须是**数组**：缺 `options` 报
  `undefined passed where a value is required`，传对象报 `ids is not iterable`（thread.js:645）。
  **接受时不回包**（沉默即成功），所以 `settled` 报它到底停没停，而不是把超时当失败。
- **`interrupt` 的 `when` 必填**（`next`/`step`/`finish`/`pause`），缺了同样报 `undefined passed`。
- **`source` 的应答不带 `type` 字段**，要按载荷判断（`typeof source === 'string'`）：按 `type` 判断
  永远超时，而任何带 `source` 字段的判断会读到 thread 广播的 `newSource`（那是对象）。
- **`setBreakpoint` 接受时回空包**（只有 `from`，没有 actor 也没有 actualLocation），所以断点的键
  由位置合成；`frames` 的 `start` 和 `count` 都必填。

### 新增：DOM 写入 `rdp-writer.js`

`set-inner-html`、`set-outer-html`、`insert-adjacent-html`、`remove`、`remove-many`、
`insert-before`、`duplicate`、`edit-tag`、`hide`/`unhide`、`pseudo-lock`/`-unlock`/`-clear`、
`mutation-breakpoint`、`mutations`。

- 删除、替换、插入相邻、改标签、克隆都**要 `confirm:true`**：节点没了读不回来，这和 `hypr_input`
  对“删除”控件的闸门是同一条。
- 写之后**回读**，所以报的是页面现在是什么，而不是请求了什么。

### 实测暴露的这个后端的硬限制（写进代码，不假装支持）

- `interrupt` 回 `paused` 但**没有 frame**，`frames` 永远空，pause actor 不认任何请求——
  所以**断点读不到变量**，只有源码可读。
- `children`/`tree` 的节点**不带 `attributes`**，所以选择器只能按标签名匹配
  （`query 'p'` 有 4 个，`query '#field'` 是 0）。

`scripts/debugger-verify.mjs` 真机 **14/14 通过**；`test/rdp-debugger.test.mjs` 5 个纯函数测试。

## 0.7.0

这一版补上一条此前完全没有的通道：**目标不是浏览器页面时**。`hypr_browser` 需要一个 Firefox 里的
页面，而网关登录页是一个地址加一个表单。同时修掉 `hypr_devtools` 的两个会**静默给错答案**的问题。

### 新增：原始 HTTP 与凭据列表 `hypr_http`

3 个 action：`request` `brute` `login`。

- **`request`**：任意方法、头、体、重定向策略、cookie jar，返回状态、字节数、sha256 摘要、耗时、
  重定向链与页面标题。**默认不跟随重定向**——登录成功的 302 本身就是证据，跟随后只剩一个 200 页面；
  自动补 `Content-Length`，实测：不带它的 POST 让 LuCI 的 `protocol.lua` 在 nil 上做算术，直接 500。
- **`brute`**：两份列表（内联、`@文件`、`{a,b}`、`{0001..9999}` 展开）× 请求模板（`${username}`
  `${password}`，按位置做 url/form/json 编码），带并发、延迟、抖动、每秒上限、重试、`stopOnHit`、
  `maxMisses`（账号锁定）。**每秒上限反过来压并发数**：40 个 worker 在 5/s 下只是 40 个在睡的 worker。
- **判定**：`successStatus`（`200`/`2xx`/`200,302`/`200-299`）、`successRegex`、`successCookie`、
  `successLocation`、`successLengthDelta`（必须配 `baseline`，baseline 在一次凭据发出**之前**测）、
  `successHeader`。
- **失败是否定规则**：网关的错误口令通常回 **200 并重新渲染表单**，只按状态判定会把每一次尝试都判成命中。
  `failureStatus` / `failureRegex` 命中即否定。
- **打码**：未命中的口令打码（`******(8)`），命中的显示——结果行会进会话日志。
- **锁定识别**：`lockoutStatus` / `lockoutRegex`（如 `超过.{0,8}次|请等待.{0,8}分钟后`）命中即**停止整个 run**
  并返回 `stopped:"lockout"` 与锁定位置——真实网关实测：第 3 次错误后提示「密码错误超过3次，请等待一分钟」，
  继续跑完字典只会把账号锁得更久。
- **`login`**：一次表单提交，字段名可换（LuCI 是 `psd` 不是 `password`），会话 cookie 保留给下一次。
- **会话保持**：`cookie:true` 用插件级 jar，`cookieFile` 落到文件，两次调用之间会话还在。

### 修复：`hypr_devtools action:"evaluate"` 现在真的返回值

`evaluateJSAsync` 会回两包：第一包给 `resultID`，值后面才到。此前只返回 `resultID`，
所以 `evaluate` 拿不到 `document.cookie` 这类答案。现在值会被等到并读回，长字符串标 `truncated`。

### 新增：`hypr_devtools` 的 `cookies` 与 `replay`

- `cookies` 读页面自己能看到的 cookie（`document.cookie`，HttpOnly 按设计看不到，返回里会说明）。
- `replay` 重发一条已记录的请求：默认原生 HTTP 逐字节重放（任何头、任何体），
  `inPage:true` 在页面里发（带真实会话，含 HttpOnly cookie，受同源限制）。

## 0.6.0

这一版加了 5 个能力，全部**不装任何程序、不要任何额外权限**：系统读数、会话快照、元素级等待、
导航/加载等待，以及把这些工具通过 MCP 暴露出去。同时修掉 3 个会**静默给错答案**的 bug。

### 新增：系统读数 `hypr_system`

8 个 action：`capabilities` `battery` `load` `memory` `thermal` `disk` `uptime` `processes`。
全部读 `/proc` 与 `/sys`，**零外部程序、零权限**。

- **电池**：优先 `energy_now/energy_full`，其次 `charge_*`，再退到 `capacity`（并标 `estimated:true`）；
  多电池按能量**加权**而不是取平均（实测 10% + 90% 的两块电池 → 82%，不是 50%）；
- **内存**：优先 `MemAvailable`，老内核缺它时用 `free+buffers+cached` 兜底并标 `estimated:true`；
- **温度**：`temp` 大于 1000 视为毫度，否则按整度（两种传感器实测都在同一规则下正确）；
- **进程**：先只读 `stat` 拿到常驻内存并排序，只对返回的那几条读 `comm`/`cmdline`；
  comm 里带空格和括号（`main (Thread-1)`）也能完整解析；
- **读不到就是答案**：没有电池、没有温度区、容器缺 `/sys` 都返回 `available:false` + 原因，
  数值缺失是 `null`，**永不产出 NaN**。

### 新增：会话快照 `hypr_snapshot`

5 个 action：`capture` `list` `diff` `restore` `delete`。

- **只重排仍存在的窗口**：绝不重开已关闭的应用，也不恢复应用内部状态——compositor 够不到；
- **匹配降级链**：`stableId` → `address` → `pid+class` → `class+title`，某一级命中多个就报
  `ambiguous` 并列候选，**绝不取第一个**；
- **逐项报告**：一个窗口关了不影响其它窗口被放回去，每项都报 `applied`/`reason`；
- **文件安全**：id 必须先匹配 `snapshot-*.json` 才拼路径（`../` 一律拒绝）、`wx` 独占创建
  （同一毫秒两次 capture 是两个文件）、超过 4 MiB 拒绝、损坏文件在 `list` 里标 `corrupt` 且不会被当作最新的。

### 新增：元素级等待 `hypr_wait action:"element"`

`which` 覆盖 `appear` `disappear` `enabled` `disabled` `checked` `unchecked` `focused` `unfocused`
`expanded` `collapsed` `visible` `hidden` `value` `name` `state`。

- 元素识别一次后**按 path 重读**（一次 inspect 1-3 ms），不再每轮遍历整棵树；
- path 失效时下一轮重新定位，**不会一直等一个已经不存在的位置**；
- 值匹配走元素自己的 value 接口（spin button 的 `current` 也能读到），不是全屏文本。

### 新增：导航 / 加载等待 `hypr_browser wait`

`mode` 加 `navigation` 与 `load`，走 `attach()` **已经在订阅**的
`browsingContext.navigationStarted` / `load` / `domContentLoaded`，事件驱动、零轮询；
其它标签页的事件不会误命中（Firefox 把每个标签页都发到同一个 socket）。

### 新增：MCP server（对齐官方最新协议 `2026-07-28`）

`bin/dsh-hyprland-mcp.js`（`npx dsh-hyprland-mcp`）把同一套工具用 stdio JSON-RPC 暴露给
Cursor / Cline 等客户端。

把官方仓库 `modelcontextprotocol/modelcontextprotocol` 拉到本地逐条比对后发现：**最新版是
`2026-07-28`，不是 `2025-06-18`**，而后者是一次破坏性大改（SEP-2575 / SEP-2322 / SEP-2567）。
现在**同时支持两个修订**，按客户端请求的版本分派，旧客户端不会被拒之门外：

| 规范要求（2026-07-28） | 之前 | 现在 |
| --- | --- | --- |
| **移除 `initialize`/`notifications/initialized`**，MCP 改为无状态 | 强制握手，无状态客户端无法工作 | 每个请求在 `_meta` 里带 `io.modelcontextprotocol/protocolVersion` 与 `clientCapabilities`；`2025-06-18` 的 `initialize` 仍被接受 |
| **`server/discover` 必须实现**（MUST） | 没有 | 返回 `supportedVersions` / `capabilities` / `instructions` / `serverInfo` |
| 所有结果**必须**带 `resultType` | 没有 | 每个结果带 `resultType:"complete"` |
| 未知版本 → `-32022` + `data:{supported,requested}` | 没有 | 实测 `"1900-01-01"` → `-32022` 并列出两个受支持版本 |
| 移除 `ping` / `logging/setLevel` | 只能用 `ping` | `ping` 仍应答旧客户端；新客户端不需要它 |
| 结果在 `_meta` 里带 `serverInfo`（SHOULD） | 没有 | 每个结果都带 |
| 无 `_meta` 版本的请求 | 会当成未知版本拒绝 | 视为 `2025-06-18` 客户端（该版本只在 `initialize` 里报版本） |

**实测**（真 bin 进程）：`server/discover` → `["2026-07-28","2025-11-25","2025-06-18"]`；
无状态 `tools/list` 32 工具、`resultType:"complete"`、`serverInfo:0.6.0`；
无状态 `tools/call` 带 `structuredContent`；`1900-01-01` → `-32022`；
旧版 `initialize` → `2025-06-18` 仍正常；`kill` 在两个版本下都仍返回 `BLOCKED`。

#### 再对照 TypeScript SDK 补齐：`ttlMs` / `cacheScope`

把官方 `modelcontextprotocol/typescript-sdk` 也拉到本地后发现，**之前还有一处硬缺失**：

- `ListToolsResult extends PaginatedResult, **CacheableResult**`、
  `DiscoverResult extends **CacheableResult**`，而 `CacheableResult` 的
  `ttlMs: number`（`@minimum 0`）与 `cacheScope: "public"|"private"` 是**必填**；
- 我上一版 `tools/list` 与 `server/discover` 都没带这两个字段 —— 严格校验的客户端
  会直接判为不符合 schema。

按 SDK 的实现补齐（`cacheHints` 的默认行为）：

| 结果 | 2026-07-28 | 2025-era |
| --- | --- | --- |
| `server/discover` | `ttlMs:0`、`cacheScope:"private"`（永远，因为 DiscoverResult 就是新版形状） | — |
| `tools/list` | `ttlMs:0`、`cacheScope:"private"` | **不带**（SDK：*Responses to 2025-era requests are never affected*） |
| `tools/call` | **不带**（CallToolResult 不是 CacheableResult，缓存一次会改变桌面的调用是错的） | — |

**实测**：discover → `ttlMs:0 / private`；2026-07-28 `tools/list` → `0 / private`；
2025-era `tools/list` → 两者都 `absent`；`tools/call` → 两者都 `absent`；
`2025-11-25` → 被接受、32 工具。

#### 逐条核查：符合 / 不适用

对照 `2026-07-28` 的 Major 与 Minor changes 全部过一遍（`hypr_help` 也写进说明）：

| 规范项 | 状态 |
| --- | --- |
| 无状态、去掉 `initialize`/`notifications/initialized` | ✅ 已实现（旧版握手保留兼容） |
| `server/discover` **MUST** | ✅ 已实现 |
| 所有结果带 `resultType` | ✅ `"complete"` |
| `-32022` + `{supported,requested}` | ✅ 未知版本按此拒绝 |
| `CacheableResult` 的 `ttlMs`/`cacheScope` | ✅ 见上表 |
| `ServerCapabilities.extensions` | ✅ 返回 `{}` |
| 移除 `ping` / `logging/setLevel` / `roots/list_changed` | ✅ `ping` 只应答旧客户端；后两者从未提供 |
| `tools/list` 确定性顺序 | ✅ 固定数组顺序（利于 prompt cache） |
| MRTR / `input_required` | ⚪ 不适用：本插件不向客户端请求输入（`confirm:true` 是工具参数校验，不是 MRTR） |
| `subscriptions/listen`、`resources/*` | ⚪ 不适用：不提供 resources/prompts |
| `Mcp-Method` / `Mcp-Name` 请求头 | ⚪ 不适用：属于 Streamable HTTP，本 server 只有 stdio |
| `HeaderMismatchError` `-32020` | ⚪ 不适用：HTTP 传输专用 |
| Roots / Sampling / Logging（deprecated） | ⚪ 从未提供 —— 不实现才是对的 |
| HTTP+SSE transport（deprecated） | ⚪ 不提供，只有 stdio |
| OpenTelemetry `_meta` 透传 | ⚪ 可选项（SHOULD 非 MUST），未实现 |

**结论**：stdio 传输下 `tools` 能力的 `2026-07-28` 要求**已全部实现**，没有硬缺失；
其余是 HTTP 传输、resources/prompts 或 deprecated 特性，本插件不涉及。

#### 再加一层：用模糊测试找"看起来能用、实际不对"的地方

只跑正向用例是找不到下面的缺陷的：它们都在**畸形输入**上才暴露。新增两组模糊测试
（`test/fuzz/protocol-fuzz.test.mjs`、`test/fuzz/tools-fuzz.test.mjs`，纳入 `npm test`），
覆盖 13 种畸形消息、11 种版本值、6 种 `_meta` 形状、100 个混合并发、30 个同工具并发、
全部工具的 `output.render`、以及两个能力组的异常参数。找出并修掉 4 处：

| 缺陷 | 之前（实测） | 现在 |
| --- | --- | --- |
| `_meta.protocolVersion` 传 `null`/`123`/`""` | 被当成"没有版本"→ 当 2025-era 接受 | 声明了却不是非空字符串 → `-32602` |
| `_meta` 本身是字符串 | 同上，静默接受 | `-32602` |
| `initialize`/`ping`/`tools/call` 的结果 | **没有 `resultType`**（规范 MUST 每个结果都有） | 全部带 `"complete"` |
| `hypr_snapshot list` 的 `max: -1` | 静默夹到配置上限并删除文件 | `"max" must be positive` |
| `hypr_wait settle` 的 `intervalMs: -5` | 静默抬到 40 ms，然后跑满整个超时 | 校验为正整数，否则明确报错 |

**关键**：`intervalMs: -5` 会让一次"等像素稳定"从 5 秒超时变成**整整 5 秒满跑**，
而调用方以为自己只是设错了采样间隔——这正是模糊测试才能抓到的"看起来成功了"。

**验证**：单测 **507 项 / 506 通过 / 0 失败 / 1 跳过**；性能 8/8；两组模糊测试全部通过；
真机验收 `all checks passed`。

#### 文档事实审计：把文档钉在源码上

`test/facts/docs-facts.test.mjs`（纳入 `npm test`）不是"生成一次再对比"，而是把文档里的
每个事实**反查源码**：工具名必须存在、工具数必须相等、每个工具的 `action` 与参数必须与
`toolParameters` 一致（不多不少）、`developers.md` 的每个配置路径必须在 `config.js` 里被读到、
`errors.md` 的每个错误码必须真实抛出、每页工具清单必须覆盖全部工具。找出并修掉 3 处：

| 文档错误 | 之前 | 现在 |
| --- | --- | --- |
| `market.en.md` / `market.zh.md` 的首行 | **30 tools**（源码 32） | 32 |
| `hypr_record` / `hypr_bookmarks` / `hypr_history` / `hypr_firefox` 的 action 行 | **完全没有**（生成器只替换不插入） | 每个都列出，并让生成器在缺失时插入 |
| 审计脚本自身 | 正则漏掉含数字的 `A11Y_UNAVAILABLE`（numeronym 里的 11） | 含 `0-9` |

**关键**：生成器原来只 `replace` 已存在的 `- **action**：` 行，四个工具根本没有这一行，
于是它们的 24 个 action 在文档里**一个都没出现**——而源码里全都在。这是"文档缺了一整块"
而不是"写错一个数字"，只有反过来拿源码查文档才能发现。

**验证**：单测 **510 项 / 509 通过 / 0 失败 / 1 跳过**；文档事实审计 **0 issue**；
`gen-docs --check` 通过；性能 8/8；模糊测试全部通过。

- 工具表抽到 `lib/tools/registry.js`，插件与 MCP **共用一份**，不可能一边有一边没有；
- `initialize` / `ping` / `tools/list` / `tools/call`；半帧、通知、未知方法、坏 JSON 都有明确应答；
- **安全不绕过**：`tools/call` 走同一个 `execute` 与 `guard`，破坏性控件仍要 `confirm:true`，
  `safety.*` 照旧生效（实测 `kill` 在 MCP 侧仍返回 `BLOCKED`）。

对照 [MCP 2025-06-18 规范](https://github.com/modelcontextprotocol/modelcontextprotocol)逐条对齐：

| 规范要求 | 之前 | 现在 |
| --- | --- | --- |
| 声明 `outputSchema` 就**必须**返回 `structuredContent` | 32 个工具都声明了 schema，却只回 text（**违反 MUST**） | 每次都返回 `structuredContent`，且与 text 语义相同 |
| 2025-06-18 **移除**了 JSON-RPC 批处理（PR #416） | 数组按"一条一回复"处理，等于保留了已删除的传输 | 返回 `-32600` 并说明这个版本不接受批处理 |
| 收到 `notifications/cancelled` **应**停止且不发响应 | 未处理（长调用无法取消） | 按 request id 中止，**不发响应**，未知 id 忽略 |
| 进度 `notifications/progress`（MAY） | 未实现 | 带 `_meta.progressToken` 时按采样次数上报，**只增不减** |
| stdio 必须能**并发**处理（否则取消读不到） | 串行 `await`：取消排在长调用后面，**ping 也超时 5 秒** | 并发分发，实测取消后 progress 立即停止、ping 20 ms、后续调用正常 |

**实测**（真 bin 进程）：`tools/list` 32 个工具 32 个带 `outputSchema`；`hypr_system` 的
`structuredContent` 与 text 逐字段相等且符合 schema；取消后 progress 只多 1 条（取消前在飞的那次），
被取消的调用**不发响应**，ping 在 20 ms 内返回。

### 3 个静默给错答案的 bug

| bug | 之前 | 现在 |
|---|---|---|
| `hypr_wait mode:"state"` 被当成 `appear` | 控件一直在屏上就报"已变化" | 比较控件自身 flags，没变就**超时** |
| `hypr_wait action:"value"` 按全屏文本匹配 | 别处有这段文字就报"匹配" | 读元素真实值，字段没变就**不匹配** |
| `hypr_snapshot restore` 用裸地址派发 | dispatcher 匹配不到就作用到**当前活动窗口** | 先严格解析成 `address:…`，窗口不在就报错 |

### 顺带

- `hypr_system` 的 reader 把文件系统当第一个参数，工具层一开始把 options 传了进去，
  导致每个读数都答 "cannot read /proc"：已修，并加了"capabilities 说可用、读数就必须可用"的回归测试；
- MCP server 在客户端关闭 stdin 后会**正常退出**（compositor 事件流会一直占着 handle）；
- `dispose` 时事件流的 close 处理器会**重新排一个重连定时器**，请求仍在飞的 socket 也没销毁：
  宿主进程退出前要等这些 handle，现已随释放一起清掉（新增 `test/shutdown.test.mjs` 5 项守住）；
- 桥接在带 `title` 时返回的元素 path **多两层**（实测同一元素 8 位 vs 10 位），
  于是 scoped 读（Firefox 活动标签页）里每个元素都无法 `inspect`，报 "no node at index 0"：
  `active_document` 返回的 offsets 已到 pane 本身，却又并入了 document 自身路径；
- `hypr_wait action:"element"` 原来用名字作 `app` 再带全 path，桥接的 `inspect` 要 `int(app)`，
  于是每轮都失败并重新遍历整棵树：修好后**一次等待从 3054 ms / 24 轮降到 2 ms / 1 轮**，
  8 并发 14 ms、16 并发 31 ms；path 失效时仍会回退到整树查找（新增 `test/a11y-path.test.mjs` 4 项）。

### 常驻桥接：**所有 a11y 工具在真实使用中都是坏的**

这是这一轮最重的一处，也是 490 项测试里一直漏掉的一处：

- `bridge.py` 的 `main()` 一启动就 `install_listener()`，而在这个 Atspi 版本上
  `listener.register()` 会**阻塞**（实测：之后任何请求都不再回应，at-spi 报
  `AT-SPI: Adding match: Connection is closed`），并且反复启停还会把 at-spi 总线的
  match 规则堆到把连接拖断（实测三次运行后 `Couldn't connect to accessibility bus`，
  还留下 3 个 `at-spi2-registryd`）；
- 后果是**常驻桥接一个应用都读不到**：实测 `apps` 返回 `[]`，而一次性 python 返回
  `['waybar']`；于是 `hypr_a11y action:"apps"`、`hypr_app action:"status"` 一直是空，
  而 `test/a11y-stack.test.mjs` 走一次性脚本所以一直是通过的——这正是缺陷藏住的原因；
- 现在监听器**按需安装**（`ensure_event_listener`），失败只报告给要事件的调用方，
  不拖垮 worker；实测 10 轮反复启停每轮都读到 9 个应用，总线不再退化。

### 其它既有缺陷

- `tree` 的缓存键**不含 `withRect`**：`withRect:false` 命中带几何的缓存，
  于是"不要几何"的调用拿到了它没读过的 rect（`test/a11y-cache.test.mjs` 3 项守住）；
- `snapshot.dir` 传非字符串被静默当成"空"，而 `capture.format` 会报 issue：现在一致；
- `test/perf/a11y-perf.test.mjs` 的 `killObs()` 只发 SIGTERM 且只等 6 秒，
  残留的 OBS 会让计时测量无法开始：现在超时后升级 SIGKILL；
- `test/a11y-stack.test.mjs` 假设能自己启动 `clash-verge` / `wps` / `obs` / `thunar`，
  但单实例锁会让第二个进程立即退出：现在检测到已在运行时**跳过并说明原因**，
  绝不为了跑检查去杀掉用户自己的应用。

## 0.5.1

只改文档，不动代码。把两处和源码不一致的地方改对，并把三份说明重写成能和源码逐条对上的版本。

### 修正：README 的分组错了

`hypr_record`、`hypr_bookmarks`、`hypr_history`、`hypr_firefox` 被放在「没有树的时候：像素」这一组里，
可它们都不是像素。`hypr_record` 还在「录屏」和「系统操作」两处各出现一次。现在按功能重排成 13 组：

| 组 | 工具 |
| --- | --- |
| 读屏 | `hypr_read` |
| 动手 | `hypr_input` |
| 知道有什么 | `hypr_state` `hypr_window` `hypr_workspace` |
| 没有树的时候：像素 | `hypr_look` `hypr_capture` `hypr_pixel` `hypr_overview` |
| Firefox 页面 | `hypr_browser` |
| Firefox profile | `hypr_bookmarks` `hypr_history` `hypr_firefox` |
| 其它工具箱的树 | `hypr_a11y` `hypr_tray` |
| 录屏 | `hypr_record` |
| 音频设备 | `hypr_act` 音频部分 |
| 系统操作 | `hypr_act` `hypr_keys` `hypr_exec` `hypr_bar` `hypr_lock` `hypr_clipboard` |
| 观察与等待 | `hypr_wait` `hypr_events` `hypr_app` |
| 布局与显示器 | `hypr_layout` `hypr_monitor` |
| 兜底手段 | `hypr_config` `hypr_lua` `hypr_help` |

### 重写：README 与 market 的介绍

- 每个工具的 **action 数**都从源码数出来（`hypr_act` 54 个、`hypr_window` 29 个、`hypr_browser` 25 个、
  `hypr_a11y` 21 个……），不再手写一个会和源码对不上的数字；
- 每个 action 后面写清它**真的做什么**；
- 实测数据写进文档：录屏三种容器产出可播放文件、2.5 s 上限停在 2667 ms、Firefox profile 上 3610 次访问 /
  1244 条表单 / 654 个 cookie；
- market 两份补上漏掉的 6 个工具（`hypr_app` `hypr_wait` `hypr_events` `hypr_exec` `hypr_lua`
  `hypr_help`），并新增「诚实的边界」一节：`snap` 被 0.57.2 静默忽略、只能列工作区规则、层表面点不了。

### 顺带

`market.en.md` / `market.zh.md` 现在 30 个工具全部提到，`gen-docs --check` 通过。

## 0.5.0

这一版把「能看 Hyprland」扩到「能读整个 Firefox profile」，并修掉 5 个会**静默给错答案**的 bug。

### 新增：Firefox 历史 `hypr_history`

从 `places.sqlite` 读历史，5 个 action。实测这台机器上 **3610 次访问 / 1705 个 URL**。

- `visits` 访问记录，最新在前，`dedupe` 同一 URL 只留最新一次；
- `pages` 按访问次数或 `frecency`（地址栏真实的排序）返回页面；
- `search` 按标题、URL 或站点匹配；`open` 直接打开；`profiles` 列出 profile。
- `since` / `until` 支持 `2h`、`2026-12-01` 两种写法。

### 新增：Firefox profile 的其余部分 `hypr_firefox`

10 个 action，全部实测有真实数据：

| action | 这台机器的实测 |
| --- | --- |
| `session` | **当前打开的标签页**（`mozLz4`：8 字节 magic + 4 字节大小 + **LZ4 raw block**）|
| `formhistory` | **1244 条**，`searchbar-history` → `fcitx5 kagami`、`hyprland` |
| `prefs` | **368 条**，主页 `https://go.itab.link/` |
| `permissions` | **225 条**站点权限 |
| `cookies` | **654 个**（默认**不带 value**：实测里面有 `dsh-auth-` 这类 token）|
| `extensions` | **35 个**，其中 15 个 theme |
| `favicons` | **1263 个**页面图标 |
| `zoom` | **7 条**每站点缩放 |
| `certificates` | 证书覆盖（实测 host 末尾有冒号，已去掉）|
| `profile` | 创建时间 + 9 个文件的清单 |

**纯 JS 解 LZ4**：`lz4` CLI 报 `Error 44: Unrecognized header`（它要 frame header，Firefox 用 raw block），所以自己写了 40 行块解压，处理字面量与回溯、坏的 magic 与越界 offset。

**只读**：每个数据库都是复制后再读，写会和运行中的 Firefox 冲突。密码读不到——`logins.json` 是加密的。

### 新增：动画与工作区规则

`hypr_config` 加 `animations`（**44 条动画，14 条被覆盖**）和 `rules-list`（现有工作区规则）。实测 `hyprctl` 对 `windowrules` / `layerrules` 都回 `unknown request`，所以只能列工作区规则。

### 5 个静默给错答案的 bug

| bug | 之前（实测） | 现在 |
| --- | --- | --- |
| 截图并发**互相覆盖** | 10 次并发只有 **6 个唯一文件** | 独占创建 + 递增后缀，**10/10** |
| 配置项拼错返回 null | `{value: null}`，看不出写错了 | `INVALID_ARGUMENT`（用 `hyprctl getoption` 二次确认，不误报真实项）|
| `maxResults:-1` | **静默返回 1 条** | `INVALID_ARGUMENT` |
| `timeoutMs:-1` | **静默 100 ms** | `INVALID_ARGUMENT` |
| `framerate:-1` | **静默按 60 fps 录** | `INVALID_ARGUMENT` |

前三个和后面两个是同一个根因：`Number(x) || 默认` 加 `Math.max(最小值, ...)`，对**负数**和**非数字**的处理不一致。现在统一走 `optionalInteger()`：0 和缺省用默认，其余非正整数一律报错。

### 其它修复

- `hypr_browser` 的错误缺 code 前缀（唯一一个），现在是 `BROWSER_FAILED: ...`；
- `hypr_tray` 不传 item 时报 `Menu "undefined"`，现在报真实项名；
- `look rectangles: [null]` / `pixel points: [null]` 抛裸 `TypeError`，现在报 `INVALID_ARGUMENT`；
- `bookmarks` / `history` 的 `open` 报告**重定向后的最终 URL**（实测 `wiki.hyprland.org` 会跳到 `wiki.hypr.land`）；
- 录制上限测试从固定 `sleep` 改成轮询，全量并行时不再偶发失败。

### 诚实说明

`hl.dsp.window.snap` 存在但**在 0.57.2 上被静默忽略**：已有窗口、新窗口、加 `float`、`hyprctl keyword windowrule`——五条路径实测都没让窗口动一下。所以 `hypr_window` **没有** snap action，文档也写明了原因，而不是提供一个“假装成功”的 action。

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
