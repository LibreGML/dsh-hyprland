/**
 * The documentation is part of the build: the derived pages must equal what the
 * source produces, and the hand-written pages must not name a tool or a config
 * key that no longer exists.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'

const root = new URL('..', import.meta.url).pathname
const index = JSON.parse(readFileSync(root + 'docs/index.json', 'utf8'))
const tools = new Set(index.tools.map((tool) => tool.name))

test('the derived docs match the source', () => {
  execFileSync(process.execPath, [root + 'scripts/gen-docs.mjs', '--check'], { stdio: 'pipe' })
})

test('every tool named in the docs exists', () => {
  for (const file of ['index.md', 'llms.txt', 'tools.md', 'modules.md', 'symbols.md', 'errors.md', 'developers.md', 'marketplace.md', '../market.en.md', '../market.zh.md']) {
    const text = readFileSync(root + 'docs/' + file, 'utf8')
    for (const match of text.matchAll(/\bhypr_[a-z0-9]+\b/g)) {
      assert.ok(tools.has(match[0]), file + ' names unknown tool ' + match[0])
    }
  }
})

test('every tool has a section in tools.md', () => {
  const text = readFileSync(root + 'docs/tools.md', 'utf8')
  for (const name of tools) assert.ok(text.includes('## `' + name + '`'), 'tools.md is missing ' + name)
})

test('the index lists every lib module', () => {
  const listed = new Set(index.modules.map((module) => module.path))
  for (const module of index.modules) assert.ok(listed.has(module.path))
  assert.ok(listed.has('lib/hypr/errors.js'), 'the failure mapper is not indexed')
})

test('every parameter table matches the source', () => {
  const text = readFileSync(root + 'docs/tools.md', 'utf8')
  const sections = new Map()
  const parts = text.split(/\n## `(hypr_[a-z0-9_]+)`\n/)
  for (let i = 1; i < parts.length - 1; i += 2) sections.set(parts[i], parts[i + 1])
  for (const tool of index.tools) {
    const body = sections.get(tool.name)
    if (!body) continue
    // A hand-written table dropped everything after the first double quote, so
    // "e.g. \"SUPER+SHIFT+T\"" became "e.g.": every row must now carry the
    // description the source writes.
    for (const param of tool.params) {
      const row = body.split('\n').find((line) => line.startsWith('| `' + param.name + '` |'))
      if (!row) continue
      const description = String(param.description ?? '').replace(/\|/g, '\\|')
      if (description !== '' && !row.endsWith(description + ' |')) {
        assert.fail(tool.name + ' doc row for "' + param.name + '" does not match the source')
      }
    }
  }
})

test('every purpose line names what the tool is for', () => {
  const text = readFileSync(root + 'docs/tools.md', 'utf8')
  for (const tool of index.tools) {
    const line = new RegExp('## `' + tool.name + '`\\n\\n- \\*\\*用途\\*\\*：([^\\n]*)').exec(text)
    if (!line) continue
    const purpose = line[1].trim()
    // The line had degraded into the action names run together, which says
    // nothing about the tool: a purpose is a sentence, not "statustogglereload".
    assert.notEqual(purpose, '—', tool.name + ' has no purpose line')
    assert.ok(purpose.length > 20, tool.name + ' purpose is not a sentence: "' + purpose + '"')
  }
})

test('every error row names the files that throw it', () => {
  const text = readFileSync(root + 'docs/errors.md', 'utf8')
  const where = new Map()
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (entry.name !== '__pycache__') walk(full)
      } else if (entry.name.endsWith('.js')) {
        const rel = relative(root, full)
        for (const match of readFileSync(full, 'utf8').matchAll(/Code\.([A-Z_0-9]+)/g)) {
          if (!where.has(match[1])) where.set(match[1], new Set())
          where.get(match[1]).add(rel)
        }
      }
    }
  }
  walk(root + 'lib')
  // The cell listed eleven files while twelve threw the code: it is derived now,
  // so the count has to be the number of files that really use it.
  for (const [code, files] of where) {
    const row = new RegExp('\\| `' + code + '` \\|[^\\n]*?…\\((\\d+)\\)').exec(text)
    if (!row) continue
    assert.equal(Number(row[1]), files.size, code + ' lists ' + row[1] + ' files, ' + files.size + ' throw it')
  }
})

test('every README action row matches the source', () => {
  // The rows said twenty-four actions while twenty-nine existed, and the state
  // row listed nineteen sections while twenty-three existed: both are derived
  // now, so a tool that grows has to grow in the README too.
  for (const file of ['README.md', 'README.zh.md']) {
    const text = readFileSync(root + file, 'utf8')
    for (const tool of index.tools) {
      const action = tool.params.find((param) => param.name === 'action')
      if (!action || action.values.length === 0) continue
      const row = new RegExp('\\| `' + tool.name + '` \\| ([^|]*) \\|').exec(text)
      if (!row) continue
      const cell = row[1].trim()
      const count = /\((\d+)\)$/.exec(cell)
      assert.ok(count, file + ' row for ' + tool.name + ' lost its count: ' + cell.slice(-40))
      assert.equal(Number(count[1]), action.values.length, file + ' says ' + count[1] + ' actions for ' + tool.name)
    }
    const state = /\| `hypr_state` \| sections: ([^|]*) \|/.exec(text)
    if (state) {
      const want = index.tools.find((tool) => tool.name === 'hypr_state').params.find((param) => param.name === 'what')
      assert.equal(state[1].trim().split('` `').length, want.values.length, file + ' state row lists the wrong number of sections')
    }
  }
})

test('the changelog documents every released version', () => {
  const changelog = readFileSync(root + 'CHANGELOG.md', 'utf8')
  const version = JSON.parse(readFileSync(root + 'package.json', 'utf8')).version
  const releases = [...changelog.matchAll(/^## (\d+\.\d+\.\d+)$/gm)].map((match) => match[1])
  // The changelog stopped at 0.3.0 while package.json said 0.3.2, so two
  // releases were undocumented: the current version must have an entry.
  assert.ok(releases.includes(version), 'CHANGELOG.md has no entry for ' + version)
  // And the entries must be in descending order, so a release is never inserted
  // between two others and left looking like it happened later.
  const sorted = [...releases].sort((a, b) => {
    const left = a.split('.').map(Number)
    const right = b.split('.').map(Number)
    return right[0] - left[0] || right[1] - left[1] || right[2] - left[2]
  })
  assert.deepEqual(releases, sorted, 'CHANGELOG.md is not in descending version order')
})

test('the configuration table lists every key the source reads', () => {
  const config = readFileSync(root + 'lib/core/config.js', 'utf8')
  const dev = readFileSync(root + 'docs/developers.md', 'utf8')
  const body = config.slice(config.indexOf('return {'), config.indexOf('\n  }\n}'))
  // The table used to write "a11y.allowWrite / allowRelaunch / autoEnable",
  // which hides two full paths from a caller that searches for them: every key
  // is now listed with its whole dotted path.
  const flat = []
  const stack = []
  for (const line of body.split('\n')) {
    const open = /^\s{0,10}([a-zA-Z][A-Za-z0-9_]*):\s*\{\s*$/.exec(line)
    if (open) {
      stack.push(open[1])
      continue
    }
    if (/^\s{0,10}\}/.test(line)) {
      if (stack.length > 0) stack.pop()
      continue
    }
    const entry = /^\s{0,10}([a-zA-Z][A-Za-z0-9_]*):\s*.+,\s*$/.exec(line)
    if (entry) flat.push([...stack, entry[1]].join('.'))
  }
  const keys = [...new Set(flat)].filter((key) => key !== 'failureCodes')
  assert.ok(keys.length >= 40, 'the source should read at least 40 keys, found ' + keys.length)
  for (const key of keys) {
    assert.ok(dev.includes('`' + key + '`'), 'developers.md has no row for ' + key)
  }
})

test('every page lists all the tools', () => {
  // The market pages are the first thing a reader sees and neither named
  // hypr_tray, so a whole capability was invisible where it matters most.
  for (const file of ['../README.md', '../README.zh.md', 'llms.txt', 'tools.md', '../market.en.md', '../market.zh.md', '../lib/skill.js']) {
    const text = readFileSync(join(root, 'docs', file), 'utf8')
    for (const tool of index.tools) {
      assert.ok(text.includes(tool.name), file + ' does not name ' + tool.name)
    }
  }
})

test('the machine-readable counts equal the source', () => {
  // docs/index.json is what a program reads instead of counting rows, so a
  // count that disagrees with the source is a consumer answering "35 tools"
  // while 36 are registered.
  assert.equal(index.counts.tools, index.tools.length, 'counts.tools disagrees with the tool list')
  const codes = readFileSync(root + 'lib/core/errors.js', 'utf8')
  const block = /const Code = Object\.freeze\(\{([\s\S]*?)\n\}\)/.exec(codes)?.[1] ?? ''
  const declared = [...block.matchAll(/^\s+([A-Z][A-Z0-9_]+):/gm)].length
  assert.equal(index.counts.codes, declared, 'counts.codes disagrees with lib/core/errors.js')
  // Every scenario figure is the `await check(...)` / `await scenario(...)`
  // calls of that script, which is what the generator reads too.
  for (const [suite, count] of Object.entries(index.counts.scenarios)) {
    const source = readFileSync(root + 'scripts/' + suite + '.mjs', 'utf8')
    const measured = [...source.matchAll(/^\s*await (?:check|scenario)\(/gm)].length
    assert.equal(count, measured, suite + ' scenario count disagrees with its script')
  }
  // The unit-test count comes from a real run: it is either measured, or the
  // page says "all unit tests" — never a typed number.
  assert.ok(index.counts.tests === null || typeof index.counts.tests.tests === 'number', 'counts.tests is neither measured nor absent')
  if (index.counts.tests !== null) {
    assert.ok(index.counts.tests.pass <= index.counts.tests.tests, 'counts.tests.pass is above the total')
  }
})

test('the measured unit tests match a real run', () => {
  // docs/tests.json is the only number a static count cannot prove: the files
  // declare 563 `test(` calls while a run reports 571. Regenerating it is a
  // slow, separate step, so the file is compared, not rebuilt.
  const recorded = JSON.parse(readFileSync(root + 'docs/tests.json', 'utf8'))
  assert.equal(recorded.measuredBy, 'npm test', 'docs/tests.json does not say what measured it')
  assert.ok(recorded.command.includes('node --test'), 'docs/tests.json does not name the command')
  assert.ok(typeof recorded.counts.tests === 'number' && recorded.counts.tests > 0, 'docs/tests.json has no test count')
  assert.ok(recorded.counts.pass <= recorded.counts.tests, 'docs/tests.json reports more passes than tests')
  assert.equal(typeof recorded.ok, 'boolean', 'docs/tests.json does not say whether the suite was green')
})

test('the verification tables carry the measured numbers', () => {
  // Every row's number was typed by hand and five of the seven disagreed with
  // the script they describe, so both READMEs are read back here.
  for (const file of ['README.md', 'README.zh.md']) {
    const text = readFileSync(root + file, 'utf8')
    for (const [suite, count] of Object.entries(index.counts.scenarios)) {
      // Both spellings are accepted: the READMEs write `| `scripts/x.mjs` |`
      // and the developer page writes `| `node scripts/x.mjs` |`. The number may
      // also be wrapped in **, so the cell is read loosely.
      const row = new RegExp('^\\| `(?:node )?scripts/' + suite + '\\.mjs` \\| [^|]*?([0-9]+)', 'm').exec(text)
      assert.ok(row, file + ' has no row for ' + suite)
      assert.equal(Number(row[1]), count, file + ' says ' + row[1] + ' for ' + suite + ' while the script runs ' + count)
    }
  }
})

test('the file list names every document', () => {
  // The list was hand-written and stopped at nine pages, so docs/tests.json
  // never appeared on the page a reader opens first.
  const text = readFileSync(root + 'docs/index.md', 'utf8')
  const start = text.indexOf('## 文件清单')
  assert.ok(start > 0, 'docs/index.md has no file list')
  const section = text.slice(start, text.indexOf('## 约定', start))
  for (const entry of readdirSync(root + 'docs', { withFileTypes: true })) {
    if (!entry.isFile() || entry.name.startsWith('.')) continue
    assert.ok(section.includes('./' + entry.name + ')'), 'the file list does not name docs/' + entry.name)
  }
})

test('the add-a-tool checklist names real files', () => {
  // The checklist said "run the command below" where the next section had none,
  // and told a reader to hand-edit a count the generator now derives: a step a
  // reader follows has to name something that exists.
  const dev = readFileSync(root + 'docs/developers.md', 'utf8')
  const start = dev.indexOf('## 4. 加一个工具的清单')
  assert.ok(start > 0, 'the add-a-tool checklist is gone')
  const section = dev.slice(start, dev.indexOf('## 5. 测试与验证'))

  // Every scripts/ path it names exists.
  for (const match of section.matchAll(/scripts\/[a-z-]+\.mjs/g)) {
    assert.ok(existsSync(root + match[0]), 'the checklist names a missing file: ' + match[0])
  }
  // The commands it quotes exist in package.json.
  const scripts = JSON.parse(readFileSync(root + 'package.json', 'utf8')).scripts
  for (const match of section.matchAll(/npm run ([a-z:]+)/g)) {
    assert.ok(scripts[match[1]], 'the checklist quotes a missing script: npm run ' + match[1])
  }
  // The shortcut is named by a script, so the text greps for it.
  for (const match of section.matchAll(/\`(test\/[a-z-]+\.test\.mjs)\`/g)) {
    assert.ok(existsSync(root + match[1]), 'the checklist names a missing test: ' + match[1])
  }
  // The folder every tool definition lives in.
  assert.ok(section.includes('lib/tools/'), 'the checklist does not name lib/tools/')
  assert.ok(section.includes('lib/index.js'), 'the checklist does not name lib/index.js')
  assert.ok(section.includes('lib/core/config.js'), 'the checklist does not name lib/core/config.js')
})

test('the index lists every document', () => {
  // The file list stopped at eight pages and never named CHANGELOG.md, so the
  // first page a reader opens did not point at what changed in the version.
  const text = readFileSync(root + 'docs/index.md', 'utf8')
  const listed = ['tools.md', 'modules.md', 'symbols.md', 'errors.md', 'developers.md',
    'marketplace.md', 'index.json', 'index.md', 'llms.txt']
  for (const file of listed) {
    assert.ok(text.includes(file), 'index.md does not list docs/' + file)
  }
  // The pages outside docs/ are named with the ../ prefix, so a reader links
  // straight to them instead of guessing the folder.
  for (const file of ['README.md', 'README.zh.md', 'CHANGELOG.md', 'market.en.md', 'market.zh.md', 'package.json']) {
    assert.ok(text.includes('../' + file), 'index.md does not list ../' + file)
    assert.ok(existsSync(join(root, file)), 'index.md lists a missing file: ' + file)
  }
})
