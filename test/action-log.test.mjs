/**
 * The action log: what was done (history) and what can be put back (undo).
 * Pure module, so nothing here needs a browser.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { ActionLog, snapshotContext, snapshotPage } from '../lib/core/action-log.js'

const PAGE = {
  url: 'file:///tmp/fixture.html',
  title: '测试页',
  lines: [
    { text: '实习日志（测试页）' },
    { text: '日历标题：2026年11月' },
    { text: '2026-11-27 需求评审 已读' },
    { text: '2026-11-28 接口联调 未读' },
  ],
  elements: [
    { role: 'button', name: '查询', checked: false },
    { role: 'checkbox', name: '我已阅读', checked: true },
  ],
  tables: [{ headers: ['日期', '内容', '状态'], rows: [['2026-11-27', '需求评审', '已读'], ['2026-11-28', '接口联调', '未读']] }],
  modal: { present: false },
  scroll: { x: 0, y: 0 },
}

test('an empty log answers instead of failing', async () => {
  const log = new ActionLog()
  const history = log.history()
  assert.equal(history.count, 0)
  assert.equal(history.total, 0)
  assert.deepEqual(history.entries, [])
  const undo = await log.undo()
  assert.equal(undo.undone, false)
  assert.match(undo.reason, /nothing has been recorded/)
})

test('a record is semantic, never a coordinate', () => {
  const log = new ActionLog()
  log.record({
    action: 'click',
    app: 'firefox',
    url: PAGE.url,
    target: { id: 'el:0:2', role: 'button', name: '删除' },
    result: { status: 'blocked', verified: false, risk: 'destructive' },
  })
  const [entry] = log.history().entries
  assert.equal(entry.action, 'click')
  assert.equal(entry.target.name, '删除')
  assert.equal(entry.result.status, 'blocked')
  assert.equal('x' in entry, false)
  assert.equal('rect' in entry, false)
})

test('history is newest first and honours limit/action/status', () => {
  const log = new ActionLog()
  log.record({ action: 'click', target: { name: '查询' }, result: { status: 'ok' } })
  log.record({ action: 'fill', target: { name: '日志内容' }, result: { status: 'ok' } })
  log.record({ action: 'click', target: { name: '删除' }, result: { status: 'blocked' } })
  assert.deepEqual(log.history().entries.map((entry) => entry.target.name), ['删除', '日志内容', '查询'])
  assert.deepEqual(log.history({ limit: 1 }).entries.map((entry) => entry.target.name), ['删除'])
  assert.deepEqual(log.history({ action: 'click' }).entries.map((entry) => entry.target.name), ['删除', '查询'])
  assert.deepEqual(log.history({ status: 'blocked' }).entries.map((entry) => entry.target.name), ['删除'])
  assert.equal(log.history({ sinceSeq: 1 }).count, 2)
})

test('the log is bounded', () => {
  const log = new ActionLog({ limit: 10 })
  for (let index = 0; index < 40; index += 1) log.record({ action: 'click', target: { name: 'n' + index } })
  assert.equal(log.history({ limit: 100 }).count, 10)
  assert.equal(log.history().total, 10)
  assert.equal(log.history().entries[0].target.name, 'n39')
})

test('undo reverts the newest undoable value and verifies the read back', async () => {
  const log = new ActionLog()
  let value = '旧的'
  log.record({
    action: 'fill',
    target: { name: '日志内容', value: '旧的' },
    result: { status: 'ok', verified: true },
    undo: async () => {
      value = '旧的'
      return { ok: value === '旧的', value }
    },
  })
  value = '新的'
  const undone = await log.undo()
  assert.equal(undone.undone, true)
  assert.equal(value, '旧的')
  assert.equal(undone.verified, true)
  assert.equal(undone.after, '旧的')
})

test('a second undo does not repeat the first', async () => {
  const log = new ActionLog()
  let calls = 0
  log.record({
    action: 'fill',
    target: { value: 'a' },
    undo: async () => {
      calls += 1
      return { ok: true, value: 'a' }
    },
  })
  assert.equal((await log.undo()).undone, true)
  const again = await log.undo()
  assert.equal(again.undone, false)
  assert.match(again.reason, /already been undone/)
  assert.equal(calls, 1, 'the same record is never reverted twice')
})

test('several undos walk backwards one record at a time', async () => {
  const log = new ActionLog()
  const restored = []
  log.record({ action: 'fill', target: { name: '第一', value: 'a' }, undo: async () => { restored.push('a'); return { ok: true, value: 'a' } } })
  log.record({ action: 'fill', target: { name: '第二', value: 'b' }, undo: async () => { restored.push('b'); return { ok: true, value: 'b' } } })
  assert.deepEqual((await log.undo()).target.name, '第二')
  assert.deepEqual((await log.undo()).target.name, '第一')
  assert.deepEqual(restored, ['b', 'a'])
  assert.equal(log.undoableCount, 0)
})

test('a server-side action is reported as not undoable, with the reason', async () => {
  const log = new ActionLog()
  log.record({
    action: 'click',
    target: { name: '删除' },
    result: { status: 'ok', verified: true },
    undoReason: 'the row was removed on the server',
  })
  const undone = await log.undo()
  assert.equal(undone.undone, false)
  assert.match(undone.reason, /cannot be reverted/)
  assert.match(undone.reason, /server/)
  assert.equal(undone.entry.target.name, '删除')
})

test('a dry-run undo reports without writing', async () => {
  const log = new ActionLog()
  let calls = 0
  log.record({ action: 'fill', target: { value: 'a' }, undo: async () => { calls += 1; return { ok: true, value: 'a' } } })
  const undone = await log.undo({ dryRun: true })
  assert.equal(undone.undone, false)
  assert.equal(undone.dryRun, true)
  assert.equal(calls, 0)
})

test('a failed undo keeps the record undoable and says why', async () => {
  const log = new ActionLog()
  log.record({ action: 'fill', target: { value: 'a' }, undo: async () => ({ ok: false, error: 'the field is gone' }) })
  const undone = await log.undo()
  assert.equal(undone.undone, false)
  assert.match(undone.reason, /field is gone/)
  assert.equal(log.undoableCount, 1)
})

test('the snapshot of a destructive click keeps the text, not a picture', () => {
  const snapshot = snapshotPage(PAGE)
  assert.equal(snapshot.url, PAGE.url)
  assert.equal(snapshot.rowCount, 2)
  assert.equal(snapshot.checked, 1)
  assert.deepEqual(snapshot.tables[0].headers, ['日期', '内容', '状态'])
  assert.deepEqual(snapshot.tables[0].rows[0], ['2026-11-27', '需求评审', '已读'])
  assert.ok(snapshot.lines.includes('日历标题：2026年11月'))
  for (const key of ['image', 'path', 'bytes']) assert.equal(key in snapshot, false)
})

test('a snapshot is bounded and marks truncation', () => {
  const page = { ...PAGE, lines: Array.from({ length: 300 }, (unused, index) => ({ text: 'line ' + index })) }
  const snapshot = snapshotPage(page, { maxLines: 10, maxRows: 1 })
  assert.equal(snapshot.lines.length, 10)
  assert.equal(snapshot.truncated, true)
  assert.equal(snapshot.tables[0].rows.length, 1)
})

test('the context names the URL, rows, selection and scroll', () => {
  const context = snapshotContext(PAGE)
  assert.equal(context.url, PAGE.url)
  assert.equal(context.rows, 2)
  assert.equal(context.checked, 1)
  assert.deepEqual(context.scroll, { x: 0, y: 0 })
  assert.equal(snapshotContext(null), null)
})

test('clear drops everything', () => {
  const log = new ActionLog()
  log.record({ action: 'click', target: { name: '查询' } })
  log.clear()
  assert.equal(log.history().total, 0)
  assert.equal(log.undoableCount, 0)
})
