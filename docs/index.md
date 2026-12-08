# 文档导航

> 先看这一页，再按需跳到具体文件。机器可读入口是 [index.json](./index.json)，助手入口是 [llms.txt](./llms.txt)。

## 问题 → 文件（最快的一条路）

| 我手上是 | 去这里 | 一句话 |
| --- | --- | --- |
| 一个工具名 | [tools.md](./tools.md) 的「一览」表 | 用途、action、每个参数、返回 |
| 一个参数名 | [tools.md](./tools.md) 的「想做 → 用哪个工具」 | 哪个工具用它、类型、默认 |
| 一个错误码 | [errors.md](./errors.md) | 含义、谁抛、怎么办 |
| 一个症状（点不动、树为空、旧数据） | [tools.md](./tools.md)「三条最常犯的错」 | 原因与正解 |
| 一个符号名 | [symbols.md](./symbols.md) | 在哪个文件 |
| 一个文件路径 | [modules.md](./modules.md) | 该模块的导出 |
| 一个应用名（Qt/GTK/Tauri/Electron） | [llms.txt](./llms.txt)「Which channel reads which application」 | 栈、通道、怎么读 |
| 一个配置键 | [developers.md](./developers.md) 的配置默认值全表 | 默认值、关掉后的表现 |
| 要加一个工具 | [developers.md](./developers.md) 的清单 | 改哪几个文件 |
| 要给机器读 | [index.json](./index.json) | 模块、工具、参数、返回 |
| 要改文档 | `npm run docs` | 写全部派生文档；`npm run docs:check` 只报告漂移并以 1 退出 |

## 按身份选入口

| 你是 | 从这开始 | 然后 |
| --- | --- | --- |
| 想装来用 | [../README.zh.md](../README.zh.md) | [tools.md](./tools.md) 查参数 |
| 想写代码 | [developers.md](./developers.md) | [modules.md](./modules.md) 定位文件 |
| 想查某个参数 | [tools.md](./tools.md) | [errors.md](./errors.md) 查失败原因 |
| 想查某个函数 | [symbols.md](./symbols.md) | 该文件的 `@module` 注释 |
| 是助手 | [llms.txt](./llms.txt) | [index.json](./index.json) 取结构化数据 |
| 想上架/改条目 | [marketplace.md](./marketplace.md) | [developers.md](./developers.md) 的发版规则 |

## 文件清单

| 文件 | 内容 | 生成方式 |
| --- | --- | --- |
| [developers.md](./developers.md) | 分层不变量、可执行的检查命令、配置键默认值全表、加工具的清单、发版流程、自更新机制 | 计数由源码与 `docs/tests.json` 派生，散文手工维护 |
| [errors.md](./errors.md) | 38 个错误码：含义、谁抛、怎么办；开关与表现 | 由 `Code.X` 的使用位置派生 |
| [index.json](./index.json) | 机器可读版本：模块、工具、参数、返回、错误码、计数、每个数字的来源 | **完全生成**：模块、工具、参数、返回、错误码、计数、来源 |
| [index.md](./index.md) | 这一页：按问题选文件、按身份选入口、文件清单、写作约定 | 文件清单与计数由源码派生，正文手工维护 |
| [llms.txt](./llms.txt) | 助手入口：是什么、去哪找、工具一览、配置、失败码、规则 | 计数与工具表格由源码派生，分组与散文手工维护 |
| [marketplace.md](./marketplace.md) | 在插件市场如何被收录、条目怎么写、版本规则与发版流程 | 手工维护 |
| [modules.md](./modules.md) | 分层、每模块的导出与依赖、「症状 → 文件」、按层分组的模块表 | 由源码的 import/export 派生 |
| [symbols.md](./symbols.md) | 每个导出符号 → 文件；每个文件 → 导出；入口点表 | 由源码的 export 派生 |
| [tests.json](./tests.json) | 实测计数：测试数、通过数、跳过数、失败数，以及产生它的命令 | **完全生成**：`npm run docs:tests` 真实跑 `npm test` 得到 |
| [tools.md](./tools.md) | 37 个工具：用途、action、每个参数的类型/必填/取值/说明、返回、配置、源码 | 参数解析自 `lib/tools/*.js`，正文小节手写 |
| [../README.md](../README.md) | 装上能做什么：按重要性排序的功能、安装、配置、安全、性能、验证 | 计数、工具行、验证表由源码派生，散文手工维护 |
| [../README.zh.md](../README.zh.md) | 装上能做什么：按重要性排序的功能、安装、配置、安全、性能、验证 | 计数、工具行、验证表由源码派生，散文手工维护 |
| [../CHANGELOG.md](../CHANGELOG.md) | 每个版本改了什么，含未发布条目 | 手工维护，版本必须与 `package.json` 一致 |
| [../market.en.md](../market.en.md) | 市场条目本身：功能列表、作者、安装方式 | 计数与工具段落由源码派生，散文手工维护 |
| [../market.zh.md](../market.zh.md) | 市场条目本身：功能列表、作者、安装方式 | 计数与工具段落由源码派生，散文手工维护 |
| [../package.json](../package.json) | 版本、`dsh.bundle` 声明的平台、`description`（市场列表读到的那一行） | `description` 的工具数由源码派生，其余手工维护 |

## 约定

- 文档里出现的每个工具名、参数名、配置键、错误码都能在 `lib/` 找到实现；找不到即为缺陷。
- 参数与默认值以代码为准：参数取自 `toolParameters`，配置取自 `normalizeConfig`。
- 标题层级固定为 `#` → `##` → `###`，不跳级；每个工具一个 `##`，工具内的小节用列表而非更深的标题。
- 引用代码一律写 `path/to/file.js` 加符号名，不写「某处」「相关文件」。
