# 工具参考

> 26 个工具的用途、参数、返回值与拦截条件。参数与实际默认值来自 `lib/tools/*.js` 与 `lib/core/config.js`。
> 加粗的默认值是**默认关闭**的项，需要显式打开或显式确认。

## `hypr_a11y`

- **用途**：读取和操作 GTK / Qt / Firefox 的无障碍树：apps / tree / find / text / tables / ensure / inspect / activate / set-text / type / value / select / focus / scroll-to / links / link-targets / table / document / attributes / hover / wait
- **action**：—
- **参数**：app、role、query、state、interface、depth、maxNodes、index、path、actionName、active、text、replace、value、selected、all、clear、bands、limit、maxRows、enable、mode
- **返回**：元素列表（role/name/text/rect/actions/state/interfaces）、文本行（阅读顺序、含 rect）、表格（表头+行）
- **默认与拦截**：应用必须已桥接；未桥接时 `ensure` 返回 `content:false` 与需要的环境变量
- **源码**：`lib/tools/a11y.js`

## `hypr_app`

- **用途**：应用层面的能力：status（含无障碍/浏览器/OCR 状况）、enable、disable、env-for、relaunch、probe-webview、capabilities
- **action**：status / enable / disable / env-for / relaunch / probe-webview
- **参数**：action、name、toolkit、args、host、port
- **返回**：应用名、pid、命令、环境；`capabilities` 报告 a11y.content / browser / ocr 三段
- **默认与拦截**：relaunch 受 `a11y.allowRelaunch` 限制
- **源码**：`lib/tools/app.js`

## `hypr_bar`

- **用途**：读取和控制状态栏（waybar/polybar）层表面
- **action**：status / toggle / reload
- **参数**：action: status / toggle / reload
- **返回**：每个 bar 层的几何与模块文字；toggle 返回是否真的变了
- **默认与拦截**：没有状态栏时报告 0 个层
- **源码**：`lib/tools/bar.js`

## `hypr_browser`

- **用途**：通过 WebDriver BiDi 读取和操作 Firefox 页面：status / enable / attach / detach / tabs / select / open / reload / back / forward / text / find / tables / click / fill / type / key / select-option / check / scroll / hover / wait / prompt / evaluate
- **action**：—
- **参数**：port、profile、confirm、force、url、tab、query、role、index、id、text、value、key、mode、deltaX/deltaY、maxLines、maxElements、expression、accept、timeoutMs
- **返回**：text 返回阅读顺序文字；find 返回带 id 的元素；click/fill 返回 `verified`；status 返回 agent/firefox/profile/tabs
- **默认与拦截**：`enable` 需 `confirm:true`（会重启 Firefox）；破坏性控件需 `confirm:true`；`evaluate` 默认允许
- **源码**：`lib/tools/browser.js`

## `hypr_capture`

- **用途**：截图并给出精确像素↔逻辑坐标映射
- **action**：—
- **参数**：target、monitor、window、region、scale、native_scale、format、quality、attach、save、path
- **返回**：图片 + `frame` + `scale`
- **默认与拦截**：超过 maxBytes 失败；`save:false` 不落盘
- **源码**：`lib/tools/capture.js`

## `hypr_clipboard`

- **用途**：读写 Wayland 剪贴板与 cliphist 历史
- **action**：get / set / paste / history / decode / types
- **参数**：action: get / set / paste / history / decode / types；text、window、limit、method、id、primary
- **返回**：当前文本或历史条目
- **默认与拦截**：`paste` 后会在客户端读取前保持剪贴板，避免丢字
- **源码**：`lib/tools/clipboard.js`

## `hypr_config`

- **用途**：读取和修改 Hyprland 运行时配置、规则、按键绑定
- **action**：—
- **参数**：action: get/set/describe/rules/bind/unbind/binds/reload/errors 及对应字段
- **返回**：选项当前值、规则列表、绑定列表
- **默认与拦截**：所有改动进 ledger 可撤销；不写 `~/.config/hypr`
- **源码**：`lib/tools/config.js`

## `hypr_events`

- **用途**：读取或等待 Hyprland 事件流
- **action**：recent / wait
- **参数**：action: recent / wait；name、match、limit、timeoutMs、snapshot
- **返回**：事件列表或匹配到的单个事件
- **默认与拦截**：超时返回 `matched:false`，不是错误
- **源码**：`lib/tools/events.js`

## `hypr_exec`

- **用途**：启动应用（经合成器）或发通知
- **action**：run / notify
- **参数**：action: run / notify；command、argv、env、rules、wait、text、durationMs、icon
- **返回**：启动后的 pid 或窗口快照
- **默认与拦截**：命令失败会带 stderr 返回
- **源码**：`lib/tools/exec.js`

## `hypr_help`

- **用途**：内置参考文档
- **action**：—
- **参数**：topic: all/computer/pointer/coordinates/dispatchers/rules/events/selectors/layouts
- **返回**：对应主题的文本
- **默认与拦截**：未知主题返回可用主题列表
- **源码**：`lib/tools/help.js`

## `hypr_input`

- **用途**：注入真实输入：指针、键盘、滚动
- **action**：—
- **参数**：action: pointer / key / text / scroll；kind、at、target、from/to、modifiers、keys、text、steps、intervalMs、value
- **返回**：执行结果；带 `target` 时返回 `verified` 与前后状态
- **默认与拦截**：设备 id 过期返回 `STALE_ELEMENT`；破坏性控件需 `confirm:true`
- **源码**：`lib/tools/input.js`

## `hypr_keys`

- **用途**：读取 owner 的 Hyprland 配置、按键列表与用户脚本，并执行绑定
- **action**：configs / list / press / scripts / script
- **参数**：action: configs / list / press / scripts / script；config、combo、query、script、args、limit、confirm
- **返回**：绑定描述、脚本列表、执行结果
- **默认与拦截**：破坏性绑定需 `confirm:true`
- **源码**：`lib/tools/keys.js`

## `hypr_layout`

- **用途**：读取、设置与调整布局
- **action**：—
- **参数**：action: state / set / message / scroll / help；layout、workspace、message、direction、columns
- **返回**：每个工作区的布局、执行结果
- **默认与拦截**：未知 layoutMsg 返回 `HYPRLAND_ACTION_FAILED` 并附带合成器原文
- **源码**：`lib/tools/layout.js`

## `hypr_lock`

- **用途**：会话锁状态与锁定/清除
- **action**：status / lock / clear
- **参数**：action: status / lock / clear；grace、command
- **返回**：是否锁定、锁屏客户端、覆盖层
- **默认与拦截**：活锁屏下 `clear` 需 `safety.allowUnlock`
- **源码**：`lib/tools/lock.js`

## `hypr_look`

- **用途**：带标注网格与光标的放大视图：monitor / window / region / all；可加 markers、rectangles、measure、probe、tiles
- **action**：—
- **参数**：zoom: 1–8；grid/gridStyle/gridStep；decorate；maxEdge；cursor；quality；format
- **返回**：图片 + `frame {x,y,w,h}`（逻辑坐标）与 `scale`，映射 `layout = frame.xy + 图像像素 / scale`
- **默认与拦截**：不写盘（`save:false`）；超过 maxEdge 会降采样并在结果里说明
- **源码**：`lib/tools/look.js`

## `hypr_lua`

- **用途**：在 Hyprland 的常驻 Lua 状态里执行代码
- **action**：—
- **参数**：code
- **返回**：`return` 的值或错误
- **默认与拦截**：`dryRun` 下拒绝执行
- **源码**：`lib/tools/lua.js`

## `hypr_monitor`

- **用途**：读取、聚焦、配置显示器；DPMS；虚拟输出
- **action**：—
- **参数**：action: state / focus / dpms / configure / fake_output；monitor、mode、position、scale、transform、mirror、disabled、reserved_area、vrr、bitdepth、cm、backend、name、remove、screenshot
- **返回**：配置后的显示器状态
- **默认与拦截**：配置失败返回合成器错误原文
- **源码**：`lib/tools/monitor.js`

## `hypr_overview`

- **用途**：把每个可见窗口截一张缩略图并烧上类名/标题，拼成一张总览
- **action**：—
- **参数**：maxWindows（默认 6，≤12）、columns、quality、attach、save
- **返回**：单张拼接图
- **默认与拦截**：窗口数为 0 时返回空说明，不报错
- **源码**：`lib/tools/overview.js`

## `hypr_pixel`

- **用途**：读取某点或某区域的合成后颜色
- **action**：—
- **参数**：x/y、w/h、points（一次最多 64 点）
- **返回**：每点 `{hex, rgb}`（含模糊、透明度、gamma 的真实结果）
- **默认与拦截**：采集合成失败返回 CAPTURE_FAILED
- **源码**：`lib/tools/pixel.js`

## `hypr_read`

- **用途**：一次读出屏幕文字、元素与表格（DOM 优先、AT-SPI 兜底）
- **action**：—
- **参数**：target、window、app、sources、query、roles、tables、maxLines、maxElements、depth、maxNodes
- **返回**：`lines[]{id,text,rect,logical,source}`、`elements[]{id,role,name,text,rect,logical,source,destructive}`、`tables[]{headers,rows}`、`sources{dom,a11y}`、`modal`
- **默认与拦截**：DOM 未 attach 时自动退回 AT-SPI；两者都没有时只返回空并说明
- **源码**：`lib/tools/read.js`

## `hypr_state`

- **用途**：读取桌面状态：summary / version / monitors / workspaces / windows / activewindow / activeworkspace / layers / devices / binds / submap / cursor / configerrors / plugins / layouts / input / pointer / instances / raw
- **action**：—
- **参数**：what: 要返回的分区数组；window: 过滤窗口；limit: 窗口上限；raw: { command, json } 直连任意 hyprctl 读命令
- **返回**：按分区返回对象；每个矩形都是逻辑布局坐标；`cached: true` 表示来自事件缓存
- **默认与拦截**：随事件代数失效；`fresh` 由 hypr_state 的 raw 绕过
- **源码**：`lib/tools/state.js`

## `hypr_wait`

- **用途**：等待状态出现或消失（settle / window / gone / layer / layer-gone / a11y / text / modal / value）
- **action**：settle / window / gone / layer / layer-gone / a11y / text / modal / value
- **参数**：action、monitor、region、window、namespace、app、role、query、text、mode、target、value、timeoutMs、intervalMs、stable
- **返回**：`{matched, elapsedMs, observed/line/dialog}`
- **默认与拦截**：超时是正常返回 `matched:false`
- **源码**：`lib/tools/wait.js`

## `hypr_window`

- **用途**：窗口操作：聚焦、关闭、浮动、全屏、固定、居中、移动、缩放、交换、成组、层级、属性、信号
- **action**：—
- **参数**：action、window、x/y、relative、workspace、monitor、direction、follow、prop、value、tag、signal
- **返回**：操作后的窗口状态
- **默认与拦截**：kill 需 `safety.allowKill`；坐标操作只对浮动窗口生效
- **源码**：`lib/tools/window.js`

## `hypr_workspace`

- **用途**：工作区切换、创建、重命名、移动窗口、交换监视器工作区、特殊工作区
- **action**：—
- **参数**：action、workspace、name、monitor、monitor2、window、follow、id
- **返回**：工作区列表或结果
- **默认与拦截**：未知工作区返回合成器错误
- **源码**：`lib/tools/workspace.js`

## 默认关闭的五项

| 配置键 | 影响 |
| --- | --- |
| `safety.allowExit` | `hypr_exec` / `hypr_act` 退出 Hyprland |
| `safety.allowKill` | `hypr_window { action:"kill" }` 发 SIGKILL |
| `safety.allowUnlock` | `hypr_lock { action:"clear" }` 清除活锁屏 |
| `safety.allowPower` | `hypr_act` 的 suspend / poweroff / reboot |
| `safety.allowBulkSelect` | 表头「全选」在行数 >1 时不再判定为破坏性 |

`browser.allowEval` **默认开启**，`hypr_browser { action:"evaluate" }` 无需配置即可用。

## `hypr_act`

- **用途**：执行系统动作而不依赖快捷键：音量、麦克风、媒体、亮度、键盘亮度、飞行模式、触摸板、通知、勿扰、壁纸、取色、截图、启动器、缩放、锁屏/挂起/关机；另含 history（语义动作日志）与 undo（撤销本插件写入的值）
- **action**：capabilities / volume-status / volume-up / volume-down / volume-set / volume-mute / mic-status / mic-mute / media-status / play-pause / media-next / media-previous / media-stop / brightness-status / brightness-up / brightness-down / brightness-set / kbd-brightness-status / kbd-brightness-up / kbd-brightness-down / kbd-brightness-set / airplane-status / airplane-toggle / touchpad-status / touchpad-toggle / touchpad-enable / touchpad-disable / notify / notification-status / notification-panel-toggle / dnd-toggle / wallpaper-status / wallpaper-set / wallpaper-random / color-pick / screenshot / launcher / launcher-close / zoom-toggle / screen-lock / suspend / poweroff / reboot / history / undo
- **参数**：action、step、percent、text、title、icon、timeout、path、mode、destination、delay、launcher、query、pick、close、grace、sample、limit、only、status、seq、sinceSeq、snapshot、dry
- **返回**：各动作自己的状态对象；history 返回 {count,total,entries[],undoable}；undo 返回 {undone,before,after,verified,undoable}
- **默认与拦截**：power / kill / unlock 受 safety 开关限制；破坏性点击需 confirm:true；history 始终开启、只读，不写任何文件
- **源码**：`lib/tools/act.js`（实现 `lib/desktop/act.js`）
