/**
 * The extra rows: a font, a simulated check, and the two fields that decide
 * whether a read is a pass or an absence.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { compatibilityRow, fontFaceRow, resolvedUrlRow, SIMULATE_TYPES, simulateRow } from '../lib/browser/rdp-extra.js'

test('a font face keeps what a fingerprint reads', () => {
  const row = fontFaceRow({
    name: 'Maple Mono NF CN Regular',
    CSSFamilyName: 'Maple Mono NF CN',
    CSSGeneric: 'system-ui',
    URI: '',
    format: '',
    version: 'Version 7.900',
    localName: '',
  })
  assert.equal(row.name, 'Maple Mono NF CN Regular')
  assert.equal(row.cssFamilyName, 'Maple Mono NF CN')
  assert.equal(row.cssGeneric, 'system-ui')
  assert.equal(row.version, 'Version 7.900')
  // An empty URI and an empty local name are absent, which is null and not "".
  assert.equal(row.uri, null)
  assert.equal(row.localName, null)
  // A web font names its URI, which a fingerprint reads as a distinct font.
  assert.equal(fontFaceRow({ name: 'x', URI: 'https://a/b.woff' }).uri, 'https://a/b.woff')
})

test('a simulated check reads no-violation as a pass', () => {
  assert.deepEqual(SIMULATE_TYPES, ['CONTRAST', 'TEXT_LABEL', 'KEYBOARD'])
  // `{value:false}` means no violation was found, which is a PASS: reading it
  // as "no result" inverts the verdict.
  const passed = simulateRow({ value: false }, ['CONTRAST'])
  assert.equal(passed.violation, false)
  assert.equal(passed.passed, true)
  assert.deepEqual(passed.checks, ['CONTRAST'])
  const failed = simulateRow({ value: true }, ['CONTRAST', 'TEXT_LABEL'])
  assert.equal(failed.violation, true)
  assert.equal(failed.passed, false)
  // An empty check list falls back to no named check, never to all of them
  // silently: the caller reads `checks: []`.
  assert.deepEqual(simulateRow({ value: false }, []).checks, [])
})

test('a resolved URL names the absolute URL and its parts', () => {
  const row = resolvedUrlRow('https://a.b/c/d')
  assert.equal(row.url, 'https://a.b/c/d')
  // 空值也是答案：解析出一个空串，不能变成 null。
  assert.equal(resolvedUrlRow(undefined).url, '')
})

test('a compatibility answer names its features and count', () => {
  const row = compatibilityRow({ flexbox: true, grid: false })
  assert.equal(row.count, 2)
  assert.deepEqual(row.features, ['flexbox', 'grid'])
  assert.equal(row.traits.grid, false)
  // 后端没有数据时是空集合，不是错误：count 0 就是"没有可用数据"。
  assert.equal(compatibilityRow(null).count, 0)
  assert.deepEqual(compatibilityRow(null).features, [])
})
