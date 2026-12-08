import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileUri, fileUriList, parseUriList, hasUriList } from '../lib/core/clipboard.js'
import { findChatWindows, readPasteVerdict } from '../lib/desktop/send-files.js'

const workDir = mkdtempSync(join(tmpdir(), 'dsh-send-'))
const makeFile = (name) => {
  const path = join(workDir, name)
  writeFileSync(path, 'x')
  return path
}

test('a path becomes a file URI the way a file manager writes it', () => {
  assert.equal(fileUri('/tmp/a.txt'), 'file:///tmp/a.txt')
  // A space that is not percent encoded stops a chat client at the space.
  assert.equal(fileUri('/tmp/a b.txt'), 'file:///tmp/a%20b.txt')
  // A Chinese name is its UTF-8 percent encoding, which is what a client decodes.
  assert.equal(fileUri('/tmp/测试 文件.txt'), 'file:///tmp/%E6%B5%8B%E8%AF%95%20%E6%96%87%E4%BB%B6.txt')
  // A relative path is made absolute, because a URI list holds URIs.
  assert.ok(fileUri('a.txt').startsWith('file:///'))
  // A trailing slash on a directory is dropped.
  assert.equal(fileUri('/tmp/dir/'), 'file:///tmp/dir')
  // The root keeps its single slash.
  assert.equal(fileUri('/'), 'file:///')
})

test('the uri-list is one CRLF terminated line per file', () => {
  const list = fileUriList(['/tmp/a.txt', '/tmp/b.txt'])
  assert.equal(list, 'file:///tmp/a.txt\r\nfile:///tmp/b.txt\r\n')
  // A list without the trailing terminator drops the last URI in a client that
  // reads line by line.
  assert.ok(list.endsWith('\r\n'))
  assert.equal(fileUriList([]), '')
})

test('a uri-list reads back to the paths it was built from', () => {
  const paths = [makeFile('a.txt'), makeFile('测试 文件.txt')]
  assert.deepEqual(parseUriList(fileUriList(paths)), paths)
  // A comment line and a blank line are not paths.
  assert.deepEqual(parseUriList('# comment\r\n\r\nfile:///tmp/a.txt'), ['/tmp/a.txt'])
  // A URI that is not a file is skipped, and one that does not decode too.
  assert.deepEqual(parseUriList('http://example.com/x\r\nfile://%ZZ'), [])
})

test('a file list is only text/uri-list', () => {
  // A clipboard whose only type is text/plain holds the PATH as words, which a
  // chat client sends as a message instead of the file.
  assert.equal(hasUriList(['text/uri-list', 'text/plain']), true)
  assert.equal(hasUriList(['text/plain']), false)
  assert.equal(hasUriList([]), false)
  assert.equal(hasUriList(undefined), false)
})

test('a chat window is found by class or by title', () => {
  const windows = [
    { address: '0x1', class: 'firefox', title: 'Firefox' },
    { address: '0x2', class: 'wechat', title: 'Weixin' },
    { address: '0x3', class: 'kitty', title: 'WeChat' },
  ]
  assert.equal(findChatWindows(windows).length, 2)
  assert.deepEqual(findChatWindows(windows).map((row) => row.address), ['0x2', '0x3'])
  // A title match narrows it, and a name that matches nothing answers none.
  assert.deepEqual(findChatWindows(windows, 'Firefox'), [])
  assert.deepEqual(findChatWindows(windows, 'Weixin').map((row) => row.address), ['0x2'])
  // A null entry in the list is not a crash.
  assert.deepEqual(findChatWindows([null, { class: 'wechat', title: 'x' }]).map((row) => row.address), [''])
})

test('what the clipboard says after a paste is named, never assumed', () => {
  const kept = readPasteVerdict({ hasFiles: true, count: 1, files: [] }, 1)
  assert.match(kept.reason, /cannot tell/)
  const gone = readPasteVerdict({ hasFiles: false, count: 0, files: [] }, 1)
  assert.match(gone.reason, /one-shot/)
  const fewer = readPasteVerdict({ hasFiles: true, count: 0, files: [] }, 2)
  assert.match(fewer.reason, /instead of 2/)
})
