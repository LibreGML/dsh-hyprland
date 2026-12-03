# 上架与发版

> 这个插件在 DSH 插件市场里如何被收录、如何发版、条目怎么写。
> 收录规则取自 `awesome-dsh-plugin` 的 `contributing.md`、`pr-check.yml`、`pr-gate.yml`、`regate.yml`、`scripts/check-submission.mjs`。

## 1. 两条安装通道

| 通道 | 安装源 | 更新方式 | 谁用 |
| --- | --- | --- | --- |
| 插件市场 | 目录条目里的 `url`（GitHub 仓库） | 推送到 `master` 即生效，或市场的更新按钮 | 大多数人 |
| npm | `dsh-hyprland@x.y.z` | `dsh plugin --profile web add dsh-hyprland@latest` | 想锁定版本的人 |

市场目录包是 `dsh-plugin-catalog`（数据源 `awesome-dsh-plugin/awesome-dsh-plugin`），客户端每天重建一次；条目合并进该仓库后，市场里才会出现。

## 2. 目录条目

文件：`data/plugins/LibreGML__dsh-hyprland.yml`（文件名 = `url` 推出的 slug）。

```yaml
url: https://github.com/LibreGML/dsh-hyprland
name: LibreGML/dsh-hyprland
category: tools
icon: https://raw.githubusercontent.com/LibreGML/dsh-hyprland/master/assets/icon-180.png
description:
  en: 'Control a Hyprland desktop from DeepSeek Harness: read screen text and element ids, click by identity, record the screen and switch audio devices, drive Firefox pages over WebDriver BiDi, arrange windows and wait on state, with a guard that refuses destructive controls. Linux only.'
  zh: '在 DeepSeek Harness 里控制 Hyprland 桌面：读屏幕文字与元素 id、按身份点击、录制屏幕与切换音频设备、经 WebDriver BiDi 驱动 Firefox 页面、排布窗口与工作区、等待状态，并在破坏性控件前拦截。仅限 Linux。'
```

字段规则：

| 字段 | 必填 | 规则 |
| --- | --- | --- |
| `url` | 是 | `https://github.com/owner/repo`；monorepo 指到子目录 |
| `name` | 是 | 链接文字，用 `owner/repo`；monorepo 用 `owner/repo#subname` |
| `category` | 是 | 必须是 23 个取值之一：`agi ui usage theme model identity session memory tools wsl browser vision voice docs skill workflow git notify dev security remote market fun` |
| `description.en` | 是 | 单行、非空、以句号结尾 |
| `description.zh` | 否 | 单行；不写由维护者补 |
| `icon` | 否 | GitHub 图床上的位图（png/jpg/jpeg/webp），不收矢量 |
| `tarball` | 否 | GitHub Release 附件，给无法从源码安装的插件 |

**引号陷阱**：`description` 里出现 `": "`（冒号加空格）时整个值必须加单引号，否则 `bad indentation of a mapping entry`。提交前本地验证：

```bash
node -e "require('js-yaml').load(require('fs').readFileSync('data/plugins/LibreGML__dsh-hyprland.yml','utf8'))"
```

## 3. CI 会检查什么

**自动拦截（红叉，不经过人）**：

| 检查 | 内容 |
| --- | --- |
| 文件名 | 必须等于 `url` 推出的 slug |
| `url` | 必须是 GitHub 仓库链接 |
| `category` | 必须是允许列表中的值 |
| `description.en` | 必须存在、非空、单行 |
| `icon` / `tarball` | 出现时必须托管在 GitHub 且类型正确 |
| README 形状 | 只改 `data/plugins/`（不改生成的 README）或两者一致 |
| YAML | 必须能解析；见上面的引号陷阱 |
| Submission gate | `package.json` 必须有 `dsh.bundle`；仓库年龄 ≥ 1 天；仓库未归档 |

**由维护者阅读**：`name` 的形状、描述措辞、分类是否合理。

**年龄门槛**：仓库必须满 1 天（`MIN_AGE_DAYS = 1`，没有提交数下限）。刚建的仓库会被判 `0.x days old` 并显示失败，**不需要重开 PR**：`regate.yml` 每 6 小时重跑一次，且对同一个判定有 24 小时冷却——所以最早在**判定时间 + 24 小时后的那一轮**自动变绿。

## 4. 发版流程

```bash
cd ~/Mycode/dsh-hyprland
npm run docs                                    # 文档从源码派生：改了工具就得重跑
node --test test/ && node scripts/smoke.mjs     # 市场用户拿的是 master，测试不过不要推
npm version minor -m "v%s"                      # 改 package.json + 提交 + 打 tag
git push origin master --tags
npm publish --access public                     # 走 npm 的人
```

版本号：`patch` 修 bug；`minor` 加工具或 action；`major` 改配置键名、参数语义或 `dsh.bundle`。

npm 发布需要 2FA。用带 bypass 的 Granular Access Token 时，写进一次性 `--userconfig`，不要存进 `~/.npmrc`，用完删掉。

## 5. 什么时候要再开一次目录 PR

| 改动 | 需要目录 PR |
| --- | --- |
| 代码、工具、配置 | 不需要，推 `master` 即生效（市场客户端每天重建一次，最多等一天） |
| `description` / `category` / `icon` / `name` | 需要 |
| 仓库改名 / 迁移 | 需要，`url` 与文件名一起改 |

## 6. 发布后自检

```bash
npm view dsh-hyprland@latest version dist.tarball
npm pack dsh-hyprland@latest && tar -xzf dsh-hyprland-*.tgz && cd package && node --test test/
```

从 registry 下载回来能跑通测试，才算发布成功；本地 `npm pack` 通过不算。
