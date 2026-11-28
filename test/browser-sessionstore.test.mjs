/**
 * The session backup: mozLz4 decoding and the tab list that comes out of it.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { decodeLz4Block, decodeMozLz4, readTabs } from '../lib/browser/sessionstore.js'

/** A literal-only LZ4 block: the simplest valid encoding of a string. */
function literalsOnly(text) {
  const bytes = Buffer.from(text, 'utf8')
  const parts = []
  let left = bytes.length
  let at = 0
  while (left > 0) {
    const run = Math.min(left, 0xf0)
    const token = Math.min(run, 15) << 4
    parts.push(Buffer.from([token]))
    if (run >= 15) {
      let extra = run - 15
      while (extra >= 255) {
        parts.push(Buffer.from([255]))
        extra -= 255
      }
      parts.push(Buffer.from([extra]))
    }
    parts.push(bytes.subarray(at, at + run))
    at += run
    left -= run
  }
  return Buffer.concat(parts)
}

function mozLz4(text) {
  const body = literalsOnly(text)
  const header = Buffer.concat([Buffer.from([0x6d, 0x6f, 0x7a, 0x4c, 0x7a, 0x34, 0x30, 0x00]), Buffer.alloc(4)])
  header.writeUInt32LE(Buffer.byteLength(text, 'utf8'), 8)
  return Buffer.concat([header, body])
}

test('a literal-only block decodes to the original bytes', () => {
  const text = 'hello session store'
  const decoded = decodeLz4Block(literalsOnly(text), Buffer.byteLength(text))
  assert.equal(decoded.toString('utf8'), text)
})

test('a short block (under 15 literals) decodes', () => {
  const decoded = decodeLz4Block(literalsOnly('abc'), 3)
  assert.equal(decoded.toString('utf8'), 'abc')
})

test('a match copies from the output window', () => {
  // "abcd" then a match of offset 4 length 4 → "abcdabcd"
  const literal = Buffer.from([0x40, 0x61, 0x62, 0x63, 0x64])
  const match = Buffer.from([0x04, 0x00])
  const decoded = decodeLz4Block(Buffer.concat([literal, match]), 8)
  assert.equal(decoded.toString('utf8'), 'abcdabcd')
})

test('an invalid match offset throws instead of inventing data', () => {
  assert.throws(() => decodeLz4Block(Buffer.from([0x00, 0x09, 0x00]), 8), /invalid match offset/)
})

test('mozLz4 requires its magic', () => {
  assert.throws(() => decodeMozLz4(Buffer.from('not a session')), /not mozLz4/)
})

test('mozLz4 honours the declared size', () => {
  const text = JSON.stringify({ windows: [] })
  assert.equal(decodeMozLz4(mozLz4(text)), text)
})

test('readTabs uses each tab current entry, not its first', () => {
  const document = {
    windows: [
      {
        tabs: [
          { index: 1, entries: [{ url: 'https://a/one' }, { url: 'https://a/two', title: 'Two' }] },
          { pinned: true, index: 0, entries: [{ url: 'https://b/' }] },
          { hidden: true, index: 0, entries: [{ url: 'https://c/' }] },
        ],
      },
    ],
  }
  const tabs = readTabs(JSON.stringify(document))
  assert.deepEqual(tabs.map((tab) => tab.url), ['https://a/two', 'https://b/', 'https://c/'])
  assert.equal(tabs[1].pinned, true)
  assert.equal(tabs[2].hidden, true)
})

test('a broken document yields no tabs instead of throwing', () => {
  assert.deepEqual(readTabs('{not json'), [])
  assert.deepEqual(readTabs(JSON.stringify({ windows: 'x' })), [])
})
