# dsh-hyprland

让 DeepSeek Harness 像操作本机一样控制 Hyprland 桌面的插件：读屏幕文字与控件、按元素身份点击、注入真实键鼠、录制屏幕、列出并切换音频设备、驱动 Firefox 页面（DOM 元素、按键与原生对话框）、排布窗口与工作区、采样像素，并在危险动作前拦下来。

作者：葛墨林 · 博客 https://libregml.github.io · 配置参考 https://github.com/LibreGML/ArchConfig

## 功能

**看屏幕**
- `hypr_read` — 一次读出屏幕文字（阅读顺序）、可点元素（id/角色/名称/状态/矩形）与表格（表头+行）；Firefox 页面优先走 DOM，原生窗口走 AT-SPI
- `hypr_look` — 带刻度网格与光标的放大视图，可画标记、矩形、测距，并给出"图像像素 → 逻辑坐标"的换算
- `hypr_overview` — 把每个可见窗口缩略并烧上类名标题，拼成一张总览图
- `hypr_pixel` — 读某点或某区域的合成后颜色，一次最多 64 点
- `hypr_capture` — 截图并报告 `frame` 与 `scale`，像素坐标可直接换算成点击坐标
- `hypr_record` — 经 wf-recorder 录屏：`mp4`/`mkv`/`webm` 三种容器、显示器或区域、可同录音频；`record.maxDurationMs`/`maxBytes` 到点自动停并说明原因；停止后用 ffprobe 读回编码/分辨率/帧率/时长
- `hypr_bookmarks` — 从 `places.sqlite` 读 Firefox 书签（文件夹、标题、URL、访问次数），可按文件夹或标题搜索并直接打开；只读，不写入
- `hypr_history` — 从 `places.sqlite` 读 Firefox 历史：访问记录（时间倒序、可去重）、页面（按访问次数或 `frecency`）、按标题/站点搜索，并可打开；只读
- `hypr_firefox` — 读 Firefox profile 的其余部分：**当前打开的标签页**（mozLz4，纯 JS 解压）、表单历史、偏好设置、站点权限、Cookies（默认不带值）、扩展、网站图标、每站点缩放、证书覆盖；只读

**操作**
- `hypr_input` — 虚拟指针点按拖拽滚动、键盘组合键、中文文本输入、把光标移到屏幕角落、把按键交给子映射；可按元素 id 点击并等待预期文本出现，返回 `verified`
- `hypr_browser` — 通过 WebDriver BiDi 读写 Firefox 页面：**tree 返回真实 DOM 元素**、text / find / tables、click / fill / type / key（用码点）/ select-option / check / scroll / hover / wait / **prompt（原生对话框）** / evaluate；`enable` 可带调试端口重启 Firefox 并恢复页面
- `hypr_a11y` — 读取并操作 GTK / Qt / Firefox 无障碍树：apps / tree / find / text / tables / ensure / activate / set-text / type / value / select / focus / scroll-to / links / document / attributes
- `hypr_clipboard` — 读写 Wayland 剪贴板与 cliphist 历史，可解码单条记录

**桌面**
- `hypr_state` — 监视器、工作区、窗口、焦点、设备、绑定、层、子地图、光标、动画配置、工作区规则、窗口装饰、全局快捷键；读结果按事件代数缓存
- `hypr_tray` — 读工具栏托管的托盘图标与它们通过 DBus 拥有的菜单，并按标签触发一项（合成点击打不开应用自己的菜单）
- `hypr_window` — 聚焦、关闭、浮动、全屏（并能读出全屏状态）、提到最上层、吞并、固定、居中、移动、缩放、交换、成组（含组锁定）、层级、属性（读写）、信号
- `hypr_workspace` — 切换、创建、重命名、移窗、交换监视器工作区、特殊工作区
- `hypr_layout` — 读取每个工作区布局，设置默认布局，发送布局消息，沿滚动布局移动
- `hypr_monitor` — 读取、聚焦、DPMS、配置显示器、创建虚拟输出

**系统动作（无需快捷键）**
- `hypr_act` — 音量与麦克风（**可按设备**：`audio-sinks`/`audio-sources`/`audio-set-default`，静音三态 `volume-mute`/`volume-unmute`/`volume-toggle`）、媒体、亮度、键盘亮度、飞行模式、触摸板、键盘布局、通知、关通知、勿扰、壁纸、取色、截图、启动器、缩放、锁屏/挂起/关机
- `hypr_act { action: "history" }` — 语义化动作日志：窗口、控件文字、角色、结果、URL/行数/勾选数；破坏性点击前带文字快照
- `hypr_act { action: "undo" }` — 回退本插件写进页面的旧值（文本、勾选、下拉），服务端已生效的操作如实报不可撤销

**发现与调试**
- `hypr_keys` — 读主人的 Hyprland 配置、绑定列表与用户脚本，并执行某个绑定
- `hypr_config` — 读写运行时选项、窗口/工作区/层规则、按键绑定、全局快捷键、子地图；改动可撤销且不写配置文件
- `hypr_events` — 读最近事件、等待某个事件，或**发送一个事件**给监听的应用
- `hypr_wait` — 等待窗口、层、文本、对话框、字段值或画面稳定
- `hypr_app` — 应用状态、环境变量、重启，以及 a11y / browser / OCR 能力报告
- `hypr_bar` — 读状态栏层与模块文字，隐藏/显示/重载
- `hypr_exec` — 经合成器启动应用或推送通知，以及强制重载渲染器、强制空闲、释放被卡住的输入捕获
- `hypr_lock` — 会话锁状态、锁定、清除崩溃残留
- `hypr_lua` — 在 Hyprland 常驻 Lua 状态里执行代码
- `hypr_help` — 坐标模型、dispatcher、规则、事件、选择器、布局参考

## 安装

```bash
dsh plugin --profile web add dsh-hyprland
```

需要 Hyprland 0.40 以上、Wayland 会话、`grim`（截图）、`python3` 与 `gi.repository.Atspi`（无障碍）。

## 配置

```yaml
hyprland:
  browser:
    port: 9222        # Firefox Remote Agent 端口
    allowEval: true    # evaluate 默认可用
  safety:
    allowExit: false   # 以下五项默认关闭
    allowKill: false
    allowUnlock: false
    allowPower: false
    allowBulkSelect: false
  dryRun: false
```

## 安全

- 破坏性控件（删除/清空/退出/卸载/覆盖/remove/delete/reset）未带 `confirm: true` 一律拒绝，页面零变化
- 表头全选在行数大于 1 时默认拦截
- 退出 Hyprland、SIGKILL 窗口、清除活锁屏、关机重启需要显式打开对应开关
- 所有运行时改动记入 ledger，重启后自动恢复；从不写入 `~/.config/hypr`

## 更多

- 模块索引：[docs/modules.md](docs/modules.md)
- 工具参考：[docs/tools.md](docs/tools.md)
- 开发指南：[docs/developers.md](docs/developers.md)

## 许可

GPL-3.0-only
