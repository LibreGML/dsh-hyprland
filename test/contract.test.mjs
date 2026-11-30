/**
 * Every parameter a tool declares is read, and every action it advertises is
 * handled.
 *
 * The defects found in 0.2.2 and 0.2.3 were all of one shape: the schema
 * promised something the code never used — a parameter that was dropped on the
 * way in ("launcher", "full", "target", "verify", "app") or an action with no
 * branch ("a11y"). A model reads the schema, so a promise the code does not
 * keep is a bug even when nothing crashes.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'

const root = new URL('../lib/tools/', import.meta.url).pathname
const files = readdirSync(root).filter((name) => name.endsWith('.js') && name !== 'helpers.js')

/** Parameters the implementation receives through a computed key. */
const COMPUTED = new Set(['mode', 'position', 'scale', 'mirror', 'cm', 'transform', 'vrr', 'bitdepth'])

/** A shared helper may consume a parameter, e.g. regionImpliesTarget(args). */
const shared = readFileSync(root + 'helpers.js', 'utf8')

function sourceOf(file) {
  return readFileSync(root + file, 'utf8')
}

test('every declared parameter is read', () => {
  for (const file of files) {
    const source = sourceOf(file)
    const block = /parameters: toolParameters\(\{([\s\S]*?)\n    \}\),/.exec(source)
    if (!block) continue
    const names = [...block[1].matchAll(/^ {6}([a-zA-Z_][a-zA-Z0-9_]*):/gm)].map((match) => match[1])
    const implementation = source.replace(block[0], '') + shared
    for (const name of names) {
      if (COMPUTED.has(name)) continue
      const read = new RegExp('args\\.' + name + '\\b|args\\[').test(implementation)
      assert.ok(read, file + ' declares "' + name + '" but never reads it')
    }
  }
})

test('every advertised action is handled', () => {
  for (const file of files) {
    const source = sourceOf(file)
    const block = /action: \{[^}]*enum: \[([^\]]*)\]/.exec(source)
    if (!block) continue
    const values = block[1].split(',').map((value) => value.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean)
    const implementation = source.replace(block[0], '')
    for (const value of values) {
      const handled = new RegExp("['\"]" + value + "['\"]").test(implementation)
      assert.ok(handled, file + ' advertises action "' + value + '" but no branch handles it')
    }
  }
})
