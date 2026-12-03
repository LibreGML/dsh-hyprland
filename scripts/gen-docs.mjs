#!/usr/bin/env node
/**
 * Regenerate the derived documentation from the source tree.
 *
 * docs/index.json, docs/modules.md and docs/symbols.md are produced here; a diff
 * in any of them is a source change that was not documented, and a hand edit to
 * them is lost on the next run. docs/tools.md and docs/developers.md are written
 * by hand and checked against the code by test/docs.test.mjs.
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
  tools: '26 个工具的 schema 与执行入口',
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

/** Split one authored value list into its entries. */
function splitValues(text) {
  return String(text ?? '')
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
  }))
  return { name, params: listed }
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
  tools: tools().map((tool) => ({ ...tool, errors: codeUse(tool.module) })),
}

function layerTable() {
  return LAYERS.map((layer) => {
    const dir = layer === 'root' ? 'lib/' : 'lib/' + layer + '/'
    return '| `' + layer + '` | `' + dir + '` | ' + LAYER_TEXT[layer] + ' | ' + LAYER_DEPS[layer] + ' |'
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
  let md = '# 符号索引\n\n> 每个导出符号一行：`符号` → `文件`。共 **' + rows.length + '** 个导出，来自 **' + index.modules.length + '** 个模块。\n'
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

const outputs = [
  { path: 'docs/index.json', text: JSON.stringify(index, null, 1) + '\n' },
  modulesDoc(),
  symbolsDoc(),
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
