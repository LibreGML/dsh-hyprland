/**
 * The accessibility rows and the guards: the pure halves of the page's own tree.
 *
 * A name is what a caller matches a control by, and an audit check that did not
 * run is null rather than a pass, so both are checked here.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { accessibleDetail, accessibleRow, AUDIT_CHECKS, auditRow, relationRows } from '../lib/browser/rdp-a11y.js'

test('an accessible node keeps its role, name, states and actions', () => {
  const row = accessibleRow({
    actor: 'a1',
    role: 'button',
    name: '提交订单',
    value: '',
    childCount: 1,
    states: ['focusable', 'enabled'],
    actions: ['press'],
    nodeCssSelector: '#btn',
    indexInParent: 0,
  })
  assert.equal(row.role, 'button')
  assert.equal(row.name, '提交订单')
  assert.deepEqual(row.states, ['focusable', 'enabled'])
  assert.deepEqual(row.actions, ['press'])
  assert.equal(row.cssSelector, '#btn')
  assert.equal(row.indexInParent, 0)
  // A name the backend did not report is "", never null: an accessible node
  // always has a name, and a caller comparing it needs one string.
  assert.equal(accessibleRow({ actor: 'a2' }).name, '')
  // A node the backend expands through a child target says so, which is why
  // its children are empty.
  assert.equal(accessibleRow({ actor: 'a3', useChildTargetToFetchChildren: true }).useChildTargetToFetchChildren, true)
})

test('a detail keeps the row and adds the properties and attributes', () => {
  const detail = accessibleDetail({
    actor: 'a1',
    role: 'document',
    name: 'a11y',
    childCount: 6,
    properties: {
      keyboardShortcut: '',
      domNodeType: 9,
      states: ['focused', 'enabled'],
      actions: [],
    },
    attributes: { tag: 'html', 'explicit-name': 'true' },
  })
  assert.equal(detail.role, 'document')
  assert.equal(detail.name, 'a11y')
  assert.equal(detail.domNodeType, 9)
  assert.equal(detail.keyboardShortcut, '')
  assert.deepEqual(detail.attributes, { tag: 'html', 'explicit-name': 'true' })
  // A hydrate answers no children, which is null and not an empty list.
  assert.equal(detail.children, null)
})

test('an audit keeps the score and names a check that did not run', () => {
  assert.deepEqual(AUDIT_CHECKS, ['CONTRAST', 'KEYBOARD', 'TEXT_LABEL'])
  const row = auditRow({
    CONTRAST: { value: 9.397615486830443, score: 'AAA', color: [0, 0, 238, 1], backgroundColor: [255, 255, 255, 1], isLargeText: false },
    KEYBOARD: null,
    TEXT_LABEL: { value: null, score: null },
  })
  assert.equal(row.audit.CONTRAST.value, 9.397615486830443)
  assert.equal(row.audit.CONTRAST.score, 'AAA')
  assert.deepEqual(row.audit.CONTRAST.color, [0, 0, 238, 1])
  // A check that did not run is null and named, never a pass: a contrast of 0
  // would read as a failing control while the check simply did not run.
  assert.equal(row.audit.KEYBOARD, null)
  assert.ok(row.unavailable.includes('KEYBOARD'))
  assert.equal(row.audit.TEXT_LABEL.value, null)
})

test('a relation names the type and what it points at', () => {
  const rows = relationRows([
    { type: 'embeds', targets: [{ actor: 'a1', role: 'document', name: 'a11y' }] },
    { type: 'containing document', targets: [{ actor: 'a1', role: 'document' }] },
  ])
  assert.equal(rows.length, 2)
  assert.equal(rows[0].type, 'embeds')
  assert.equal(rows[0].targets[0].name, 'a11y')
  // A target with no name is "", not null: a relation always has a target.
  assert.equal(rows[1].targets[0].name, '')
  assert.deepEqual(relationRows(undefined), [])
})
