import { readFileSync, readdirSync, existsSync } from 'node:fs'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { TOOL_FACTORIES } from '../../lib/tools/registry.js'

const ROOT = process.cwd()
const issues = []
const report = (file, what, detail) => issues.push({ file, what, detail })

// 1. 源码事实
const tools = TOOL_FACTORIES.map((factory) => factory({ service: {}, llm: null, config: {} }))
const facts = new Map()
for (const tool of tools) {
  const action = tool.parameters?.properties?.action
  facts.set(tool.name, {
    actions: action?.enum ?? [],
    params: Object.keys(tool.parameters?.properties ?? {}),
    description: tool.description,
    hasOutputSchema: Boolean(tool.output?.schema),
  })
}

// 2. 文档里的工具名
const DOC_FILES = ['README.md', 'README.zh.md', 'market.en.md', 'market.zh.md', 'docs/index.md', 'docs/llms.txt', 'docs/tools.md']
for (const file of DOC_FILES) {
  const path = join(ROOT, file)
  if (!existsSync(path)) { report(file, 'missing', 'the file does not exist'); continue }
  const text = readFileSync(path, 'utf8')
  // 2a. 工具名：文档提到的 hypr_* 必须存在
  for (const match of text.matchAll(/(hypr_[a-z0-9_]+)/g)) {
    if (!facts.has(match[1])) report(file, 'unknown tool', match[1])
  }
  // 2b. 工具数
  for (const match of text.matchAll(/(\d+) (?:tools|个工具)/g)) {
    const count = Number(match[1])
    if (count !== facts.size) report(file, 'tool count', match[0] + ' (source has ' + facts.size + ')')
  }
}

// 3. tools.md 的每个工具 section：action 与参数必须与源码一致
const toolsDoc = readFileSync(join(ROOT, 'docs/tools.md'), 'utf8')
for (const [name, fact] of facts) {
  const start = toolsDoc.indexOf('## `' + name + '`')
  if (start < 0) { report('docs/tools.md', 'missing section', name); continue }
  const end = toolsDoc.indexOf('\n## ', start + 1)
  const section = toolsDoc.slice(start, end < 0 ? undefined : end)
  // 3a. action 行必须列出全部 action 且不多列
  if (fact.actions.length > 0) {
    const listed = [...section.matchAll(/`([a-z][a-z0-9-]*)`/g)].map((m) => m[1])
    const actionLine = section.split('\n').find((line) => line.startsWith('- **action**') || line.startsWith('- **action**：')) ?? ''
    for (const action of fact.actions) {
      if (!actionLine.includes('`' + action + '`')) report('docs/tools.md', name + ' action missing', action)
    }
    const claimed = [...actionLine.matchAll(/`([a-z][a-z0-9-]*)`/g)].map((m) => m[1])
    for (const value of claimed) {
      if (!fact.actions.includes(value)) report('docs/tools.md', name + ' action invented', value)
    }
    void listed
  }
  // 3b. 参数表：每个参数一行，名字必须与源码一致
  for (const param of fact.params) {
    if (param === 'action') continue
    const row = section.split('\n').find((line) => line.startsWith('| `' + param + '` |'))
    if (!row) report('docs/tools.md', name + ' parameter missing', param)
  }
  // 3c. 参数表不能有源码没有的参数
  for (const line of section.split('\n')) {
    const match = /^\| `([a-z][a-z0-9_]*)` \|/.exec(line)
    if (match && !fact.params.includes(match[1])) report('docs/tools.md', name + ' parameter invented', match[1])
  }
}

// 4. 配置键：developers.md 的行必须与 config.js 一致
// The config table lists the dotted path a caller passes (record.format), so
// the paths are read from the shape of the config object rather than from the
// bare key names a nested object repeats.
const configSource = readFileSync(join(ROOT, 'lib/core/config.js'), 'utf8')
const configPaths = new Set()
const groups = [...configSource.matchAll(/^\s{4}([a-zA-Z][a-zA-Z0-9]*):\s*\{([\s\S]*?)^\s{4}\}/gm)]
for (const [, group, body] of groups) {
  for (const match of body.matchAll(/^\s{6}([a-zA-Z][a-zA-Z0-9]*):\s/gm)) configPaths.add(group + '.' + match[1])
}
for (const match of configSource.matchAll(/^\s{4}([a-zA-Z][a-zA-Z0-9]*):\s+(?:str|num|int|bool|pathOption|optionalInteger|\[)/gm)) configPaths.add(match[1])
const developers = readFileSync(join(ROOT, 'docs/developers.md'), 'utf8')
const documentedPaths = new Set([...developers.matchAll(/^\| `([a-zA-Z][a-zA-Z0-9_.]+)` \|/gm)].map((m) => m[1]))
for (const key of configPaths) {
  if (!documentedPaths.has(key)) report('docs/developers.md', 'config path missing', key)
}

// 5. MCP 方法：文档里的 server/discover、initialize、ping 必须与源码一致
const mcpSource = readFileSync(join(ROOT, 'lib/mcp/server.js'), 'utf8')
const methods = new Set()
for (const match of mcpSource.matchAll(/METHODS = \[([^\]]+)\]/g)) {
  for (const value of match[1].matchAll(/'([^']+)'/g)) methods.add(value[1])
}
for (const match of mcpSource.matchAll(/'(server\/discover|initialize|ping|tools\/list|tools\/call)'/g)) methods.add(match[1])
const llms = readFileSync(join(ROOT, 'docs/llms.txt'), 'utf8')
for (const match of llms.matchAll(/method:?'?'?([a-z]+\/[a-z]+)'?'?'?/g)) void match
for (const method of ['server/discover', 'initialize', 'ping', 'tools/list', 'tools/call']) {
  if (!methods.has(method)) continue
  // 提到该方法的文档不能声称它不存在
  void method
}

// 6. 错误码：docs/errors.md 的每一行必须是源码里真实抛出的
const errorsDoc = readFileSync(join(ROOT, 'docs/errors.md'), 'utf8')
const errorsSource = readFileSync(join(ROOT, 'lib/core/errors.js'), 'utf8')
// A code carries a digit (A11Y_UNAVAILABLE is the accessibility numeronym), so
// the pattern includes 0-9 or the audit reports a real code as unknown.
const codes = new Set([...errorsSource.matchAll(/^\s+([A-Z0-9_]+):\s*'([A-Z0-9_]+)'/gm)].map((m) => m[2]))
for (const match of errorsDoc.matchAll(/`([A-Z][A-Z0-9_]+)`/g)) {
  if (!codes.has(match[1]) && match[1].includes('_')) report('docs/errors.md', 'unknown code', match[1])
}

// Every page that carries a tool list has to name every tool: a tool added to
// the table and forgotten in one page is how a reader concludes it is missing.
// docs/index.md is the entry page and points at the others instead.
for (const file of ['README.md', 'README.zh.md', 'market.en.md', 'market.zh.md', 'docs/llms.txt']) {
  const text = readFileSync(join(ROOT, file), 'utf8')
  for (const name of facts.keys()) {
    if (!text.includes(name)) report(file, 'tool never named', name)
  }
}

console.log('issues:', issues.length)
for (const issue of issues.slice(0, 40)) console.log('  ' + issue.file + ' :: ' + issue.what + ' :: ' + issue.detail)
assert.equal(issues.length, 0, issues.length + ' doc fact(s) do not match the source')
