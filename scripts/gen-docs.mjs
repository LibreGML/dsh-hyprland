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
 * Counts have one source: index.tools.length, the Code block in
 * lib/core/errors.js, and SUITES. A page that quotes a count is rewritten from
 * them, so adding a tool or a failure code cannot leave a page saying 25;
 * docs/developers.md, docs/marketplace.md, CHANGELOG.md and the body of
 * docs/tools.md stay hand-written and are checked by test/docs.test.mjs.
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
  return { tools: index.tools.length, codes: codes().length, suites: SUITES.length }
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
  ]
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
