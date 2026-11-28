/**
 * A wait must resolve on the event, and a timeout must be an ordinary answer.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { ChangeFeed } from '../lib/core/change-feed.js'

test('a waiter resolves when a matching change arrives', async () => {
  const feed = new ChangeFeed()
  const pending = feed.waitFor((change) => change.kind === 'dom' && change.text === '保存成功', { timeoutMs: 2000 })
  setTimeout(() => feed.publish({ kind: 'dom', text: '正在加载' }), 5)
  setTimeout(() => feed.publish({ kind: 'dom', text: '保存成功' }), 15)
  const result = await pending
  assert.equal(result.matched, true)
  assert.equal(result.change.text, '保存成功')
  assert.ok(result.elapsedMs >= 0)
})

test('a change published before the wait is still found', async () => {
  const feed = new ChangeFeed()
  const published = feed.publish({ kind: 'window', name: 'openwindow' })
  const result = await feed.waitFor((change) => change.kind === 'window', {
    timeoutMs: 50,
    sinceGeneration: published.seq - 1,
  })
  assert.equal(result.matched, true)
  assert.equal(result.elapsedMs, 0)
})

test('a timeout reports matched:false instead of throwing', async () => {
  const feed = new ChangeFeed()
  const result = await feed.waitFor(() => false, { timeoutMs: 40 })
  assert.equal(result.matched, false)
  assert.equal(result.change, null)
  assert.ok(result.elapsedMs >= 35)
})

test('a throwing predicate does not break the feed', async () => {
  const feed = new ChangeFeed()
  const pending = feed.waitFor(() => {
    throw new Error('bad predicate')
  }, { timeoutMs: 30 })
  feed.publish({ kind: 'other' })
  const result = await pending
  assert.equal(result.matched, false)
})

test('the buffer is bounded and recent() returns the tail', () => {
  const feed = new ChangeFeed({ buffer: 16 })
  for (let index = 0; index < 50; index += 1) feed.publish({ kind: 'tick', index })
  assert.equal(feed.size, 16)
  const recent = feed.recent(3)
  assert.deepEqual(recent.map((entry) => entry.index), [47, 48, 49])
})

test('generation moves with every publish', () => {
  const feed = new ChangeFeed()
  assert.equal(feed.generation, 0)
  feed.publish({ kind: 'a' })
  feed.publish({ kind: 'b' })
  assert.equal(feed.generation, 2)
})

test('aborting a waiter rejects without leaking it', async () => {
  const feed = new ChangeFeed()
  const controller = new AbortController()
  const pending = feed.waitFor(() => true, { timeoutMs: 5000, signal: controller.signal })
  controller.abort()
  await assert.rejects(() => pending, /aborted|abort/i)
  assert.equal(feed.size, 0)
})

test('dispose resolves every waiter as unmatched', async () => {
  const feed = new ChangeFeed()
  const pending = feed.waitFor(() => false, { timeoutMs: 5000 })
  feed.dispose()
  const result = await pending
  assert.equal(result.matched, false)
})
