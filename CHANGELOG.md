# 变更记录

本项目遵循语义化版本：`major` 改配置键名、参数语义或 `dsh.bundle`；`minor` 加工具或 action；`patch` 只修 bug。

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
