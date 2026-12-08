#!/usr/bin/env node
/**
 * Regenerate the derived documentation from the source tree.
 *
 * docs/index.json, docs/modules.md, docs/symbols.md and the table in
 * docs/tools.md are produced here, and so are the counts every hand-written page
 * quotes (the READMEs, llms.txt, index.md, errors.md, the locale files and
 * package.json). A diff in any of them is a source change that was not
 * documented, and a hand edit to them is lost on the next run.
 *
 * Derived in full: docs/index.json (including counts and the source of every
 * figure), docs/modules.md, docs/symbols.md, and docs/tests.json through
 * scripts/gen-tests.mjs.
 *
 * Derived in part — a page keeps its prose, its numbers and its lists are
 * rewritten, and a row or section a page has no entry for is appended:
 *
 * - docs/tools.md: the overview table, each purpose line, each parameter
 *   table, and a section for a tool the page does not describe yet;
 * - README.md / README.zh.md: the counts, every capability row's action list,
 *   a row for a tool that is missing, and the verification tables;
 * - market.en.md / market.zh.md: the count and a paragraph for a missing tool;
 * - docs/llms.txt and lib/skill.js: the count and a row for a missing tool;
 * - docs/index.md, docs/errors.md, docs/developers.md: the counts, the file
 *   list, and each error row's "who throws it" cell;
 * - locale/en.json, locale/zh.json, package.json: the count in the blurb.
 *
 * Counts have one source: index.tools.length, the Code block in
 * lib/core/errors.js, SUITES, the `await check(...)` calls of each suite, and
 * the measured run recorded in docs/tests.json. The unit-test count is the one
 * figure a static count cannot prove (563 declarations, 571 at run time), so
 * it is measured by scripts/gen-tests.mjs rather than typed.
 *
 * docs/marketplace.md, CHANGELOG.md and the prose of every page stay
 * hand-written; test/docs.test.mjs and test/facts/docs-facts.test.mjs check
 * both the derived and the hand-written halves.
 *
 * Usage: node scripts/gen-docs.mjs [--check]
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const CHECK = process.argv.includes('--check')

const LAYERS = ['core', 'hypr', 'wayland', 'a11y', 'browser', 'safety', 'desktop', 'tools', 'root']
const LAYER_TEXT = {
  core: '错误码、配置默认值、缓存、变更流、元素注册表、动作日志、剪贴板、设备状态',
  hypr: 'Hyprland 传输：S1 请求、S2 事件、实例发现、Lua 执行、状态读取、按键与文本注入、失败归类、运行时 ledger 与恢复',
  wayland: 'virtual pointer 协议（指针注入）',
  a11y: 'AT-SPI 常驻 python 桥、应用会话、动作调用',
  browser: 'Firefox Remote Agent：BiDi 传输、页面会话、DOM 助手、sessionstore、启用与重启',
  safety: '危险动作与批量选择分类',
  desktop: '领域能力：act / keys / shell / capture / look / overview / pixel',
  tools: '{tools} 个工具的 schema 与执行入口',
  root: '插件入口与跨域读模型',
}
const LAYER_DEPS = {
  core: '无（最底层）',
  hypr: 'core',
  wayland: 'core',
  a11y: 'core, hypr',
  browser: 'core',
  safety: 'core',
  desktop: 'core, hypr, a11y, browser, safety',
  tools: 'core, desktop, browser, safety',
  root: '本层之下全部',
}

function layerOf(path) {
  for (const layer of LAYERS) {
    if (layer === 'root') continue
    if (path.startsWith('lib/' + layer + '/')) return layer
  }
  return 'root'
}

function files(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === '__pycache__') continue
      files(full, out)
    } else if (entry.name.endsWith('.js')) out.push(full)
  }
  return out
}

function modules() {
  const rows = []
  for (const full of files(join(ROOT, 'lib')).sort()) {
    const source = readFileSync(full, 'utf8')
    const path = relative(ROOT, full).split('\\').join('/')
    rows.push({
      path,
      layer: layerOf(path),
      purpose: /@module\s+([^\s*]+)/.exec(source)?.[1] ?? null,
      exports: [...source.matchAll(/^export (?:async )?(?:function|class|const|let) ([A-Za-z0-9_$]+)/gm)].map((m) => m[1]),
      imports: [...source.matchAll(/from ['"](\.[^'"]+)['"]/g)].map((m) => m[1]),
    })
  }
  return rows
}

/**
 * The values of one parameter's enum.
 *
 * A tool writes the list inline (enum: ['a', 'b']) or names a file constant
 * (enum: ACTIONS with const ACTIONS = [...] above it): reading only the inline
 * form left nine tools' actions empty in the derived index.
 */
function enumValues(param, source) {
  const inline = /enum:\s*\[([^\]]*)\]/.exec(param.body ?? '')
  if (inline) return splitValues(inline[1])
  const named = /enum:\s*([A-Z_][A-Z0-9_]*)/.exec(param.body ?? '')
  if (!named) return []
  const pattern = 'const ' + named[1] + '\\s*=\\s*\\[([^\\]]*)\\]'
  const constant = new RegExp(pattern).exec(source)
  if (constant) return splitValues(constant[1])
  // A tool may import the list (hypr_act takes ACTIONS from its desktop
  // module) instead of declaring it: read the module the import names.
  const from = new RegExp('import\\s*\\{[^}]*\\b' + named[1] + '\\b[^}]*\\}\\s*from\\s*[\'"]([^\'"]+)[\'"]').exec(source)
  if (!from) return []
  try {
    const imported = readFileSync(join(ROOT, 'lib/tools', from[1]), 'utf8')
    const found = new RegExp(pattern).exec(imported)
    return found ? splitValues(found[1]) : []
  } catch {
    return []
  }
}

/**
 * Split one authored value list into its entries.
 *
 * Comments are dropped first: a value list may explain itself between two
 * entries, and a comment read as a value named the rest of the list as one
 * entry ("volume-status` `volume-up` …"), which is what made gen-docs
 * disagree with its own previous output.
 */
function splitValues(text) {
  return String(text ?? '')
    .replace(/\/\/[^\n]*/g, '')
    .split(',')
    .map((value) => value.trim().replace(/^['"]|['"]$/g, ''))
    .filter(Boolean)
}

function toolParams(file) {
  const source = readFileSync(file, 'utf8')
  const name = /name:\s*['"]([^'"]+)['"]/.exec(source)?.[1]
  if (!name) return null
  const block = /parameters: toolParameters\(\{([\s\S]*?)\n    \}\),/.exec(source)?.[1] ?? ''
  const params = []
  let depth = 0
  let current = null
  for (const line of block.split('\n')) {
    // A parameter name may carry a digit (a11y, qt5ct): without 0-9 the entry is
    // skipped and the generated docs silently omit a parameter that exists.
    const head = /^ {6}([A-Za-z0-9_]+):\s*(.*)$/.exec(line)
    if (depth === 0 && head) {
      if (current) params.push(current)
      current = { name: head[1], head: head[2], body: head[2] }
    } else if (current) current.body += '\n' + line
    if (!current) continue
    for (const ch of line) {
      if (ch === '{' || ch === '[') depth += 1
      else if (ch === '}' || ch === ']') depth -= 1
    }
  }
  if (current) params.push(current)
  const listed = params.map((param) => ({
    name: param.name,
    // A parameter declared over several lines keeps its type and its enum below
    // the first line: reading only the head left nine tools without values.
    type: /type:\s*['"]([^'"]+)['"]/.exec(param.body)?.[1] ?? '',
    required: /required:\s*true/.test(param.body),
    values: enumValues(param, source),
    // The description is derived too: the hand-written table dropped everything
    // after the first double quote, so "e.g. \"SUPER+SHIFT+T\"" became "e.g.".
    // The quote is matched with its own kind, because a description that
    // documents "app:name" carries a double quote inside a single-quoted string.
    description: (() => {
      const single = /description:\s*'((?:[^'\\]|\\.)*)'/.exec(param.body)
      if (single) return single[1]
      const double = /description:\s*"((?:[^"\\]|\\.)*)"/.exec(param.body)
      return double ? double[1] : ''
    })(),
  }))
  // The description is written inline or as a DESCRIPTION constant made of
  // several adjacent string literals; both forms are read here, because the
  // purpose line is derived from it and an empty one left every tool at "—".
  return { name, description: toolDescription(source), params: listed }
}

/**
 * The description of one tool, whether inline or through a constant.
 *
 * It is read from the head only (between the tool's name and its parameters):
 * the first description in a file is a parameter's, so scanning the whole
 * source made every purpose line repeat "Operation to perform."
 */
function literalText(block) {
  const single = [...block.matchAll(/'((?:[^'\\]|\\.)*)'/g)].map((match) => match[1])
  if (single.length > 0) return single.join('')
  return [...block.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((match) => match[1]).join('')
}

function toolDescription(source) {
  const start = source.indexOf('name: ')
  const end = source.indexOf('parameters:')
  const head = start === -1 ? source : source.slice(start, end === -1 ? undefined : end)
  const inline = /description:\s*'((?:[^'\\]|\\.)*)'/.exec(head)
  if (inline) return inline[1]
  const named = /description:\s*([A-Z_][A-Z0-9_]*)\s*[,}]/.exec(head)
  if (!named) return ''
  const constant = new RegExp('const ' + named[1] + '\\s*=\\s*([\\s\\S]*?)\\n\\n').exec(source)
  if (constant) return literalText(constant[1])
  // A tool may import the text (hypr_act takes DESCRIPTION from its desktop
  // module): read the module the import names instead of leaving "—".
  const from = new RegExp('import\\s*\\{[^}]*\\b' + named[1] + '\\b[^}]*\\}\\s*from\\s*[\'"]([^\'"]+)[\'"]').exec(source)
  if (!from) return ''
  try {
    const imported = readFileSync(join(ROOT, 'lib/tools', from[1]), 'utf8')
    const found = new RegExp('const ' + named[1] + '\\s*=\\s*([\\s\\S]*?)\\n\\n').exec(imported)
    return found ? literalText(found[1]) : ''
  } catch {
    return ''
  }
}

function tools() {
  const out = []
  for (const file of readdirSync(join(ROOT, 'lib/tools')).filter((name) => name.endsWith('.js') && name !== 'helpers.js').sort()) {
    const parsed = toolParams(join(ROOT, 'lib/tools', file))
    if (parsed) out.push({ ...parsed, module: 'lib/tools/' + file })
  }
  return out
}

function codeUse(path) {
  const codes = new Set()
  const visit = (target) => {
    const source = readFileSync(target, 'utf8')
    for (const match of source.matchAll(/Code\.([A-Z_0-9]+)/g)) codes.add(match[1])
  }
  visit(join(ROOT, path))
  return [...codes].sort()
}

// No version here: it lives in package.json, and copying it into a generated
// file made every release look like documentation drift.
const index = {
  package: 'dsh-hyprland',
  license: 'GPL-3.0-only',
  layers: LAYERS,
  modules: modules(),
  tools: tools().map((tool) => ({ name: tool.name, description: tool.description, params: tool.params, module: tool.module, errors: codeUse(tool.module) })),
  // The counts are part of the machine-readable document, so a consumer reads
  // one number instead of counting rows: the numbers are the same ones the
  // hand-written pages quote, from the same source.
  counts: {
    tools: 0,
    codes: 0,
    suites: 0,
    scenarios: {},
    tests: null,
  },
  // What each figure is derived from, so a reader can check it instead of
  // trusting it: a page that says "35 tools" points at these files.
  sources: {
    tools: 'lib/tools/*.js',
    codes: 'lib/core/errors.js',
    suites: 'scripts/*-verify.mjs',
    scenarios: 'the `await check(...)` and `await scenario(...)` calls of every suite script',
    tests: 'docs/tests.json, written by scripts/gen-tests.mjs from a real `npm test` run',
  },
}

function layerTable() {
  return LAYERS.map((layer) => {
    const dir = layer === 'root' ? 'lib/' : 'lib/' + layer + '/'
    // A count written into a generated page is a copy of the source, not a fact
    // of its own: deriving it means a new tool cannot leave this row behind.
    const text = LAYER_TEXT[layer].replace('{tools}', String(index.tools.length))
    return '| `' + layer + '` | `' + dir + '` | ' + text + ' | ' + LAYER_DEPS[layer] + ' |'
  }).join('\n')
}

function modulesDoc() {
  const grouped = {}
  for (const module of index.modules) (grouped[module.layer] ||= []).push(module)
  let md = readFileSync(join(ROOT, 'docs/modules.md'), 'utf8')
  md = md.replace(/(## 分层\n\n\| 层 \| 目录 \| 职责 \| 允许依赖 \|\n\| --- \| --- \| --- \| --- \|\n)([\s\S]*?)(\n\n依赖方向单向)/, (match, head) => head + layerTable() + '\n\n依赖方向单向')
  let body = '## 模块\n\n'
  for (const layer of LAYERS) {
    const list = grouped[layer] ?? []
    if (list.length === 0) continue
    body += '### `' + layer + '`\n\n| 模块 | 导出 | 依赖 |\n| --- | --- | --- |\n'
    for (const module of list) {
      const exports = module.exports.length > 0 ? module.exports.map((name) => '`' + name + '`').join(' ') : '副作用注册'
      const imports = module.imports.length > 0 ? module.imports.map((spec) => '`' + spec + '`').join(' ') : '—'
      body += '| `' + module.path + '` | ' + exports + ' | ' + imports + ' |\n'
    }
    body += '\n'
  }
  const start = md.indexOf('## 模块')
  md = md.slice(0, start) + body
  return { path: 'docs/modules.md', text: md.trimEnd() + '\n' }
}

function symbolsDoc() {
  const rows = []
  for (const module of index.modules) for (const name of module.exports) rows.push({ name, path: module.path })
  rows.sort((a, b) => a.name.localeCompare(b.name))
  // Only a module that exports something can contribute a row: two modules
  // register side effects and export nothing, so counting every module said
  // "from 77 modules" while 75 provided the symbols.
  const exporting = index.modules.filter((module) => module.exports.length > 0).length
  let md = '# 符号索引\n\n> 每个导出符号一行：`符号` → `文件`。共 **' + rows.length + '** 个导出，来自 **' + exporting + '** 个模块。\n'
  md += '> 反向查询（文件 → 导出）见 [modules.md](./modules.md)，机器可读见 [index.json](./index.json)。\n\n## 按符号名\n\n| 符号 | 文件 |\n| --- | --- |\n'
  for (const row of rows) md += '| `' + row.name + '` | `' + row.path + '` |\n'
  md += '\n## 按文件\n\n'
  for (const module of [...index.modules].sort((a, b) => a.path.localeCompare(b.path))) {
    if (module.exports.length === 0) continue
    md += '- `' + module.path + '` → ' + module.exports.map((name) => '`' + name + '`').join(' ') + '\n'
  }
  md += '\n## 入口点\n\n| 用途 | 符号 | 文件 |\n| --- | --- | --- |\n'
  md += '| 插件入口（DSH 调用） | `apply` / `name` / `inject` / `Config` / `hasHyprland` | `lib/index.js` |\n'
  md += '| 组合根 | `HyprlandService` | `lib/service.js` |\n'
  md += '| 跨域读模型 | `readWindow` | `lib/read.js` |\n'
  md += '| 技能文本 | `SKILL_CONTENT` / `registerSkill` | `lib/skill.js` |\n'
  md += '| core 聚合 | 见 `lib/core/index.js` | `lib/core/index.js` |\n'
  md += '| desktop 聚合 | 见 `lib/desktop/index.js` | `lib/desktop/index.js` |\n'
  return { path: 'docs/symbols.md', text: md }
}

const SUITES = ['smoke', 'acceptance', 'live-verify', 'full-verify', 'browser-verify', 'reversible-verify', 'roundtrip-verify']

/** What each suite's command is called in the READMEs. */
const SUITE_COMMAND = {
  smoke: '`scripts/smoke.mjs`',
  acceptance: '`scripts/acceptance.mjs`',
  'live-verify': '`scripts/live-verify.mjs`',
  'full-verify': '`scripts/full-verify.mjs`',
  'browser-verify': '`scripts/browser-verify.mjs`',
  'reversible-verify': '`scripts/reversible-verify.mjs`',
  'roundtrip-verify': '`scripts/roundtrip-verify.mjs`',
}

/**
 * How many scenarios one verification script runs.
 *
 * The number was typed into both READMEs by hand and every row was off by one
 * or two (smoke said 14 while 14 existed and acceptance said 49 while 49 did,
 * but live-verify said 41 while 42 did): a check is an `await check(...)` or an
 * `await scenario(...)` call, and the definition that declares the helper is
 * not one, which is why the count needs the `await` rather than a name match.
 */
function suiteScenarios() {
  const out = {}
  for (const name of SUITES) {
    const source = readFileSync(join(ROOT, 'scripts', name + '.mjs'), 'utf8')
    out[name] = [...source.matchAll(/^\s*await (?:check|scenario)\(/gm)].length
  }
  return out
}

/**
 * The files docs/ holds, and whether a reader can regenerate each one.
 *
 * The file list in docs/index.md was hand-written and stopped at nine pages, so
 * docs/tests.json never appeared on the first page a reader opens. A row is
 * derived for every file the directory really holds, and one that nobody
 * classified is named as unclassified instead of being left out silently.
 */
const GENERATED_FILES = {
  'tools.md': '参数解析自 `lib/tools/*.js`，正文小节手写',
  'modules.md': '由源码的 import/export 派生',
  'symbols.md': '由源码的 export 派生',
  'errors.md': '由 `Code.X` 的使用位置派生',
  'developers.md': '计数由源码与 `docs/tests.json` 派生，散文手工维护',
  'marketplace.md': '手工维护',
  'index.json': '**完全生成**：模块、工具、参数、返回、错误码、计数、来源',
  'index.md': '文件清单与计数由源码派生，正文手工维护',
  'tests.json': '**完全生成**：`npm run docs:tests` 真实跑 `npm test` 得到',
  'llms.txt': '计数与工具表格由源码派生，分组与散文手工维护',
}

const GENERATED_OUTSIDE = {
  '../README.md': {
    content: '装上能做什么：按重要性排序的功能、安装、配置、安全、性能、验证',
    how: '计数、工具行、验证表由源码派生，散文手工维护',
  },
  '../README.zh.md': {
    content: '装上能做什么：按重要性排序的功能、安装、配置、安全、性能、验证',
    how: '计数、工具行、验证表由源码派生，散文手工维护',
  },
  '../CHANGELOG.md': { content: '每个版本改了什么，含未发布条目', how: '手工维护，版本必须与 `package.json` 一致' },
  '../market.en.md': { content: '市场条目本身：功能列表、作者、安装方式', how: '计数与工具段落由源码派生，散文手工维护' },
  '../market.zh.md': { content: '市场条目本身：功能列表、作者、安装方式', how: '计数与工具段落由源码派生，散文手工维护' },
  '../package.json': {
    content: '版本、`dsh.bundle` 声明的平台、`description`（市场列表读到的那一行）',
    how: '`description` 的工具数由源码派生，其余手工维护',
  },
}

/** The file list of docs/index.md, with a row for every file the directory holds. */
function indexFileList() {
  const known = [...readdirSync(join(ROOT, 'docs'), { withFileTypes: true })]
    .filter((entry) => entry.isFile() && !entry.name.startsWith('.'))
    .map((entry) => entry.name)
    .sort()
  // A file nobody classified still gets a row and says so: a page that lists
  // eight of nine documents is how a new one becomes invisible.
  const docs = known.map((name) => {
    if (GENERATED_FILES[name] === undefined) GENERATED_FILES[name] = '未分类：请在上面加一行'
    return name
  })
  return { docs, outside: Object.entries(GENERATED_OUTSIDE) }
}

/**
 * Rewrite the file list of docs/index.md from the directory.
 *
 * The table has a header and one row per file, and both the docs/ rows and the
 * ../ rows are replaced: a page that hand-maintains which files exist is a page
 * that silently drops one, which is how docs/tests.json was missing.
 */
function indexFileTable(text) {
  const list = indexFileList()
  const lines = text.split('\n')
  const start = lines.findIndex((line) => line === '## 文件清单')
  if (start === -1) return text
  const header = ['## 文件清单', '', '| 文件 | 内容 | 生成方式 |', '| --- | --- | --- |']
  // The first table row after the header is where the derived rows begin, and
  // the first blank line after them ends it.
  let at = start
  while (at < lines.length && !/^\| --- \| --- \| --- \|/.test(lines[at])) at += 1
  if (at >= lines.length) return text
  let end = at + 1
  while (end < lines.length && lines[end].startsWith('|')) end += 1
  const existing = lines.slice(at + 1, end)
  // One row per file, found by the link it carries: a two-file row
  // ("README.md 与 README.zh.md") was matched twice and written twice.
  const knownRow = (name) => existing.find((line) => line.includes('](./' + name + ')'))
  const contentOf = (line) => {
    const cells = line.split('|')
    // | file | content | how | -> cells[2] is the content
    return cells.length >= 4 ? cells[2].trim() : '—'
  }
  // The counts are read, never written here: a hard number in this table is a
  // number that stops being true the next time a tool is added, and the doc-fact
  // test caught this one saying 35 while the source had 37.
  const measured = counts()
  const FILE_CONTENT = {
    'tools.md': measured.tools + ' 个工具：用途、action、每个参数的类型/必填/取值/说明、返回、配置、源码',
    'modules.md': '分层、每模块的导出与依赖、「症状 → 文件」、按层分组的模块表',
    'symbols.md': '每个导出符号 → 文件；每个文件 → 导出；入口点表',
    'errors.md': measured.codes + ' 个错误码：含义、谁抛、怎么办；开关与表现',
    'developers.md': '分层不变量、可执行的检查命令、配置键默认值全表、加工具的清单、发版流程、自更新机制',
    'marketplace.md': '在插件市场如何被收录、条目怎么写、版本规则与发版流程',
    'index.json': '机器可读版本：模块、工具、参数、返回、错误码、计数、每个数字的来源',
    'index.md': '这一页：按问题选文件、按身份选入口、文件清单、写作约定',
    'tests.json': '实测计数：测试数、通过数、跳过数、失败数，以及产生它的命令',
    'llms.txt': '助手入口：是什么、去哪找、工具一览、配置、失败码、规则',
  }
  const rows = []
  for (const name of list.docs) {
    const content = FILE_CONTENT[name] ?? (knownRow(name) === undefined ? '—' : contentOf(knownRow(name)))
    rows.push('| [' + name + '](./' + name + ') | ' + content + ' | ' + GENERATED_FILES[name] + ' |')
  }
  for (const [name, spec] of list.outside) {
    rows.push('| [' + name + '](' + name + ') | ' + spec.content + ' | ' + spec.how + ' |')
  }
  // The header is three lines and the splice replaces from the section title,
  // so it is passed once: spreading the header twice printed a second one.
  lines.splice(start, end - start, ...header, ...rows)
  return lines.join('\n')
}

/** The measured unit-test count, when docs/tests.json was produced by a real run. */
function measuredTests() {
  try {
    const parsed = JSON.parse(readFileSync(join(ROOT, 'docs/tests.json'), 'utf8'))
    const counts = parsed?.counts ?? {}
    if (typeof counts.tests === 'number' && typeof counts.pass === 'number') return counts
    return null
  } catch {
    return null
  }
}

const NUMBER_WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten']
const NUMBER_WORDS_ZH = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十']

/** Every stable code declared in lib/core/errors.js. */
function codes() {
  const source = readFileSync(join(ROOT, 'lib/core/errors.js'), 'utf8')
  const block = /const Code = Object\.freeze\(\{([\s\S]*?)\n\}\)/.exec(source)?.[1] ?? ''
  return [...block.matchAll(/^\s+([A-Z][A-Z0-9_]+):/gm)].map((match) => match[1])
}

/** The counts every page quotes, derived from the source. */
function counts() {
  return {
    tools: index.tools.length,
    codes: codes().length,
    suites: SUITES.length,
    scenarios: suiteScenarios(),
    // null when no real run has been recorded: a page that quotes a test count
    // then says "all unit tests" instead of a number that would be wrong.
    tests: measuredTests(),
  }
}

/**
 * Rewrite the counts a hand-written page quotes.
 *
 * The numbers in the READMEs, the locale files and package.json were typed by
 * hand and drifted: every page still said 25 tools while 26 were registered.
 * Deriving them here means a new tool, a new failure code or a new suite updates
 * every page that mentions the count, and --check names the page that was missed.
 */
function syncedDoc(path, rules) {
  let text = readFileSync(join(ROOT, path), 'utf8')
  for (const [pattern, replacement] of rules) text = text.replace(pattern, replacement)
  return { path, text }
}

/** The pages that quote a count, and the pattern each one uses. */
function countDocs() {
  const n = counts()
  const toolsEn = n.tools + ' tools'
  const toolsZh = n.tools + ' 个工具'
  const docs = [
    syncedDoc('README.md', [
      [/TOOLS-\d+-informational/, 'TOOLS-' + n.tools + '-informational'],
      [/\b\d+ tools\b/g, toolsEn],
      [/(\b)\d+ tool(?=\b)/g, '$1' + n.tools + ' tool'],
      [/^(?:One|Two|Three|Four|Five|Six|Seven|Eight|Nine|Ten) suites/m, NUMBER_WORDS[n.suites] + ' suites'],
    ]),
    syncedDoc('README.zh.md', [
      [/TOOLS-\d+-informational/, 'TOOLS-' + n.tools + '-informational'],
      [/^lib\/tools\/\s+\d+ 个工具/m, 'lib/tools/     ' + toolsZh],
      [/\d+ 个工具/g, toolsZh],
      [/^(?:一|二|三|四|五|六|七|八|九|十)套脚本/m, NUMBER_WORDS_ZH[n.suites] + '套脚本'],
    ]),
    syncedDoc('docs/llms.txt', [
      [/\*\*\d+ tools\*\*/, '**' + toolsEn + '**'],
      [/^## The \d+ tools/m, '## The ' + toolsEn],
    ]),
    syncedDoc('docs/index.md', [
      [/\d+ 个错误码/, n.codes + ' 个错误码'],
      [/\d+ 个工具/g, toolsZh],
    ]),
    syncedDoc('locale/en.json', [[/\b\d+ tools, no keybinds/, toolsEn + ', no keybinds']]),
    syncedDoc('locale/zh.json', [[/\d+ 个工具，不依赖快捷键/, toolsZh + '，不依赖快捷键']]),
    syncedDoc('package.json', [[/\b\d+ tools, no keybinds/, toolsEn + ', no keybinds']]),
    // The marketplace pages were outside this list, so their count and their
    // tool paragraphs were maintained by hand: a tool added to the source left
    // them saying 34, which test/facts/docs-facts.test.mjs caught twice.
    syncedDoc('market.en.md', [[/\b\d+ tools\b/g, toolsEn]]),
    syncedDoc('market.zh.md', [[/\d+ 个工具/g, toolsZh]]),
    // The developer page quotes the unit-test count too, and it said 159 while
    // the suite ran 571: it is read here from the same measured number.
    syncedDoc('docs/developers.md', []),
  ]
  // The verification tables are rewritten from the source too: every row's
  // number was typed by hand, and five of the seven rows disagreed with the
  // script they describe.
  for (const path of ['README.md', 'README.zh.md', 'docs/developers.md']) {
    const doc = docs.find((entry) => entry.path === path)
    // The language comes from the file name: detecting it in the text made the
    // English page print a Chinese row, because README.md documents "删除".
    if (doc !== undefined) doc.text = verificationTable(doc.text, path.endsWith('.zh.md') || path === 'docs/developers.md')
  }
  const indexDoc = docs.find((entry) => entry.path === 'docs/index.md')
  if (indexDoc !== undefined) indexDoc.text = indexFileTable(indexDoc.text)
  for (const doc of docs) doc.text = appendMissingRows(doc.text, doc.path)
  // The action rows are rewritten inside the same entry: two entries for one
  // file both start from the copy on disk, so the later one undid the earlier
  // one and left "(29)1970" where the count used to be.
  return docs.map((doc) =>
    doc.path === 'README.md' || doc.path === 'README.zh.md' ? { ...doc, text: readmeTables(doc.text) } : doc,
  )
}

/**
 * One tool's one-line purpose.
 *
 * Some tools' hand-written lines had become their action names run together
 * ("statustogglereload", "appsfindactivate"), which reads as nothing. The
 * description's first sentence is what the tool is for, so it is derived.
 */
function purposeOf(tool) {
  const text = String(tool.description ?? '').trim()
  if (text === '') return '—'
  const end = text.indexOf('. ')
  return end === -1 ? text : text.slice(0, end + 1)
}

/**
 * One tool's parameter table.
 *
 * The value column lists six values and names the rest: eleven actions in one
 * cell is unreadable in a terminal, and the count is what a reader needs.
 */
function paramTable(tool) {
  if (tool.params.length === 0) return null
  // The caller keeps the header: returning it again printed the header twice.
  const lines = []
  for (const param of tool.params) {
    const values =
      param.values.length === 0
        ? '—'
        : param.values.length <= 6
          ? param.values.map((value) => '`' + value + '`').join(' ')
          : param.values.slice(0, 6).map((value) => '`' + value + '`').join(' ') + ' …(' + param.values.length + ')'
    const description = String(param.description ?? '').replace(/\|/g, '\\|')
    lines.push(
      '| `' + param.name + '` | ' + (param.type || '—') + ' | ' + (param.required ? '是' : '—') + ' | ' + values + ' | ' + description + ' |',
    )
  }
  return { lines: lines.join('\n') }
}

/** docs/tools.md: the header count, the per-tool table and the parameter tables, all derived. */
/**
 * Add a section for every tool the page does not describe yet.
 *
 * The loops above replace a section that exists; a tool the page never had a
 * section for is appended here, sorted by name like the overview table.
 */
function appendMissingSections(text) {
  const missing = index.tools.filter((tool) => !text.includes('## `' + tool.name + '`'))
  if (missing.length === 0) return text
  const blocks = []
  for (const tool of [...missing].sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const action = tool.params.find((param) => param.name === 'action')
    const line = action && action.values.length > 0 ? '- **action**：' + action.values.map((value) => '`' + value + '`').join(' ') + '\n' : ''
    const table = paramTable(tool)
    blocks.push(
      '## `' + tool.name + '`\n\n- **用途**：' + purposeOf(tool) + '\n' + line +
        (table ? '\n| 参数 | 类型 | 必填 | 取值 | 说明 |\n| --- | --- | --- | --- | --- |\n' + table.lines + '\n' : ''),
    )
  }
  return text.replace(/\s*$/, '') + '\n\n' + blocks.join('\n')
}

function toolsDoc() {
  const n = counts()
  let text = readFileSync(join(ROOT, 'docs/tools.md'), 'utf8')
  text = text.replace(/\b\d+ 个工具(?=，每个工具)/, n.tools + ' 个工具')
  const rows = [...index.tools]
    .sort((a, b) => (a.name < b.name ? -1 : 1))
    .map((tool) => {
      const action = tool.params.find((param) => param.name === 'action')
      const count = action && action.values.length > 0 ? String(action.values.length) : '—'
      return '| [`' + tool.name + '`](#' + tool.name + ') | ' + count + ' | ' + tool.params.length + ' | `' + tool.module + '` |'
    })
    .join('\n')
  text = text.replace(
    /(## 一览\n\n\| 工具 \| action 数 \| 参数数 \| 源码 \|\n\| --- \| --- \| --- \| --- \|\n)([\s\S]*?)(\n\n## )/,
    (match, head, body, tail) => head + rows + tail,
  )
  // The purpose line is derived: the hand-written one had degraded into the
  // action names run together, so the tool said nothing about what it is for.
  for (const tool of index.tools) {
    const pattern = new RegExp('(## `' + tool.name + '`\\n\\n- \\*\\*用途\\*\\*：)[^\\n]*')
    text = text.replace(pattern, (match, head) => head + purposeOf(tool))
  }
  // Each parameter table is derived as well: a hand-written row dropped what
  // followed the first double quote, so a documented example vanished.
  for (const tool of index.tools) {
    const table = paramTable(tool)
    if (!table) continue
    const pattern = new RegExp(
      '(## `' + tool.name + '`\\n\\n(?:[^\\n]*\\n)*?\\| 参数 \\| 类型 \\| 必填 \\| 取值 \\| 说明 \\|\\n\\| --- \\| --- \\| --- \\| --- \\| --- \\|\\n)(?:\\|[^\\n]*\\n)*',
    )
    text = text.replace(pattern, (match, head) => head + table.lines + '\n')
  }
  // Each tool's own action line is derived too: the table above was updated
  // by hand and the body was left saying nine actions while eleven existed.
  for (const tool of index.tools) {
    const action = tool.params.find((param) => param.name === 'action')
    if (!action || action.values.length === 0) continue
    const line = action.values.map((value) => '`' + value + '`').join(' ')
    const pattern = new RegExp('(## `' + tool.name + '`\\n\\n- \\*\\*用途\\*\\*：[^\\n]*\\n- \\*\\*action\\*\\*：)[^\\n]*')
    if (pattern.test(text)) {
      text = text.replace(pattern, (match, head) => head + line)
      continue
    }
    // A tool whose section has no action line yet gets one: replacing a line
    // that does not exist left hypr_record, hypr_bookmarks, hypr_history and
    // hypr_firefox with no action vocabulary at all, while their actions exist
    // in the source.
    const head = new RegExp('(## `' + tool.name + '`\\n\\n- \\*\\*用途\\*\\*：[^\\n]*\\n)')
    text = text.replace(head, (match, section) => section + '- **action**：' + line + '\\n')
  }
  // A tool the page has no section for gets one: the loops above replace a
  // section that exists rather than adding one, so a new tool appeared in the
  // overview table and nowhere else — a page that lists a tool it never
  // describes.
  text = appendMissingSections(text)
  return { path: 'docs/tools.md', text }
}

/**
 * One error code's "who throws it" cell.
 *
 * The list was written by hand and stayed at eleven files while twelve threw
 * it. It is derived from the Code.<NAME> uses, three files and the real count,
 * so adding a throw updates the row that documents it.
 */
function throwers(code, where) {
  const files = [...where].sort((a, b) => a.localeCompare(b))
  const shown = files.slice(0, 3).map((file) => '`' + file + '`').join(' ')
  return files.length > 3 ? shown + ' …(' + files.length + ')' : shown
}

/** docs/errors.md: rewrite every row's "who throws it" cell from the source. */
function errorsDoc() {
  let text = readFileSync(join(ROOT, 'docs/errors.md'), 'utf8')
  const where = new Map()
  // An absolute path, not "lib": the relative form only resolves when the
  // script happens to run from the project root, so the count came out short.
  for (const file of files(join(ROOT, 'lib'))) {
    const rel = relative(ROOT, file)
    const source = readFileSync(file, 'utf8')
    for (const match of source.matchAll(/Code\.([A-Z_0-9]+)/g)) {
      if (!where.has(match[1])) where.set(match[1], new Set())
      where.get(match[1]).add(rel)
    }
  }
  for (const [code, set] of where) {
    const pattern = new RegExp('(\\| `' + code + '` \\|[^|]*\\| )([^|]*)( \\|)')
    text = text.replace(pattern, (match, head, cell, tail) => head + throwers(code, set) + tail)
  }
  // The count is written here too: two entries in the outputs list for the same
  // file both started from the file on disk, so the later one overwrote the
  // earlier one's rows and the count went back to the stale number.
  text = text.replace(/共 \*\*\d+\*\* 个码/, '共 **' + counts().codes + '** 个码')
  return { path: 'docs/errors.md', text }
}

/**
 * The shape one page lists a tool in.
 *
 * Six pages list every tool, and each does it its own way: a capability table,
 * a link into tools.md, a one-line purpose, or a paragraph. A new tool used to
 * appear in exactly one of them (the one the author remembered), so the others
 * listed 34 tools while 35 were registered. Each shape is declared here and the
 * missing row is appended from the source.
 */
const ROW_FORMATS = {
  'README.md': (tool) => {
    const actions = actionCell(tool) ?? '—'
    return { marker: '| `' + tool.name + '` |', row: '| `' + tool.name + '` | ' + actions + ' | ' + purposeOf(tool) + ' |' }
  },
  'README.zh.md': (tool) => {
    const actions = actionCell(tool) ?? '—'
    return { marker: '| `' + tool.name + '` |', row: '| `' + tool.name + '` | ' + actions + ' | ' + purposeOf(tool) + ' |' }
  },
  'docs/llms.txt': (tool) => {
    const actions = tool.params.find((param) => param.name === 'action')
    const count = actions && actions.values.length > 0 ? String(actions.values.length) : '—'
    return {
      marker: '| [`' + tool.name + '`](docs/tools.md#' + tool.name + ') |',
      row: '| [`' + tool.name + '`](docs/tools.md#' + tool.name + ') | ' + count + ' | ' + purposeOf(tool) + ' |',
    }
  },
  'lib/skill.js': (tool) => ({ marker: '| `' + tool.name + '` |', row: '| `' + tool.name + '` | ' + purposeOf(tool) + ' |' }),
  'market.en.md': (tool) => {
    const actions = tool.params.find((param) => param.name === 'action')
    const count = actions && actions.values.length > 0 ? actions.values.length + ' actions' : 'one action'
    return { marker: '**`' + tool.name + '`**', row: '- **`' + tool.name + '`** — ' + count + ': ' + purposeOf(tool) }
  },
  'market.zh.md': (tool) => {
    const actions = tool.params.find((param) => param.name === 'action')
    const count = actions && actions.values.length > 0 ? actions.values.length + ' 个 action' : '一个 action'
    return { marker: '**`' + tool.name + '`**', row: '- **`' + tool.name + '`**——' + count + '：' + purposeOf(tool) }
  },
}

/** One tool's action cell, or null when it has no action. */
function actionCell(tool) {
  const action = tool.params.find((param) => param.name === 'action')
  if (!action || action.values.length === 0) return null
  return action.values.map((value) => '`' + value + '`').join(' ') + ' (' + action.values.length + ')'
}

/**
 * Append a row for every tool a page does not list yet.
 *
 * The row is appended, never inserted into a group: which section a tool
 * belongs to is an editorial decision, so the generator adds the row and a
 * maintainer moves it — a page that forgets a tool is the failure this fixes.
 */
function appendMissingRows(text, path) {
  const format = ROW_FORMATS[path]
  if (format === undefined) return text
  const missing = index.tools.filter((tool) => !text.includes(format(tool).marker))
  if (missing.length === 0) return text
  const rows = missing.map((tool) => format(tool).row).join('\n')
  const lines = text.split('\n')
  // The row goes after the last table row, or after the last list item, so a
  // page with a table and a prose list keeps them in order.
  let at = -1
  for (let index2 = lines.length - 1; index2 >= 0; index2 -= 1) {
    if (/^\|/.test(lines[index2]) || /^- \*\*`/.test(lines[index2])) {
      at = index2
      break
    }
  }
  if (at === -1) return text
  lines.splice(at + 1, 0, rows)
  return lines.join('\n')
}

/**
 * One row's measured number, in the wording that row already uses.
 *
 * The unit rows say how many tests and how many passed; a suite row says how
 * many scenarios. The wording is read from the row itself (项/个/checks/tests),
 * so the two READMEs keep their own voice instead of one being translated into
 * the other's unit.
 */
function measuredCell(row, unit, n, zh) {
  const tail = /(\*\*)?\d+(\*\*)?(?:\s*|)((?:个|项|unit|scenario|read-only|checks?|tests?|round trips?|round trip)[^:|]*)/.exec(row)
  const noun = tail ? tail[3] : (zh ? ' 项' : ' checks')
  if (n === null) return zh ? '全部' + noun : 'all' + noun
  return (unit ? '**' + n + '**' : String(n)) + noun
}

/**
 * Rewrite the numbers in the two verification tables.
 *
 * A suite row is found by the script it names, and the unit row by the test
 * command, so a reordered table still lands on the right row.
 */
function verificationTable(text, zh) {
  const n = counts()
  const lines = text.split('\n')
  for (let at = 0; at < lines.length; at += 1) {
    const line = lines[at]
    if (!/^\| `/.test(line)) continue
    const isUnit = /\| `node --test/.test(line)
    // A row is found by the script it names, not by its exact prefix: the
    // developer page writes `| `node scripts/x.mjs` |` where the READMEs write
    // `| `scripts/x.mjs` |`, and matching one prefix left the other page's
    // numbers untouched.
    const suite = SUITES.find((name) => line.includes('`' + name + '.mjs` |'))
    if (!isUnit && suite === undefined) continue
    const cells = line.split('|')
    if (cells.length < 4) continue
    const before = cells[2]
    // The number cell is the one that holds a count (optional ** around it), and
    // the words after it stay untouched.
    const replaced = isUnit
      ? before.replace(/(\*\*)?(?:\d+|全部|all)(\*\*)?(\s*(?:个?单元测试|unit tests))(\s*[（(][^）)]*[）)])?/, (match, open, close, tail) => {
          const noun = zh ? '个单元测试' : ' unit tests'
          if (n.tests === null) return zh ? '全部' + noun : 'all' + noun
          // The measured count carries pass/fail too: a page that says "567
          // tests" hides that one was skipped.
          return (open ?? '') + n.tests.tests + (close ?? '') + ' ' + (zh ? '个单元测试（' + n.tests.pass + ' 通过）' : 'unit tests (' + n.tests.pass + ' passed)')
        })
      : before.replace(/(\*\*)?\d+(\*\*)?/, (match, open, close) => (open ?? '') + n.scenarios[suite] + (close ?? ''))
    if (replaced === before) continue
    cells[2] = replaced
    lines[at] = cells.join('|')
  }
  return lines.join('\n')
}

/**
 * README tables: the action list and the state sections of each row.
 *
 * They were written by hand and stayed at twenty-four actions while
 * twenty-nine existed, so a tool the README called small was the largest one.
 * Every row is rewritten from the index, and a row whose action list is not
 * shown with a count gets one, so the two READMEs stay identical.
 */
function readmeTables(text) {
  for (const tool of index.tools) {
    const action = tool.params.find((param) => param.name === 'action')
    if (!action || action.values.length === 0) continue
    const list = action.values.map((value) => '`' + value + '`').join(' ') + ' (' + action.values.length + ')'
    const pattern = new RegExp('(\\| `' + tool.name + '` \\| )(?:`[^|]*?`(?: `[^|]*?`)*(?: \\(\\d+\\))?)( \\|)')
    // Two capture groups, so the third callback argument is the match offset:
    // using it as the tail spliced "1970" into the row.
    text = text.replace(pattern, (match, head, tail) => head + list + tail)
  }
  // hypr_state reports sections, not actions: its row says "sections:".
  const state = index.tools.find((tool) => tool.name === 'hypr_state')
  const what = state?.params.find((param) => param.name === 'what')
  if (what && what.values.length > 0) {
    const list = what.values.map((value) => '`' + value + '`').join(' ')
    const pattern = /(\| `hypr_state` \| sections: )([^|]*)( \|)/
    text = text.replace(pattern, (match, head, cell, tail) => head + list + tail)
  }
  return text
}

// The counts are filled in before the document is written: a literal zero in
// the shape above would be a number that looks measured and is not.
// counts() already returns every figure, with tests measured or null: a page
// that reads this gets the same number the hand-written pages quote.
index.counts = counts()

const outputs = [
  { path: 'docs/index.json', text: JSON.stringify(index, null, 1) + '\n' },
  modulesDoc(),
  symbolsDoc(),
  toolsDoc(),
  errorsDoc(),
  ...countDocs(),
]

let drift = 0
for (const output of outputs) {
  const target = join(ROOT, output.path)
  let current = null
  try {
    current = readFileSync(target, 'utf8')
  } catch {
    current = null
  }
  if (current === output.text) continue
  drift += 1
  if (CHECK) {
    console.error('docs drift: ' + output.path + ' is not what the source produces; run node scripts/gen-docs.mjs')
    continue
  }
  writeFileSync(target, output.text)
  console.log('wrote ' + output.path)
}
if (CHECK && drift > 0) process.exit(1)
if (CHECK) console.log('docs are in step with the source')
