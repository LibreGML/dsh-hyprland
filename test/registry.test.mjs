/**
 * An element id must name a thing, and a dead id must never turn into a click
 * at a coordinate that now means something else.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { ElementRegistry } from '../lib/core/registry.js'

test('ids are stable, short and parse back to the element', () => {
  const registry = new ElementRegistry()
  const generation = registry.begin()
  const id = registry.add({ role: 'push button', name: '保存', path: [6, 0, 9] }, generation)
  assert.equal(id, 'el:' + generation + ':0')
  const element = registry.get(id)
  assert.equal(element.name, '保存')
  assert.equal(element.path.length, 3)
})

test('a new generation does not invalidate the previous one immediately', () => {
  const registry = new ElementRegistry()
  const first = registry.begin()
  const id = registry.add({ name: 'one' }, first)
  registry.begin()
  assert.equal(registry.get(id).name, 'one')
})

test('an unknown id resolves to null instead of guessing', () => {
  const registry = new ElementRegistry()
  assert.equal(registry.get('el:99:3'), null)
  assert.equal(registry.get('not-an-id'), null)
  assert.equal(registry.get(''), null)
})

test('looksLikeId only accepts the registry format', () => {
  assert.equal(ElementRegistry.looksLikeId('el:1:2'), true)
  assert.equal(ElementRegistry.looksLikeId('el:1'), false)
  assert.equal(ElementRegistry.looksLikeId('button:保存'), false)
})

test('old generations are dropped so memory stays bounded', () => {
  const registry = new ElementRegistry()
  const ids = []
  for (let index = 0; index < 12; index += 1) {
    const generation = registry.begin()
    ids.push(registry.add({ name: 'item ' + index }, generation))
  }
  assert.equal(registry.get(ids[0]), null, 'the oldest generation is gone')
  assert.ok(registry.get(ids[ids.length - 1]), 'the newest generation is alive')
  assert.ok(registry.size > 0)
})

test('one generation keeps a bounded number of elements', () => {
  const registry = new ElementRegistry()
  const generation = registry.begin()
  for (let index = 0; index < 900; index += 1) registry.add({ name: 'e' + index }, generation)
  assert.ok(registry.size <= 800)
})

test('clear drops everything', () => {
  const registry = new ElementRegistry()
  const generation = registry.begin()
  const id = registry.add({ name: 'x' }, generation)
  registry.clear()
  assert.equal(registry.get(id), null)
  assert.equal(registry.size, 0)
})
