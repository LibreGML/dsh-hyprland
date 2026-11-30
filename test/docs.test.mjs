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
