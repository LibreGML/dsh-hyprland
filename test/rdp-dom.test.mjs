/**
 * The DOM and style reading, driven by walker replies shaped as this build
 * answers them.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { FrameDecoder, pack } from '../lib/browser/rdp.js'
import { DomReader, attributesToMap } from '../lib/browser/rdp-dom.js'

/** A walker that answers a document of the given shape. */
function walker(shape) {
  const asked = []
  const answers = (message) => {
    asked.push(message)
    // The walker names the document node it starts at, which is what the walk
    // expands: a walker without a root is a walk that visits nothing.
    if (message.type === 'getWalker') return { walker: { actor: 'walker1', root: { actor: 'root1', nodeName: '#document', nodeType: 9 } }, from: message.to }
    if (message.type === 'children') {
      // The node is required: without one this revision answers an empty list.
      const key = message.node === 'root1' ? 'root' : message.node
      return { from: message.to, node: shape[key]?.self ?? null, nodes: shape[key]?.children ?? [] }
    }
    if (message.type === 'getNode') return { from: message.to, ...shape[message.actor]?.self }
    // The walker answers one node for a selector, and only when it names the
    // node it searches: without one the real backend answers nothing.
    if (message.type === 'querySelector') {
      if (typeof message.node !== 'string' || message.node === '') return { from: message.to }
      return { from: message.to, ...(shape.root?.query ?? {}) }
    }
    // The style reads live on the page style actor the inspector hands over.
    if (message.type === 'getPageStyle') return { from: message.to, pageStyle: { actor: 'pagestyle1' } }
    if (message.type === 'getComputed') return { from: message.to, computed: shape[message.node]?.computed ?? {} }
    if (message.type === 'getApplied') return { from: message.to, entries: shape[message.node]?.applied ?? [] }
    if (message.type === 'getStyleSheets') return { from: message.to, sheets: shape.sheets ?? [] }
    if (message.type === 'getMatchedSelectors') {
      // The property is required by the backend: without it the real one
      // answers "undefined passed where a value is required".
      if (typeof message.property !== 'string' || message.property === '') return { error: true, message: 'undefined passed where a value is required', from: message.to }
      return { from: message.to, matched: shape[message.node]?.matched ?? [] }
    }
    return null
  }
  const client = {
    async request(body) {
      return answers(body) ?? { error: 'unanswered', from: body.to }
    },
  }
  return { client, asked }
}

const node = (actor, name, children = [], extra = {}) => ({ actor, nodeName: name, nodeType: 1, hasChildren: children.length > 0, attributes: [], ...extra, children })

test('every node of the document is visited, not a sample', async () => {
  const body = node('n2', 'BODY')
  const second = node('n4', 'SPAN', [])
  // The DIV really has a child, so hasChildren follows the shape: a fixture that
  // says "no children" for a node the walk is meant to descend into made the
  // walk skip SPAN and the test assert against its own broken data.
  const first = node('n3', 'DIV', [second], { attributes: [['id', 'main'], ['class', 'a b']] })
  const { client } = walker({
    // The document itself is answered as "node" beside its children, which is the
    // shape this revision sends for the root of a document.
    root: { self: { actor: 'n1', nodeName: '#document', nodeType: 9, hasChildren: true }, children: [body, first] },
    n2: { children: [] },
    n3: { children: [second] },
    n4: { children: [] },
  })
  const reader = new DomReader(client, 'inspector1')
  const tree = await reader.tree()
  // The document root plus its children: the root answers "node", its children
  // answer "nodes", and both are visited.
  assert.equal(tree.count, tree.nodes.length)
  assert.ok(tree.count >= 4, 'visited ' + tree.count + ' nodes')
  assert.equal(tree.truncated, false)
  const names = tree.nodes.map((entry) => entry.nodeName)
  for (const expected of ['BODY', 'DIV', 'SPAN']) assert.ok(names.includes(expected), expected + ' missing from ' + names.join(','))
})

test('the attributes of a node read as a map', () => {
  assert.deepEqual(attributesToMap([['id', 'main'], ['class', 'a b']]), { id: 'main', class: 'a b' })
  // The other shape a reply uses: a list of {name, value}.
  assert.deepEqual(attributesToMap([{ name: 'href', value: '/x' }]), { href: '/x' })
  assert.deepEqual(attributesToMap(undefined), {})
})

test('every computed property is returned, not a chosen list', async () => {
  const properties = {}
  // The browser computes hundreds of properties; a front end that asks must get
  // all of them, so the list is not filtered here.
  for (let index = 0; index < 300; index += 1) properties['prop-' + index] = String(index)
  const { client } = walker({ n1: { computed: properties } })
  const reader = new DomReader(client, 'inspector1')
  const computed = await reader.computed('n1')
  assert.equal(computed.count, 300)
  assert.equal(computed.properties['prop-0'], '0')
  assert.equal(computed.properties['prop-299'], '299')
  assert.equal(Object.keys(computed.properties).length, 300)
})

test('a computed style list is accepted as well as a map', async () => {
  const { client } = walker({ n1: { computed: [{ name: 'color', value: 'rgb(0,0,0)' }, { name: 'display', value: 'block' }] } })
  const reader = new DomReader(client, 'inspector1')
  const computed = await reader.computed('n1')
  assert.equal(computed.count, 2)
  assert.equal(computed.properties.color, 'rgb(0,0,0)')
  assert.equal(computed.properties.display, 'block')
})

test('the applied rules say which declaration lost and why', async () => {
  const { client } = walker({
    n1: {
      // The fields this backend really answers: selectors and their
      // specificity, and a "priority" that carries !important.
      applied: [{
        rule: {
          actor: 'rule1',
          selectors: ['.a'],
          selectorsSpecificity: [[0, 1, 0]],
          href: 'https://a.test/app.css',
          line: 3,
          origin: 'author',
          isSystem: false,
          traits: { canSetRuleText: true },
          declarations: [
            { name: 'color', value: 'red', priority: '', text: 'color: red;' },
            { name: 'margin', value: '0', priority: 'important', text: 'margin: 0 !important;' },
          ],
        },
      }],
    },
  })
  const reader = new DomReader(client, 'inspector1')
  const applied = await reader.applied('n1')
  assert.equal(applied.count, 1)
  const [rule] = applied.rules
  // The selector is read from "selectors": reading "selectorText" left every
  // rule with an empty selector (measured on Firefox 161).
  assert.equal(rule.selector, '.a')
  assert.deepEqual(rule.selectors, ['.a'])
  assert.deepEqual(rule.specificity, [[0, 1, 0]])
  assert.equal(rule.href, 'https://a.test/app.css')
  assert.equal(rule.line, 3)
  assert.equal(rule.editable, true)
  assert.equal(rule.declarations.length, 2)
  assert.equal(rule.declarations[0].important, false)
  // "!important" arrives as the "priority" field, not as a flag.
  assert.equal(rule.declarations[1].important, true)
  // This backend does not report whether a declaration lost, so it is null and
  // the caller is told, rather than false (which would claim it won).
  assert.equal(rule.declarations[0].overridden, null)
})

test('the matched selectors name which rule won each property', async () => {
  const { client } = walker({
    n1: {
      matched: [
        { rule: { selectorText: '.a', href: 'https://a.test/a.css', line: 2 }, status: 'matched', name: 'margin', value: '10px' },
        { rule: { selectorText: '.b', href: 'https://a.test/b.css', line: 5 }, status: 'overridden', name: 'margin', value: '20px', overriddenBy: '.a' },
      ],
    },
  })
  const reader = new DomReader(client, 'inspector1')
  const matched = await reader.matched('n1', { property: 'margin' })
  assert.equal(matched.count, 2)
  assert.equal(matched.property, 'margin')
  assert.equal(matched.matched[0].selector, '.a')
  assert.equal(matched.matched[0].status, 'matched')
  assert.equal(matched.matched[1].status, 'overridden')
  // Which rule won is what makes this read different from the applied list.
  assert.equal(matched.matched[1].overriddenBy, '.a')
  // The property is required: this interface answers per property, so asking
  // for none is refused rather than answered with a made-up default.
  await assert.rejects(() => reader.matched('n1'), /needs the CSS property/)
})

test('a declaration this backend does not mark is null, not false', async () => {
  const { client } = walker({
    n1: {
      applied: [{
        rule: {
          actor: 'rule1',
          selectors: ['html', 'body'],
          selectorsSpecificity: [[0, 0, 1], [0, 0, 1]],
          href: 'about:welcome',
          declarations: [{ name: 'margin', value: '0', priority: '' }],
        },
      }],
    },
  })
  const reader = new DomReader(client, 'inspector1')
  const applied = await reader.applied('n1')
  const [rule] = applied.rules
  // The selector list is joined for a reader and kept as a list for a machine.
  assert.equal(rule.selector, 'html, body')
  assert.deepEqual(rule.selectors, ['html', 'body'])
  assert.equal(rule.declarations[0].overridden, null)
})

test('every style sheet is listed', async () => {
  const { client } = walker({
    sheets: [
      { actor: 's1', href: 'https://a.test/a.css', title: 'a', disabled: false, isSystem: false, ruleCount: 12 },
      { actor: 's2', href: 'chrome://b.css', title: 'user', disabled: true, isSystem: true, ruleCount: 0 },
    ],
  })
  const reader = new DomReader(client, 'inspector1')
  const sheets = await reader.sheets()
  assert.equal(sheets.count, 2)
  assert.equal(sheets.sheets[0].href, 'https://a.test/a.css')
  assert.equal(sheets.sheets[0].ruleCount, 12)
  assert.equal(sheets.sheets[1].isSystem, true)
  assert.equal(sheets.sheets[1].disabled, true)
})

test('a selector query answers the node the walker matched', async () => {
  // The walker answers `querySelector` with ONE node (measured on 161), so the
  // fixture answers one node and the reader reports it as the single match. It is
  // also the only read that reaches a deep node: the document reports no
  // children on this build, so a match over the tree stopped at the top level.
  const { client } = walker({
    root: {
      self: { actor: 'root1', nodeName: '#document', nodeType: 9, hasChildren: true },
      query: { node: node('n2', 'DIV', [], { attributes: [['class', 'item other']] }) },
    },
    n2: { children: [] },
  })
  const reader = new DomReader(client, 'inspector1')
  const found = await reader.query('.item')
  assert.equal(found.count, 1)
  assert.equal(found.selector, '.item')
  assert.equal(found.nodes[0].actor, 'n2')
  assert.equal(found.sourceOfMatch, 'walker')
  assert.equal(found.truncated, false)
  await assert.rejects(() => reader.query('  '), /needs a CSS selector/)
})

test('a selector that matches nothing answers a count of zero', async () => {
  // A selector with no match is an answer of no node: it is a miss and not a
  // refusal, so the caller reads count 0 instead of an error.
  const { client } = walker({
    root: { self: { actor: 'root1', nodeName: '#document', nodeType: 9, hasChildren: true }, query: {} },
  })
  const reader = new DomReader(client, 'inspector1')
  const found = await reader.query('#nope')
  assert.equal(found.count, 0)
  assert.deepEqual(found.nodes, [])
  assert.equal(found.truncated, false)
})

test('a tree larger than the ceiling says it was truncated', async () => {
  const children = []
  for (let index = 0; index < 50; index += 1) children.push(node('n' + index, 'DIV'))
  const shape = { root: { self: { actor: 'root1', nodeName: '#document', nodeType: 9, hasChildren: true }, children } }
  for (const child of children) shape[child.actor] = { children: [] }
  const { client } = walker(shape)
  const reader = new DomReader(client, 'inspector1')
  const tree = await reader.tree({ maxNodes: 10 })
  // The visit stops at the ceiling and says so: a caller that reads "count" as
  // the size of the page would otherwise conclude a truncated page is complete.
  assert.equal(tree.count, 10)
  assert.equal(tree.truncated, true)
})

test('a refused inspection is reported with the type that failed', async () => {
  const client = {
    async request(body) {
      if (body.type === 'getWalker') return { walker: { actor: 'walker1', root: { actor: 'root1' } } }
      if (body.type === 'getPageStyle') return { pageStyle: { actor: 'pagestyle1' }, from: body.to }
      return { error: true, message: 'nope', from: body.to }
    },
  }
  const reader = new DomReader(client, 'inspector1')
  await assert.rejects(() => reader.computed('n1'), /getComputed failed: nope/)
})
