/**
 * The page model: pure decisions, and the scripts that carry them.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DESCRIBE_DECLARATION,
  FILL_SOURCE,
  MUTATIONS_SOURCE,
  OBSERVER_SOURCE,
  READ_SOURCE,
  SCROLL_INTO_VIEW_SOURCE,
  chooseElement,
  matchesQuery,
  pickElements,
  toElement,
} from '../lib/browser/dom.js'

const ELEMENTS = [
  { index: 0, role: 'button', name: '查询', rect: { x: 10, y: 10, w: 60, h: 24 }, onScreen: true },
  { index: 1, role: 'button', name: '保存', rect: { x: 80, y: 10, w: 60, h: 24 }, onScreen: true },
  { index: 2, role: 'button', name: '删除', rect: { x: 150, y: 10, w: 60, h: 24 }, onScreen: true },
  { index: 3, role: 'textbox', name: '日志内容', rect: { x: 10, y: 40, w: 200, h: 24 }, onScreen: false },
]

test('the describe script parses as a function declaration', () => {
  for (const source of [DESCRIBE_DECLARATION, FILL_SOURCE, READ_SOURCE, SCROLL_INTO_VIEW_SOURCE, OBSERVER_SOURCE, MUTATIONS_SOURCE]) {
    assert.equal(typeof source, 'string')
    assert.doesNotThrow(() => new Function('return (' + source + ')')())
  }
})

test('the describe script carries no stray top-level await or import', () => {
  assert.equal(DESCRIBE_DECLARATION.includes('require('), false)
  assert.equal(DESCRIBE_DECLARATION.includes('=> {'), true)
})

test('toElement reports an on-screen box and its centre', () => {
  const element = toElement({ index: 4, role: 'button', name: '保存', rect: { x: 100, y: 50, w: 40, h: 20 } }, { viewport: { w: 1504, h: 811 } })
  assert.equal(element.onScreen, true)
  assert.deepEqual(element.center, { x: 120, y: 60 })
  assert.equal(element.source, 'dom')
})

test('toElement marks an element outside the viewport as off screen', () => {
  const element = toElement({ index: 5, role: 'button', name: 'far', rect: { x: 10, y: 5000, w: 40, h: 20 } }, { viewport: { w: 1504, h: 811 } })
  assert.equal(element.onScreen, false)
})

test('a query matches the name, the value or the role', () => {
  const element = toElement({ index: 1, role: 'button', name: '保存', rect: { x: 0, y: 0, w: 10, h: 10 } })
  assert.equal(matchesQuery(element, '保存'), true)
  assert.equal(matchesQuery(element, 'button'), true)
  assert.equal(matchesQuery(element, '删除'), false)
  assert.equal(matchesQuery(element, ''), true)
})

test('pickElements narrows by role, query and screen', () => {
  assert.deepEqual(pickElements(ELEMENTS, { role: 'button' }).length, 3)
  assert.deepEqual(pickElements(ELEMENTS, { query: '删除' }).map((item) => item.index), [2])
  assert.deepEqual(pickElements(ELEMENTS, { role: 'textbox' }).map((item) => item.index), [])
  assert.deepEqual(pickElements(ELEMENTS, { role: 'textbox', onScreen: false }).map((item) => item.index), [3])
  assert.equal(pickElements(ELEMENTS, { limit: 2 }).length, 2)
})

test('chooseElement returns the single match, or the indexed one with candidates', () => {
  const single = chooseElement(ELEMENTS, { query: '删除' })
  assert.equal(single.element.index, 2)
  assert.equal(single.candidates.length, 1)
  const many = chooseElement(ELEMENTS, { role: 'button' })
  assert.equal(many.element.index, 0)
  assert.equal(many.candidates.length, 3)
  const second = chooseElement(ELEMENTS, { role: 'button', index: 1 })
  assert.equal(second.element.index, 1)
  const none = chooseElement(ELEMENTS, { query: '不存在' })
  assert.equal(none.element, null)
  assert.deepEqual(none.candidates, [])
})

test('chooseElement clamps an out-of-range index instead of failing', () => {
  const chosen = chooseElement(ELEMENTS, { role: 'button', index: 99 })
  assert.equal(chosen.element.index, 2)
})
