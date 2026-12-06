# 变更记录

本项目遵循语义化版本：`major` 改配置键名、参数语义或 `dsh.bundle`；`minor` 加工具或 action；`patch` 只修 bug。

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
