# 开发者指南

> 与源码同步的手工文档：分层不变量、可执行的检查、配置默认值全表、加一个工具的清单、发版流程。
> 派生文档见 [modules.md](./modules.md)、[tools.md](./tools.md)、[symbols.md](./symbols.md)、[errors.md](./errors.md)。

## 1. 分层与不变量

```
core → hypr / wayland / a11y / browser / safety → desktop → tools → index
```

四条不变量，每条都能用一条命令验证：

| 不变量 | 检查命令 |
| --- | --- |
| `lib/core/` 不导入上层 | `grep -rn "from '\.\./" lib/core/` 无输出 |
| `lib/tools/` 不被下层导入 | `grep -rn "tools/" lib --include=*.js \| grep -v "^lib/tools/\|^lib/index.js"` 无输出 |
| 只被 `lib/index.js` 引用工具 | `grep -rln "from './tools/" lib \| grep -v "lib/index.js"` 无输出 |
| 两个聚合层可独立加载 | `node --input-type=module -e "await import('./lib/core/index.js'); await import('./lib/desktop/index.js')"` |

## 2. 每个模块的形状

1. 文件头一段 `/** … @module dsh-hyprland/<层>/<名> */`：说明**为什么**存在，不是复述函数名。
2. 导出函数带 `@param` / `@returns`，返回对象写清字段含义。
3. 失败一律 `fail(Code.X, '原因') `，不抛裸 `Error`；`Code` 只能新增、不能改语义。
4. 副作用（socket、进程、文件）集中在少数模块：`lib/hypr/client.js`、`lib/hypr/events.js`、`lib/a11y/client.js`、`lib/browser/transport.js`、`lib/desktop/capture.js`、`lib/desktop/act.js` 的 `run`。

## 2.5 栈判定（`lib/core/app-stack.js`）

一个应用的无障碍树并不是在每种 toolkit 上都同样可达：Qt Widgets 暴露控件，WebKitGTK 暴露 DOM，CEF **默认什么都不暴露**。猜栈是空树的根源，所以栈由**进程实际加载的库**判定（`/proc/<pid>/maps`，不启 `ldd` 子进程），toolkit 只做兜底确认。

| 事实 | 判定的栈 | 通道 | 能读树 |
| --- | --- | --- | --- |
| `libQt[56]Widgets.so`（**先于内嵌 CEF**） | `qt-widgets` | `atspi` | ✅ |
| `libcef.so` | `electron` | `cef-atspi` | ⚠️ 需 `a11y:true` |
| `libwebkit2gtk-` | `tauri` | `gtk-chrome+pixels` | ❌ 只有 GTK chrome |
| `libgtk-4.so` | `gtk4` | `atspi` | ✅ |
| `libgtk-3.so` | `gtk3` | `atspi` | ✅ |
| toolkit 是 `Qt`（库判不出） | `qt-widgets` | `atspi` | ✅ |
| 都不匹配 | `unknown` | `pixels` | ❌ 明确说读不到 |

**顺序有讲究**：OBS 同时链接 `libQt6Widgets.so` 内嵌 `libcef.so`，Qt Widgets 必须**先于** CEF 判定，否则 OBS 被当成 Electron 页面报 0 节点。

- 数组是 `SIGNATURES`（JS）和 `_STACK_SIGNATURES`（python），两者顺序一致。
- 加一类栈：两个数组同时加一条，并在 `CHANNEL` 里加通道；`channelReadsTree` 与 `channelHint` 决定"能不能读"与"读不到怎么办"。
- `hypr_state { what:['apps'] }` 每项带 `stack` `channel` `stackReason`；`hypr_a11y` 按 `channel` 路由，读不到时返回 `blocked` + `note`，**绝不返回空树**。
- 本机实测：OBS 306 节点、WPS 可读、Clash Verge 返回 blocked、微信主窗口不链接 atk/atspi（永远 unknown）。

## 3. 配置默认值（`lib/core/config.js`）

| 键 | 默认 | 取值 | 说明 |
| --- | --- | --- | --- |
| `instance` | `''` | 字符串 | Hyprland 签名，留空自动发现 |
| `runtimeDir` | `''` | 路径 | 留空用 `XDG_RUNTIME_DIR` |
| `waylandDisplay` | `''` | 字符串 | 留空自动发现 |
| `timeouts.socket` | 2000 | 100–60000 | S1 请求超时（ms） |
| `timeouts.lua` | 3000 | 250–60000 | Lua 执行超时（ms） |
| `timeouts.capture` | 6000 | 500–60000 | 截图超时（ms） |
| `timeouts.spawn` | 10000 | 1000–120000 | 子进程超时（ms） |
| `events.buffer` | 500 | 50–5000 | 保留的事件条数 |
| `events.reconnectMinMs` | 250 | 50–60000 | 事件流重连最小退避 |
| `events.reconnectMaxMs` | 5000 | 250–120000 | 事件流重连最大退避 |
| `input.enabled` | **true** | 布尔 | 关掉后不注入指针与键盘 |
| `capture.format` | `jpeg` | jpeg/png/webp | 截图格式 |
| `capture.quality` | 80 | 1–100 | 编码质量 |
| `capture.scale` | 1 | 0.05–1 | 输出缩放 |
| `capture.dir` | `''` | 路径 | 留空用插件缓存目录 |
| `capture.maxBytes` | 8388608 | 1024–64M | 超过即失败 |
| `capture.attach` | `auto` | auto/always/never | 模型支持图片才附图 |
| `capture.keepFiles` | 50 | 0–1000 | 缓存保留张数 |
| `viewer.enabled` | true | 布尔 | 实时查看器 |
| `viewer.fps` | 5 | 1–30 | 查看器帧率 |
| `viewer.scale` | 0.5 | 0.1–1 | 查看器缩放 |
| `viewer.quality` | 60 | 1–100 | 查看器质量 |
| `keys.config` | `''` | 路径 | 留空自动发现你的 Hyprland 配置 |
| `a11y.enabled` | true | 布尔 | 无障碍总开关 |
| `a11y.allowWrite` | true | 布尔 | 允许写（set-text / type） |
| `a11y.allowRelaunch` | true | 布尔 | 允许带 a11y 重启应用 |
| `a11y.autoEnable` | true | 布尔 | 自动桥接新应用 |
| `a11y.python` | `python3` | 路径 | 桥进程解释器 |
| `a11y.timeoutMs` | 8000 | 500–60000 | 桥请求超时（ms） |
| `browser.enabled` | true | 布尔 | Firefox 桥总开关 |
| `browser.port` | 9222 | 1024–65535 | Remote Agent 端口 |
| `browser.profile` | `''` | 路径 | 留空自动发现 |
| `browser.allowRestart` | true | 布尔 | 允许 `enable` 重启 Firefox |
| `browser.allowEval` | **true** | 布尔 | `evaluate` 默认可用 |
| `browser.timeoutMs` | 15000 | 1000–120000 | 会话操作超时（ms） |
| `browser.settleMs` | 500 | 100–5000 | 点击后等待（ms） |
| `record.enabled` | true | 布尔 | 录屏总开关，关掉报 `BLOCKED` |
| `record.dir` | `''` | 路径 | 留空用 `$XDG_VIDEOS_DIR` 或 `~/Videos` |
| `record.format` | `mp4` | mp4/mkv/webm | 容器格式，未知即 `INVALID_ARGUMENT` |
| `record.framerate` | 60 | 1–240 | 帧率 |
| `record.codec` | `auto` | 字符串 | `auto` 按格式选编码器 |
| `record.audio` | false | 布尔 | 是否同时录音频 |
| `record.audioDevice` | `''` | 字符串 | 留空用默认 sink 的 monitor |
| `record.maxDurationMs` | 0 | 0–86400000 | 0 表示不限，到点自动停 |
| `record.maxBytes` | 0 | 0–64G | 0 表示不限，超过报 `CAPTURE_TOO_LARGE` |
| `record.stopTimeoutMs` | 10000 | 1000–60000 | SIGINT 后等待时长，超时升级 SIGTERM→SIGKILL |
| `record.recordWarnMs` | 5000 | 1000–60000 | 轮询输出文件大小的间隔 |
| `snapshot.dir` | 插件缓存 | 路径 | 空表示 `<cache>/dsh-hyprland/snapshots`，与 ledger、captures 同根 |
| `snapshot.max` | 20 | 1–200 | 保留的快照文件数，超出时先删损坏的、再删最旧的 |
| `snapshot.restoreTimeoutMs` | 10000 | 1000–120000 | 恢复每个窗口的超时（ms） |
| `perf.stateCacheMs` | 150 | 0–5000 | 状态缓存窗口（ms） |
| `perf.captureCacheMs` | 200 | 0–5000 | 截图缓存窗口（ms） |
| `perf.rssWarnMb` | 120 | 32–4096 | 内存预警（MiB） |
| `safety.allowExit` | **false** | 布尔 | 退出 Hyprland |
| `safety.allowKill` | **false** | 布尔 | SIGKILL 窗口 |
| `safety.allowUnlock` | **false** | 布尔 | 清除活锁屏 |
| `safety.allowPower` | **false** | 布尔 | suspend / poweroff / reboot |
| `safety.allowBulkSelect` | **false** | 布尔 | 表头全选在 >1 行时不算破坏性 |
| `safety.restoreOnStart` | true | 布尔 | 启动时恢复上次被杀的运行时改动 |
| `dryRun` | false | 布尔 | 只报告不执行 |

**默认关闭的只有五项**：`safety.allowExit`、`safety.allowKill`、`safety.allowUnlock`、`safety.allowPower`、`safety.allowBulkSelect`。
`safety.confirmDestructive` 与 `safety.requireVerified` **不存在**：破坏性控件永远要求 `confirm: true`，`hypr_browser` 的写入永远校验。

## 4. 加一个工具的清单

1. **能力函数**：在 `lib/desktop/`（或对应层）写纯函数，失败只用 `Code` 报错。它可以读已规范化的 `service.config`（超时、`dryRun`、`safety.*` 开关），但不自己解析原始配置——那是 `lib/core/config.js` 的 `normalizeConfig` 的唯一职责。
2. **工具定义**：`lib/tools/<名>.js`，导出 `create<Name>Tool(toolkit)`；参数用 `toolParameters`，输出用 `OUTPUT_SCHEMA` + `renderValue`，执行体包在 `guard(async () => …)` 里。唯一例外是 `createHelpTool()`：它只读内置参考文本，不访问桌面，所以不需要 `toolkit`（调用处仍传了参数，多传的参数会被忽略）。
3. **注册**：在 `lib/index.js` 的 `tools` 数组里加一行。工具数不用手改：`npm run docs` 会从源码重算，`test/registration.test.mjs` 与 11 个文档测试会指出漏改的那一页。
4. **配置**：若需要开关，只在 `lib/core/config.js` 的 `normalizeConfig` 加键。README 的 YAML 配置段和 `docs/developers.md` 的默认值表各加一行（README 是 YAML 块，developers 是表格）；`npm run docs` 会把 26 个工具引用的计数一起重算。
5. **错误**：只新增 `Code`，并在 `docs/errors.md` 补一行「含义 / 谁抛 / 怎么办」。
6. **文档**：跑 `npm run docs`，让它从源码重写 `tools.md`、`modules.md`、`symbols.md`、`index.json` 以及每份文档里引用的计数；`npm run docs:check` 只报告漂移并以 1 退出。
7. **测试**：单元测试放 `test/<名>.test.mjs`；需要真实会话的放进 `scripts/acceptance.mjs` 或 `scripts/live-verify.mjs`。

## 5. 测试与验证

| 入口 | 覆盖 | 需要 |
| --- | --- | --- |
| `node --test test/` | 159 个单元测试 | 无 |
| `node scripts/smoke.mjs` | 只读连通性 | Hyprland |
| `node scripts/acceptance.mjs` | 49 个真实窗口场景 | Hyprland + GTK/Qt |
| `node scripts/live-verify.mjs` | 41 个严格场景 | Hyprland + Firefox |
| `node scripts/full-verify.mjs` | 42 项逐工具核对 | Hyprland + Firefox |
| `node scripts/browser-verify.mjs` | 22 个页面桥场景 | Hyprland + Firefox（自带 fixture） |
| `node scripts/bench.mjs --enforce` | 延迟预算 | Hyprland |

测试断言只允许**收紧**，不允许为了通过而放宽；真实会话的断言必须回合成器复核，不用模拟对象。

## 6. 发版

```bash
node --test test/ && node scripts/smoke.mjs
npm version minor -m "v%s"
git push origin master --tags
npm publish --access public
```

- `patch`：只修 bug；`minor`：加工具或 action；`major`：改配置键名、参数语义或 `dsh.bundle`。
- 市场里安装的用户取的是 **master 最新提交**（目录条目是 `url` 指向仓库），所以推送即生效；npm 只服务 `dsh plugin add dsh-hyprland` 的用户。
- 只有改 `data/plugins/LibreGML__dsh-hyprland.yml` 的字段（`description`、`category`、`icon`、`url`）时才需要再开一次目录 PR；文件名必须与 `url` 推出的 slug 一致。
- 目录条目的 `description` 含 `": "` 时必须加引号，否则 YAML 解析失败——本地先验证：

```bash
node -e "require('js-yaml').load(require('fs').readFileSync('data/plugins/<owner>__<repo>.yml','utf8'))"
```

## 7. 重新生成派生文档

```bash
node scripts/gen-docs.mjs          # 写全部派生文档
node scripts/gen-docs.mjs --check  # 只报告漂移，不写；退出码 1 表示有页面落后
```

**派生的是这些**，改源码后重跑即可，不要手改：

| 文件 | 派生内容 |
| --- | --- |
| `docs/index.json` | 模块、工具、每个参数的名称/类型/必填/取值、每个工具用到的错误码 |
| `docs/modules.md` | 分层表、每层职责与依赖、每模块的导出与依赖 |
| `docs/symbols.md` | 每个导出符号 → 文件、每个文件 → 导出、入口点 |
| `docs/tools.md` | 一览表（action 数 / 参数数 / 源码），正文小节手写 |
| `README.md` / `README.zh.md` | 工具数、套件数、`TOOLS-` 徽章 |
| `docs/llms.txt` | 工具数、`## The N tools` 标题 |
| `docs/index.md` / `docs/errors.md` | 工具数、错误码数 |
| `locale/en.json` / `locale/zh.json` | 市场简介里的工具数 |
| `package.json` | `description` 里的工具数（市场列表读到的那一行） |

**计数只有一个来源**：`index.tools.length`、`lib/core/errors.js` 的 `Code`、`SUITES`。页面里的数字由 `countDocs()` 与 `toolsDoc()` 写回，所以加一个工具、一个错误码或一套脚本时，**每份提到计数的文档都会跟着变**；漏掉的页面由 `--check` 点名，`test/docs.test.mjs` 让 CI 失败。

`docs/tools.md` 的正文小节、`docs/developers.md`、`docs/marketplace.md`、`CHANGELOG.md` 是手写的：改参数语义时同步更新，但**数字不要手填**。

## 8. 不该做的事
