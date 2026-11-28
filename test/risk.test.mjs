/**
 * A control that removes data must be refused before the pointer moves.
 * This is the guard that should have existed when fifteen records were deleted.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { BULK_PATTERNS, DESTRUCTIVE_PATTERNS, classify, guard, matchesAny } from '../lib/safety/risk.js'

test('a delete button is destructive in Chinese and English', () => {
  for (const label of ['删除', '永久删除', 'Delete', 'delete row', 'Remove', '清空', '重置', '退出登录', 'Log out']) {
    const risk = classify({ name: label })
    assert.equal(risk.level, 'destructive', label + ' should be destructive: ' + JSON.stringify(risk))
  }
})

test('an ordinary button is not destructive', () => {
  for (const label of ['查询', '搜索', '上一页', '下一页', '关闭', 'Search', 'Next', 'Close', '导出']) {
    assert.equal(classify({ name: label }).level, 'safe', label + ' should be safe')
  }
})

test('a save button is a caution, not a blocker', () => {
  for (const label of ['保存', '提交', '发送', 'Save', 'Submit']) {
    assert.equal(classify({ name: label }).level, 'caution', label + ' should be caution')
  }
})

test('a tab labelled 删除 in a sentence still reads as destructive', () => {
  assert.equal(classify({ name: '确认删除该条记录' }).level, 'destructive')
  assert.equal(classify({ description: 'this will remove the account' }).level, 'destructive')
})

test('the label can live in the text, the description or one piece', () => {
  assert.equal(classify({ text: '删除' }).level, 'destructive')
  assert.equal(classify({ pieces: [{ text: '删除' }] }).level, 'destructive')
  assert.equal(classify({ name: 'toolbar', pieces: [{ text: '清空全部' }] }).level, 'destructive')
})

test('select-all on a multi-row list is destructive, on one row it is not', () => {
  const risk = classify({ name: '全选' }, { allowBulkSelect: false })
  assert.equal(risk.level, 'destructive')
  const empty = classify({ name: '全选', rowCount: 0 }, { allowBulkSelect: false })
  assert.equal(empty.level, 'safe', 'select-all with no rows selects nothing')
  const one = classify({ name: 'Select all', rowCount: 1 }, { allowBulkSelect: false })
  assert.equal(one.level, 'safe')
  const allowed = classify({ name: '全选', rowCount: 40 }, { allowBulkSelect: true })
  assert.equal(allowed.level, 'safe')
})

test('guard refuses without confirm and says why', () => {
  assert.throws(() => guard({ name: '删除' }, {}), (error) => {
    assert.match(String(error.message), /Refusing to activate/)
    assert.match(String(error.message), /confirm: true/)
    return true
  })
})

test('guard allows a confirmed destructive click', () => {
  const risk = guard({ name: '删除' }, { confirm: true })
  assert.equal(risk.level, 'destructive')
  assert.equal(risk.blocked, false)
})

test('guard passes a safe control through untouched', () => {
  const risk = guard({ name: '查询' }, {})
  assert.equal(risk.level, 'safe')
  assert.equal(risk.blocked, false)
})

test('dry run reports what it would have blocked', () => {
  const risk = guard({ name: '删除' }, { dryRun: true })
  assert.equal(risk.blocked, true)
  assert.equal(risk.would, 'click')
})

test('Latin words match whole words only', () => {
  assert.equal(matchesAny('delete', DESTRUCTIVE_PATTERNS), 'delete')
  assert.equal(matchesAny('deleted items', DESTRUCTIVE_PATTERNS), null, 'a label about deleted items is not a delete action')
  assert.equal(matchesAny('deletion of this row', DESTRUCTIVE_PATTERNS), 'deletion')
  assert.equal(matchesAny('clearly visible', DESTRUCTIVE_PATTERNS), null)
  assert.equal(matchesAny('删除缓存', DESTRUCTIVE_PATTERNS), '删除')
})

test('the whole-word helper is exported for the vocabulary itself', () => {
  assert.ok(Array.isArray(BULK_PATTERNS))
  assert.ok(BULK_PATTERNS.includes('全选'))
})
