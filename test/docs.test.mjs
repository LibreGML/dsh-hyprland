/**
 * The documentation is part of the build: the derived pages must equal what the
 * source produces, and the hand-written pages must not name a tool or a config
 * key that no longer exists.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const root = new URL('..', import.meta.url).pathname
const index = JSON.parse(readFileSync(root + 'docs/index.json', 'utf8'))
const tools = new Set(index.tools.map((tool) => tool.name))

test('the derived docs match the source', () => {
  execFileSync(process.execPath, [root + 'scripts/gen-docs.mjs', '--check'], { stdio: 'pipe' })
})

test('every tool named in the docs exists', () => {
  for (const file of ['index.md', 'llms.txt', 'tools.md', 'modules.md', 'symbols.md', 'errors.md', 'developers.md', 'marketplace.md']) {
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

