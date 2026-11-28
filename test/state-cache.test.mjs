/**
 * The read cache must serve a value without asking twice, and must stop serving
 * it the moment something that can change it happens.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { StateCache } from '../lib/core/state-cache.js'

test('a second read inside the window is served from the cache', async () => {
  const cache = new StateCache({ ttlMs: 1000 })
  let calls = 0
  const load = async () => {
    calls += 1
    return { n: calls }
  }
  const first = await cache.read('monitors', load)
  const second = await cache.read('monitors', load)
  assert.equal(first.cached, false)
  assert.equal(second.cached, true)
  assert.equal(second.value.n, 1)
  assert.equal(calls, 1)
})

test('concurrent readers share one request', async () => {
  const cache = new StateCache({ ttlMs: 1000 })
  let calls = 0
  const load = async () => {
    calls += 1
    await new Promise((resolve) => setTimeout(resolve, 20))
    return calls
  }
  const results = await Promise.all([cache.read('windows', load), cache.read('windows', load), cache.read('windows', load)])
  assert.equal(calls, 1)
  assert.deepEqual(results.map((entry) => entry.value), [1, 1, 1])
})

test('an event that changes the shape invalidates the cache', async () => {
  const cache = new StateCache({ ttlMs: 60000 })
  let calls = 0
  const load = async () => {
    calls += 1
    return calls
  }
  await cache.read('windows', load)
  assert.equal(StateCache.changesShape('openwindow'), true)
  assert.equal(StateCache.changesShape('windowtitlev2'), true)
  assert.equal(StateCache.changesShape('submap'), true)
  assert.equal(StateCache.changesShape('bell'), false)
  assert.equal(StateCache.changesShape('screencastv2'), false)
  cache.invalidate()
  const after = await cache.read('windows', load)
  assert.equal(after.cached, false)
  assert.equal(after.value, 2)
})

test('fresh:true bypasses a warm cache', async () => {
  const cache = new StateCache({ ttlMs: 60000 })
  let calls = 0
  const load = async () => {
    calls += 1
    return calls
  }
  await cache.read('layers', load)
  const fresh = await cache.read('layers', load, { fresh: true })
  assert.equal(fresh.cached, false)
  assert.equal(fresh.value, 2)
})

test('a failed read is not cached', async () => {
  const cache = new StateCache({ ttlMs: 60000 })
  let calls = 0
  const load = async () => {
    calls += 1
    if (calls === 1) throw new Error('socket gone')
    return 'ok'
  }
  await assert.rejects(() => cache.read('monitors', load), /socket gone/)
  const second = await cache.read('monitors', load)
  assert.equal(second.value, 'ok')
  assert.equal(calls, 2)
})

test('an expired entry is reloaded', async () => {
  const cache = new StateCache({ ttlMs: 20 })
  let calls = 0
  const load = async () => {
    calls += 1
    return calls
  }
  await cache.read('activeWindow', load)
  await new Promise((resolve) => setTimeout(resolve, 35))
  const second = await cache.read('activeWindow', load)
  assert.equal(second.cached, false)
  assert.equal(second.value, 2)
})

test('drop removes one key only', async () => {
  const cache = new StateCache({ ttlMs: 60000 })
  let calls = 0
  const load = async () => {
    calls += 1
    return calls
  }
  await cache.read('a', load)
  await cache.read('b', load)
  cache.drop('a')
  assert.equal((await cache.read('a', load)).value, 3)
  assert.equal((await cache.read('b', load)).value, 2)
})
