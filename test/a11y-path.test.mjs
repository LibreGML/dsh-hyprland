/**
 * A path a read handed out is usable by the bridge, and a stale one falls back.
 *
 * The bridge addresses a node as app=<applicationIndex> plus the child indices
 * (inspect calls int(app)), and a read hands out [applicationIndex, ...]. Passing
 * the NAME with the whole path asked the bridge to read "Firefox" as an integer:
 * every re-read failed, the wait re-walked the whole tree on every round, and a
 * scoped read (Firefox's active tab) handed out a path two hops too deep, which
 * the bridge reported as "no node at index 0".
 *
 * A scripted bridge answers every request, so the shape is pinned here instead of
 * on a live application.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { locate, waitElement } from '../lib/a11y/actions.js'

/** One element as the bridge serializes it. */
function element(overrides = {}) {
  return {
    role: 'link',
    name: '首页',
    path: [2, 0, 29, 0, 0, 0, 0, 0],
    state: { enabled: true, visible: true, showing: true, focused: false, checked: false, expanded: false },
    ...overrides,
  }
}

/** A service whose only real field is the accessibility timeout. */
const service = { config: { a11y: { timeoutMs: 400 } }, env: {} }

/** A bridge that records each request and answers from a script. */
function bridge(answers = {}) {
  const requests = []
  return {
    requests,
    async request(op, payload) {
      requests.push({ op, payload })
      if (op === 'inspect') {
        if (answers.inspect instanceof Error) throw answers.inspect
        return { entry: answers.inspect ?? element() }
      }
      if (op === 'find') {
        if (answers.find instanceof Error) throw answers.find
        return { entries: answers.find ?? [element()] }
      }
      throw new Error('unexpected op ' + op)
    },
  }
}

test('a path is addressed by its application index, not by the name', async () => {
  const scripted = bridge()
  const located = await locate(service, { app: 'Firefox', path: [2, 0, 29, 0, 0, 0, 0, 0] }, { bridge: scripted })
  assert.equal(located.entry?.role, 'link')
  // The bridge calls int(app), so the index is what it has to receive, and the
  // child indices follow without the application hop.
  assert.equal(scripted.requests.length, 1)
  assert.equal(scripted.requests[0].op, 'inspect')
  assert.equal(scripted.requests[0].payload.app, 2)
  assert.deepEqual(scripted.requests[0].payload.path, [0, 29, 0, 0, 0, 0, 0])
})

test('a path the bridge cannot resolve falls back to the tree', async () => {
  // A re-render changes the path, so the path is answered with entry:null and
  // the tree is searched: answering null without searching made every caller
  // that carried a stale path fail forever.
  const scripted = bridge({ inspect: new Error('no node at index 0'), find: [element({ path: [2, 0, 30, 1] })] })
  const located = await locate(service, { app: 'Firefox', path: [2, 0, 29, 0] }, { bridge: scripted })
  assert.equal(located.entry?.role, 'link')
  assert.equal(scripted.requests[0].op, 'inspect')
  assert.equal(scripted.requests[1].op, 'find')
})

test('a wait re-reads a known path instead of walking the tree', async () => {
  const scripted = bridge()
  const result = await waitElement(service, { app: 'Firefox', role: 'link', query: '首页', path: [2, 0, 29, 0, 0, 0, 0, 0] }, { which: 'appear', bridge: scripted, timeoutMs: 2000, intervalMs: 1 })
  assert.equal(result.matched, true)
  assert.equal(result.rounds, 1)
  // One inspect and no find: walking the tree again cost 135 ms a round, while
  // inspecting the known node costs 2 ms.
  assert.equal(scripted.requests.filter((request) => request.op === 'find').length, 0)
  assert.equal(scripted.requests.filter((request) => request.op === 'inspect').length, 1)
})

test('a wait falls back to the tree when its path is stale', async () => {
  const scripted = bridge({ inspect: new Error('no node at index 0'), find: [element({ path: [2, 0, 30, 1] })] })
  const result = await waitElement(service, { app: 'Firefox', role: 'link', query: '首页', path: [2, 0, 29, 0] }, { which: 'appear', bridge: scripted, timeoutMs: 2000, intervalMs: 1 })
  assert.equal(result.matched, true)
  assert.ok(result.rounds >= 2, 'the wait should spend one round on the stale path')
})
