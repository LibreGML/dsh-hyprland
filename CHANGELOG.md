# 变更记录

本项目遵循语义化版本：`major` 改配置键名、参数语义或 `dsh.bundle`；`minor` 加工具或 action；`patch` 只修 bug。

## 未发布

- **窗口拖拽实测不能用**：`hypr_input { modifiers:['SUPER'], kind:'drag' }` 报 `INVALID_ARGUMENT: "SUPER" is a modifier, not a key` —— 拖拽在任何指针动作之前就失败了，而 `hypr_input` 自己的说明就写着用 `modifiers:['SUPER']` 拖动窗口。`parseKeyCombo` 现在接受纯修饰键（`send_key_state({mods='SUPER', key=''})` 实测可按住）。修好后 200 px 的拖拽只走 35 px，因为窗口跟随指针有自己的缓动、按钮在指针到达的瞬间就松开了；松开前停留 140 ms 后实测 `dx:199, dy:150`（99.5%）。
- `window.drag` 的说明改正：无参调用**可以**进入拖动（`ok=true`），带窗口参数才返回 nil；完整拖拽用 `hypr_input kind:'drag'`。
把 `hypr_help` 承诺却没实现的 dispatcher 补齐，并让文档从源码派生：

- `window.bring_to_top`、`window.toggle_swallow`、`group.lock_active`、`cursor.move_to_corner`、`event`、`global`、`force_renderer_reload`、`force_idle`、`release_input_capture`、`no_op`、`submap`、`pass` 在 `hypr_help` 里写着，却没有任何工具的 action 能调用：**AI 照着参考文档调用必然失败**。现在分别落在 `hypr_window`、`hypr_input`、`hypr_config`、`hypr_events`、`hypr_exec` 的 action 上。
- `window.fullscreen_state` 在 0.57.2 上任何参数形态都返回 nil（实测 5 种），改成从窗口列表读状态。
- `hypr_state` 的 `animations` / `workspacerules` 已实现却不在 `what` 枚举里，`decorations` / `globalshortcuts` 连读取函数都没有：现在四个都能读。
- `getprop` 缺失（`set_prop` 有写无读）、`switchxkblayout` 缺失（键盘布局）、`dismissnotify` 缺失（关闭通知）：现在分别是 `hypr_window get_prop`、`hypr_act keyboard-layout`、`hypr_act dismiss-notification`。
- `hl.dsp.global` 实测**不改变** `globalshortcuts`（等 0/500/2000 ms 都一样，换新名字也一样）：它是单向请求，应用通过 GlobalShortcuts portal 自己注册。返回值不再报 `registered`，改成 `requested` + `appeared:false` + `note`。
- `window.drag` 实测 `hl.dispatch` 返回 null（它要延续已有的拖动），`hypr_help` 现在写明不能独立调用、改用 `hypr_input kind:"drag"`。
- `hl.dsp` 的参数形态不对时**不报错而是返回 nil**：`bring_to_top` / `toggle_swallow` 无参，`cursor.move_to_corner` 要 table，`force_idle` 要数字。这些都是实测确认后才写进工具。
- `hypr_input` 里 `button` / `steps` / `durationMs` 各声明两次，后一个覆盖前一个（参数 32 → 29）。
- 清掉 8 个死导出：`mappedLibraries`、`configPath`、`runDispatch`、`dispatchReport`、`optionalNumber`、`wlArray`、`readString`、`assertConnection`。
- 计数随源码增长：`hypr_state` 的 `what` 19 → 23，`hypr_window` 的 action 24 → 29，`hypr_act` 45 → 48，`hypr_exec` 2 → 6，`hypr_config` 9 → 11，`hypr_events` 2 → 3。
- 文档全部改成从源码派生：工具数、套件数、action 行、参数表、用途行、错误码的「谁抛」、符号数、README 的 action 行、市场简介的功能列表。`npm run docs` 写，`npm run docs:check` 只报告漂移并以 1 退出。
- 新增 8 个文档测试：一个工具、一个 action、一个参数、一个错误码或一套脚本变化而文档没跟上时直接失败。

## 0.3.2

两套新测试把应用栈与托盘挖到的问题修掉：

- **应用栈判定**：一个应用的无障碍树并不是在每种 toolkit 上都同样可达——Qt Widgets 暴露控件，WebKitGTK 暴露 DOM，CEF 默认什么都不暴露。栈现在由**进程实际加载的库**判定（`/proc/<pid>/maps`，不启 `ldd` 子进程），toolkit 只做兜底确认；OBS 同时链接 `libQt6Widgets` 与内嵌 `libcef`，Qt Widgets 必须先于 CEF 判定，否则 OBS 被当成 Electron 页面报 0 节点。`hypr_state { what:['apps'] }` 每项带 `stack` `channel` `stackReason`，`hypr_a11y` 按通道路由，读不到时返回 `blocked` + note，**绝不返回空树**。
- **托盘菜单**：托盘图标是状态通知项（status notifier），菜单由应用通过 DBus 拥有，工具栏合成点击只能点到达栏的托盘部件，应用自己的菜单（Clash Verge、Qt / GTK 托盘程序）永远弹不出来。新增 `hypr_tray`：`status` 列出每项与菜单路径，`menu` 读 dbusmenu 条目（id / 标签 / 深度 / 是否可用 / 是否勾选），`click` 按标签触发一项（id 每次读都会重建，所以跨调用按标签命名）。
- 托盘 runner 改成可注入，34 个用例不再起子进程。

## 0.3.1

三个真机验证挖出的缺陷：

- `hypr_workspace { action:'change_id' }` 按名字匹配工作区，而该 dispatcher 要的是 id：目标工作区存在时也报「找不到」。现在按 id 匹配。
- `hypr_keys { action:'press' }` 能回放运行时 `hl.bind` 加的绑定，但 `j/binds` 只存一个参数索引、不是命令：以前返回 `ok` 但什么都没跑。现在报 `NOT_SUPPORTED` 并解释原因。
- `hypr_keys` 执行用户脚本时，一个会关窗口、断网或锁屏的脚本被当成无害动作直接跑。现在破坏性脚本需要 `confirm: true`。
- `hypr_act { action:'launcher', pick:true }` 返回 `ok` 而不看结果：Return 只运行高亮项，所以现在报 `accepted`（Return 已用、launcher 已关）与 `launched`（真的出现了新窗口），两者都没有时让人自己看屏幕，不要相信过滤结果。

## 0.3.0

新增两套真机验证脚本（`scripts/reversible-verify.mjs` 18 项、`scripts/roundtrip-verify.mjs` 11 项），每一项都用**独立的真相来源**（wpctl、brightnessctl、rfkill、swaync-client、awww、hyprctl、文件系统）核对“确实变了”和“确实还原了”，再把挖出的缺陷修掉：

- `hypr_window` 调用 `actionFailureCode` 却没有 import：**任何被拒绝的窗口操作都抛 `ReferenceError`** 而不是映射后的错误码（0.2.1 引入的回归）。
- `group_toggle`/`group_move` 丢弃 `into_group`/`into_or_create_group`/`out_of_group`：`hl.group.toggle` 只接受窗口，方向参数属于 `hl.window.move`，被静默丢掉后窗口进出的是“碰巧所在”的组。
- `hypr_keys { action:"list" }` 只读配置文件：运行时 `hl.bind` 加的键在列表里**根本不存在**。现在把 `j/binds` 合并进来并标 `source:"runtime"`。
- 组合键匹配按字符串比：`ALT + SUPER + F17` 与 `SUPER + ALT + F17` 视为不同。现在按修饰键集合归一化。
- 运行时 bind **无法回放**（`j/binds` 只存一个参数索引，不是命令）：以前返回 `ok` 但什么都没跑，现在报 `NOT_SUPPORTED` 并解释原因。
- `hypr_a11y { action:"find" }` 的 `interface` 过滤**永远匹配不到**：过滤在 `interfaces` 填充之前执行。
- `hypr_a11y` 的节点操作（`set-text`/`type`/`value`/…）在没有选择器时会**对任意应用的首个节点动手**，且返回 `ok:true`；现在缺选择器报 `INVALID_ARGUMENT`。
- `hypr_a11y set-text` 在节点不可编辑时返回 `ok:true` 同时带 `code:"NOT_EDITABLE"`（自相矛盾）；现在 `ok` 表示“已写入”、`verified` 表示“读回验证”，两者分开。
- 多个同名应用实例无法区分（`find` 的 path 只对某一个实例有效）：选择器新增 `pid`。
- `hypr_act { action:"screenshot", path }` 忽略给定路径，一律写进插件缓存；现在按给定路径写。

## 0.2.4

新增两个静态契约测试（`test/contract.test.mjs`），并把它们挖出的问题修掉：

- **每个声明的参数都必须被读取**、**每个声明的 action 都必须有分支**。这两条把 0.2.2–0.2.3 的全部缺陷形态固化成回归条件。
- `hypr_wait` 的 `role` 参数从未读取：按角色等待会和整屏文字匹配。已接入。
- `hypr_a11y` 的 `roles` 按**精确相等**过滤，而文档写的是子串：`role:"push button"` 一条都匹配不到（节点真实角色是 `button`）。改成子串匹配，`hypr_wait { role }` 一并受益。
- `hypr_input { target:"el:3:7" }` 是技能文档里的标准调用，但 `action` 被声明为必填，实测直接报 `"action" must be a non-empty string`。现在给了 element id 就默认 `activate`。

## 0.2.3

对每个工具的每个 action 做覆盖调用，又挖出八个真实缺陷：

- `hypr_exec { action:"notify" }` **从来没成功过**：Lua 片段里是 `\\n`（转义过的反斜杠 + n），Hyprland 收到裸反斜杠报 `unexpected symbol near '\'`。现在是真的换行。
- `hypr_a11y { action:"scroll-to" }` 在任何方向都失败：桥里写死 `Atspi.ScrollType.LEFT/TOP/…`，而这台机器的 atspi 只有 `LEFT_EDGE/BOTTOM_EDGE/…`。现在按名称存在性查找。
- `hypr_wait { action:"a11y" }` **永远**报 `Unknown wait action`：这个值在 enum、描述和帮助里都有，但没有分支处理它；它的 `app` 参数也从未被读取。现在与 `text` 共用分支并支持 `mode:"gone"`。
- `hypr_act { action:"launcher", launcher:"run" }` 静默按 `drun` 打开：helper 读的是 `options.mode`，工具却把参数叫 `launcher`，值被丢掉。
- `hypr_browser` 的 `full` 参数从未读取：带 `query` 时永远被过滤。
- `hypr_read { target:"window" }` 从未读取：结果永远标 `screen`。
- `hypr_input` 的 `verify` 从未读取。
- AT-SPI 桥在连续遍历 Firefox 的 `tables` 时偶发崩溃（libatspi 内部），只重启一次仍可能再次死在首秒内；现在有界重试 3 次并退避。

## 0.2.2

健壮性审计中修掉的五个真实缺陷（每个都在真实会话中复现过）：

- `hypr_input` 的未知 `action` 返回 `TypeError: Cannot read properties of undefined`，且在此之前已经连上了 virtual pointer。现在先校验 action，报 `INVALID_ARGUMENT` 并列出可用值。
- `hypr_browser` 的未知 `action` 先尝试连接浏览器，再报 `BROWSER_FAILED`，把参数错误说成浏览器故障。现在先校验。
- `hypr_config { action:"set" }` 写一个不存在的配置项时返回 `applied: true`（Hyprland 的 Lua 配置管理器接受写入，只是 `get_config` 读回 nil）。现在读回校验，不存在则报 `INVALID_ARGUMENT`。
- `hypr_read { app:"kitty" }` 实际读的是**当前活动窗口**（firefox），却把结果标成 `app: "kitty"`。现在 `app` 会选中该应用的窗口，找不到时报 `INVALID_ARGUMENT` 并列出正在运行的 class。
- grim 的失败信息无条件附带 “Install grim, or …”，即几何不落在任何输出上时也在让人安装 grim。现在只有二进制缺失时才给安装提示。

## 0.2.1

修掉三个真实缺陷（都在真实会话中复现后定位）：

- `hypr_input` 的绝对指针移动在 x ≥ 200 时稳定落在 x-1：坐标归一化到 1/65535 后被合成器向下取整。现在瞄准像素中心，10/100/500/1000/1500 五个位置与三个 y 位置全部落在请求的像素上。
- **窗口选择器解析失败时会作用到当前活动窗口**：Hyprland 的 dispatcher 在 selector 匹配不到时对活动窗口执行，而工具把调用者的字符串原样传下去并报告成功。`hypr_window`（含 close/kill/float/move/resize）、`hypr_workspace { action:"move_window" }`、`hypr_input` 的 `window` 现在都先解析成 `address:0x…`，匹配不到报 `WINDOW_NOT_FOUND`，不再动别的窗口。
- `hypr_look` 的 `probe` 会读到光标：采样用的是包含光标的截图，指针恰好压在采样点上就换了颜色。现在采样用不含光标的截图，图像才用带光标的那张。

## 0.2.0

修掉九个功能性缺陷：

- `hypr_input { target }` 现在能作用于网页元素：来自 `hypr_read` 的 DOM id 会转交浏览器会话点击，不再永远返回 `STALE_ELEMENT`。
- `hypr_browser` 的 `click`/`check`/`hover` 收到无障碍元素 id 时转交 `hypr_a11y`，两个工具的 id 可以互用。
- `hypr_browser` 的 `detach` 先等 `session.end` 再关 socket；之前丢帧会让 Firefox 的会话槽位占住，下一个客户端拿到 `BROWSER_BUSY`。
- `service.dispose()` 关闭常驻 AT-SPI 桥；之前每次重载插件留下一个 python 进程。
- `hypr_look`/`hypr_capture` 的 `region` 自动选择 `target:"region"`；与其它 target 同时给出时报 `INVALID_ARGUMENT`，不再静默返回整屏。
- `hypr_capture` 的 `scale` 先校验 0.05–1，越界报 `INVALID_ARGUMENT` 而不是等 grim 报编码错误。
- `hypr_state` 的未知分区报 `INVALID_ARGUMENT` 并列出可用分区，不再静默返回空对象。
- 窗口选择器接受 `hypr_state` 直接给出的裸地址（`0x55…`），与 `hypr_exec` 一致。
- 窗口找不到时报告 `WINDOW_NOT_FOUND` 并去掉 Lua 的 `=[C]:-1:` 前缀，不再泄漏 chunk 位置。
- `hypr_keys { action:"press" }` 的成功返回带 `ran: true`。

文档：新增 `scripts/gen-docs.mjs`（派生 index.json / modules.md / symbols.md，`--check` 供 CI 用）与 `test/docs.test.mjs`（文档与源码不一致即失败）。

## 0.1.1

- 修：`hypr_browser` 的一次失败握手不再占住 Firefox 的 BiDi 槽位（每次重试漏一个连接，越重试越占用）。
- 文档：新增 9 个派生文档（`docs/tools.md`、`modules.md`、`symbols.md`、`errors.md`、`developers.md`、`marketplace.md`、`index.md`、`llms.txt`、`index.json`）。
- 打包：只发布这 9 个文档文件；`docs/ecosystem` 与 `docs/wiki` 不再进入 tarball（一度从 132 个文件膨胀到 38,782 个）。

## 0.1.0

首次发布。

- 25 个 `hypr_*` 工具：读屏幕、注入输入、驱动 Firefox 页面、排布窗口与工作区、系统动作、等待与观察。
- `hypr_read` 优先走 Firefox DOM，退回 AT-SPI；元素 id 由注册表发放并在点击前复验。
- `hypr_browser` 通过 WebDriver BiDi 驱动页面：`click` 由真实指针动作触发并用 DOM 变更校验，`fill` 读回相等才报 `verified`。
- `hypr_act` 的 `history` 是内存里的语义动作日志（破坏性点击前带文字快照），`undo` 只回退本插件写进页面的旧值。
- 默认关闭的五个安全门：`safety.allowExit`、`allowKill`、`allowUnlock`、`allowPower`、`allowBulkSelect`。
- `browser.allowEval` 默认开启，`hypr_browser { action: "evaluate" }` 无需配置。
- 仅限 Linux：`dsh.bundle.platforms: ["linux"]`；无 Hyprland 实例时拒绝加载并说明原因。
