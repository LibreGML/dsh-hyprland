/**
 * The tree cache is keyed by everything that changes the answer.
 *
 * A cheap walk (withRect:false) that hit the cached geometry answered every
 * element with a rectangle it had never read, which is exactly what the option
 * exists to avoid: a caller that only needs roles and names paid for extents it
 * asked not to read. The application and the active-tab scope are part of the
 * key for the same reason.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { a11y, clearTreeCache } from '../lib/a11y.js'

/** One scripted bridge that answers a tree with or without geometry. */
function bridge() {
  const requests = []
  return {
    requests,
    async request(op, payload) {
      requests.push({ op, payload })
      if (op === 'status' || op === 'set-status') return { enabled: true, available: true }
      if (op !== 'tree') throw new Error('unexpected op ' + op)
      return {
        entries: [{
          role: 'panel',
          name: 'obs',
          path: [2, 0],
          children: 0,
          app: payload.app ?? 'obs',
          pid: 100,
          ...(payload.withRect === false ? {} : { rect: { x: 10, y: 20, w: 30, h: 40 } }),
        }],
        nodes: 1,
      }
    },
    async start() {},
    close() {},
    get running() {
      return true
    },
  }
}

/** A service whose reads go through the scripted bridge. */
function service() {
  return {
    config: { a11y: { timeoutMs: 500, enabled: true, autoEnable: false }, browser: {} },
    env: {},
    async windows() {
      return []
    },
    async monitors() {
      return { monitors: [] }
    },
    async layers() {
      return {}
    },
  }
}

test('a cheap walk does not inherit the geometry of a full walk', async () => {
  // The cache is module-level, so each case starts from a known state instead
  // of inheriting what another case cached.
  clearTreeCache()
  const scripted = bridge()
  // The full walk is read first and cached, then the cheap one: a key without
  // withRect hit that cache and returned the rectangle.
  const full = await a11y(service(), { action: 'tree', app: 'waybar', withRect: true, bridge: scripted })
  const cheap = await a11y(service(), { action: 'tree', app: 'waybar', withRect: false, bridge: scripted })
  const fullElements = (full.apps ?? []).flatMap((app) => app.elements ?? [])
  const cheapElements = (cheap.apps ?? []).flatMap((app) => app.elements ?? [])
  assert.equal(fullElements.length, 1)
  assert.equal(cheapElements.length, 1)
  assert.ok(fullElements[0].logical !== null, 'the full walk should report geometry')
  assert.equal(cheapElements[0].logical, null, 'the cheap walk reported geometry it never read')
  // Two walks were made, not one: the second was not answered from the cache.
  assert.equal(scripted.requests.filter((request) => request.op === 'tree').length, 2)
  assert.equal(scripted.requests.filter((request) => request.op === 'tree')[1].payload.withRect, false)
})

test('a repeated cheap walk is answered from the cache', async () => {
  clearTreeCache()
  const scripted = bridge()
  await a11y(service(), { action: 'tree', app: 'waybar', withRect: false, bridge: scripted })
  const again = await a11y(service(), { action: 'tree', app: 'waybar', withRect: false, bridge: scripted })
  assert.equal(again.cached, true)
  assert.equal(scripted.requests.filter((request) => request.op === 'tree').length, 1)
})

test('another application is not answered from a different one', async () => {
  clearTreeCache()
  const scripted = bridge()
  await a11y(service(), { action: 'tree', app: 'waybar', withRect: true, bridge: scripted })
  const other = await a11y(service(), { action: 'tree', app: 'obs', withRect: true, bridge: scripted })
  // The application is part of the key: sharing it answered the tree of obs
  // with the one cached for waybar.
  assert.equal(other.cached, undefined)
  assert.equal(scripted.requests.filter((request) => request.op === 'tree').length, 2)
})
