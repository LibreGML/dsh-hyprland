/**
 * The bulk-select gate is a real option: it must default to refusing, and it
 * must be switchable from configuration.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeConfig } from '../lib/core/config.js'
import { classify } from '../lib/safety/risk.js'

test('allowBulkSelect defaults to off', () => {
  assert.equal(normalizeConfig({}).safety.allowBulkSelect, false)
})

test('allowBulkSelect can be turned on from configuration', () => {
  assert.equal(normalizeConfig({ safety: { allowBulkSelect: true } }).safety.allowBulkSelect, true)
})

test('select-all is refused by default and allowed when enabled', () => {
  const off = normalizeConfig({}).safety.allowBulkSelect
  assert.equal(classify({ name: '全选', rowCount: 12 }, { allowBulkSelect: off }).level, 'destructive')
  const on = normalizeConfig({ safety: { allowBulkSelect: true } }).safety.allowBulkSelect
  assert.equal(classify({ name: '全选', rowCount: 12 }, { allowBulkSelect: on }).level, 'safe')
})
