/**
 * The DOM writes and their guards, against a walker that answers the shapes this
 * build really answers: `newMutations` for a write, `nextSibling` for a removal.
 *
 * Measured on Firefox 161, and every field here is one that a request without
 * answered "undefined passed where a value is required".
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { ADJACENT_POSITIONS, checkHtml, checkNodes, DomWriter, isDestructive, MAX_HTML_BYTES, requireConfirm } from '../lib/browser/rdp-writer.js'

/** One walker that answers the write shapes this build answers. */
function walker(shape = {}) {
  const asked = []
  const answers = (message) => {
    asked.push(message)
    if (message.type === 'getWalker') return { walker: { actor: 'walker1', root: { actor: 'root1' } }, from: message.to }
    if (message.type === 'setInnerHTML') {
      if (typeof message.value !== 'string') return { error: true, message: 'undefined passed where a value is required' }
      return { from: message.to, type: 'newMutations', mutations: [] }
    }
    if (message.type === 'setOuterHTML') {
      if (typeof message.value !== 'string') return { error: true, message: 'undefined passed where a value is required' }
      return { from: message.to, type: 'newMutations' }
    }
    if (message.type === 'insertAdjacentHTML') {
      if (!['beforeBegin', 'beforeEnd', 'afterBegin', 'afterEnd'].includes(message.position)) {
        return { error: true, message: "Invalid position value. Must be either 'beforeBegin', 'beforeEnd', 'afterBegin' or 'afterEnd'" }
      }
      if (typeof message.html !== 'string' || typeof message.value !== 'string') {
        return { error: true, message: 'undefined passed where a value is required' }
      }
      return { from: message.to, type: 'newMutations' }
    }
    if (message.type === 'removeNode') return { from: message.to, nextSibling: { actor: 'next1' } }
    if (message.type === 'removeNodes') return { from: message.to, type: 'newMutations' }
    if (message.type === 'duplicateNode') return { from: message.to, type: 'newMutations', added: [{ actor: 'copy1' }] }
    if (message.type === 'editTagName') return { from: message.to, type: 'newMutations' }
    if (message.type === 'hideNode' || message.type === 'unhideNode') return { from: message.to }
    if (message.type === 'addPseudoClassLock' || message.type === 'removePseudoClassLock' || message.type === 'clearPseudoClassLocks') return { from: message.to }
    if (message.type === 'setMutationBreakpoints') return { from: message.to }
    if (message.type === 'getMutations') return { from: message.to, mutations: [] }
    return { from: message.to }
  }
  const client = {
    async request(body, accept, options) {
      const reply = answers(body)
      if (typeof accept === 'function' && reply !== undefined) accept(reply)
      void options
      void shape
      return reply
    },
  }
  const reader = {
    client,
    async walker() {
      return { actor: 'walker1', root: { actor: 'root1' } }
    },
  }
  return { client, reader, asked }
}

test('a destructive write is refused without confirm', () => {
  for (const action of ['remove', 'remove-many', 'set-outer-html', 'insert-adjacent', 'edit-tag', 'duplicate']) {
    assert.equal(isDestructive(action), true, action + ' should be destructive')
    assert.throws(() => requireConfirm(action, {}), /confirm:true/, action + ' should need confirm')
  }
  for (const action of ['set-inner-html', 'hide', 'unhide', 'pseudo-lock']) {
    assert.equal(isDestructive(action), false, action + ' should not be destructive')
    assert.equal(requireConfirm(action, {}), false)
  }
  assert.equal(requireConfirm('remove', { confirm: true }), true)
})

test('an empty html is a real write and a huge one is refused', () => {
  assert.equal(checkHtml('', 'setInnerHTML'), '')
  assert.equal(checkHtml('<b>x</b>', 'setInnerHTML'), '<b>x</b>')
  const huge = 'x'.repeat(MAX_HTML_BYTES + 1)
  assert.throws(() => checkHtml(huge, 'setInnerHTML'), /at most/)
})

test('a removal names at least one node and a bounded number', () => {
  assert.deepEqual(checkNodes(['a', 'b']), ['a', 'b'])
  assert.throws(() => checkNodes([]), /at least one/)
  assert.throws(() => checkNodes(undefined), /at least one/)
  const many = []
  for (let index = 0; index < 600; index += 1) many.push('n' + index)
  assert.throws(() => checkNodes(many), /at most/)
})

test('every write sends the fields this backend reads', async () => {
  assert.deepEqual(ADJACENT_POSITIONS, ['beforeBegin', 'beforeEnd', 'afterBegin', 'afterEnd'])
  const { client, reader, asked } = walker()
  const writer = new DomWriter({ reader, inspector: 'inspector1' })

  // Every write sends `value` or `html` beside its own field: a request without
  // answered "undefined passed where a value is required".
  const inner = await writer.setInnerHTML('n1', '<b>x</b>')
  assert.equal(inner.bytes, 8)
  const outer = await writer.setOuterHTML('n1', '<b>x</b>', { confirm: true })
  assert.equal(outer.action, 'set-outer-html')
  const adjacent = await writer.insertAdjacentHTML('n1', 'beforeEnd', '<i>y</i>', { confirm: true })
  assert.equal(adjacent.position, 'beforeEnd')

  // A position this build does not accept is refused before the request.
  await assert.rejects(() => writer.insertAdjacentHTML('n1', 'beforeend', '<i>y</i>', { confirm: true }), /position must be one of/)

  // A removal answers the node that took its place.
  const removed = await writer.removeNode('n1', { confirm: true })
  assert.equal(removed.nextSibling, 'next1')

  // A duplicate answers the node it made, which arrives in `newMutations`.
  const duplicated = await writer.duplicateNode('n1', { confirm: true })
  assert.equal(duplicated.node, 'copy1')

  // A destructive write without confirm never reaches the walker.
  const before = asked.length
  await assert.rejects(() => writer.removeNode('n1', {}), /confirm:true/)
  assert.equal(asked.length, before, 'a refused write sent a request')
})

test('the remaining writes name their result', async () => {
  const { reader } = walker()
  const writer = new DomWriter({ reader, inspector: 'inspector1' })
  const hidden = await writer.hideNode('n1')
  assert.equal(hidden.hidden, true)
  const shown = await writer.unhideNode('n1')
  assert.equal(shown.hidden, false)
  const locked = await writer.addPseudoClassLock('n1', ':hover')
  assert.equal(locked.pseudoClass, ':hover')
  await assert.rejects(() => writer.addPseudoClassLock('n1', ''), /pseudoClass/)
  const cleared = await writer.clearPseudoClassLocks('n1')
  assert.equal(cleared.action, 'pseudo-clear')
  const edited = await writer.editTagName('n1', 'section', { confirm: true })
  assert.equal(edited.tagName, 'section')
  await assert.rejects(() => writer.editTagName('n1', '1bad', { confirm: true }), /not a tag name/)
  const mutations = await writer.setMutationBreakpoints('n1', { attributes: true })
  assert.equal(mutations.mutations.attributes, true)
  await assert.rejects(() => writer.setMutationBreakpoints('n1', {}), /at least one/)
})
