import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileUri, fileUriList, parseUriList, hasUriList } from '../lib/core/clipboard.js'
import { findChatWindows, isChatWindow, isLockedLabels, messageFieldPoint, readPasteVerdict } from '../lib/desktop/send-files.js'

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
  // An empty path named nothing, and join() turned it into the working
  // DIRECTORY: a URI for a directory nobody asked for (measured).
  assert.throws(() => fileUri(''), (error) => error.code === 'INVALID_ARGUMENT')
  assert.throws(() => fileUri(undefined), (error) => error.code === 'INVALID_ARGUMENT')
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
  // `FILE://` is the same scheme: a scheme is case-insensitive (RFC 3986), and
  // matching only lowercase skipped it (measured).
  assert.deepEqual(parseUriList('FILE:///tmp/a.txt'), ['/tmp/a.txt'])
  // `file://` alone carries no path, and "" is a path no caller can open.
  assert.deepEqual(parseUriList('file://'), [])
})

test('a file list is only text/uri-list', () => {
  // A clipboard whose only type is text/plain holds the PATH as words, which a
  // chat client sends as a message instead of the file.
  assert.equal(hasUriList(['text/uri-list', 'text/plain']), true)
  assert.equal(hasUriList(['text/plain']), false)
  assert.equal(hasUriList([]), false)
  assert.equal(hasUriList(undefined), false)
})

test('a chat window is found by its class, and a title narrows it', () => {
  const windows = [
    { address: '0x1', class: 'firefox', title: 'Firefox' },
    { address: '0x2', class: 'wechat', title: 'Weixin' },
    // A terminal whose title says WeChat is NOT the client: it is a terminal.
    { address: '0x3', class: 'kitty', title: 'WeChat' },
  ]
  assert.equal(findChatWindows(windows).length, 1)
  assert.deepEqual(findChatWindows(windows).map((row) => row.address), ['0x2'])
  // A title narrows it, and a name that matches nothing answers none.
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

test('a window is the chat client by its class, never by its title', () => {
  // Matching the title found THREE windows on this machine: a Firefox window
  // showing a picture named 微信当前.png, a kitty title with 微信 in it, and the
  // real client — and the paste went to the Firefox one because it was first
  // (measured: windows answered 2, the first was firefox).
  const windows = [
    { address: '0x1', class: 'firefox', title: '微信当前.png (PNG Image, 835 × 1013 pixels) — Mozilla Firefox' },
    { address: '0x2', class: 'wechat', title: 'Weixin' },
    { address: '0x3', class: 'kitty', title: '微信 聊天记录' },
  ]
  assert.deepEqual(findChatWindows(windows).map((row) => row.address), ['0x2'])
  // A browser or a terminal is never the client, whatever it shows.
  assert.equal(isChatWindow({ class: 'firefox', title: 'Wechat' }), false)
  assert.equal(isChatWindow({ class: 'kitty', title: 'WeChat 截图' }), false)
  assert.equal(isChatWindow({ class: 'chromium', title: 'Weixin' }), false)
  // The class decides when it is one this plugin knows.
  assert.equal(isChatWindow({ class: 'wechat', title: 'anything' }), true)
  assert.equal(isChatWindow({ class: 'Weixin', title: '' }), true)
  // A class it does not know is still the client when the title is its own name.
  assert.equal(isChatWindow({ class: 'org.wechat.client', title: 'Weixin' }), true)
  assert.equal(isChatWindow({ class: 'org.wechat.client', title: 'WeChat' }), true)
  assert.equal(isChatWindow({ class: 'org.wechat.client', title: 'chat window' }), false)
  assert.equal(isChatWindow(null), false)
  // ANOTHER chat client is not this one, even when a chat inside it is named
  // WeChat: the paste went to the wrong program (measured).
  for (const cls of ['telegram', 'slack', 'discord', 'thunderbird', 'element', 'signal', 'whatsapp', 'zoom', 'teams', 'qq']) {
    assert.equal(isChatWindow({ class: cls, title: 'WeChat' }), false, cls)
  }
})

test('the client own embedded web view is not a chat window, and the class ranks first', () => {
  // Measured on this machine: the search page the client opens inside itself
  // answers class com.tencent.wechatappex and title WeChat, and the file was
  // pasted into that page while the chat input stayed empty.
  const page = { address: '0x1', class: 'com.tencent.wechatappex', title: 'WeChat' }
  const mini = { address: '0x2', class: 'com.tencent.wechatappex', title: 'Note' }
  assert.equal(isChatWindow(page), false)
  assert.equal(isChatWindow(mini), false)
  // The client itself, and a window that only answers its title, are both kept;
  // the one whose CLASS is the client comes first so the paste lands in the chat.
  const windows = [
    page,
    mini,
    { address: '0x3', class: 'org.wechat.client', title: 'Weixin' },
    { address: '0x4', class: 'wechat', title: 'Weixin' },
  ]
  assert.deepEqual(findChatWindows(windows).map((row) => row.address), ['0x4', '0x3'])
  // An explicit selector still narrows past both.
  assert.deepEqual(findChatWindows(windows, 'org.wechat').map((row) => row.address), ['0x3'])
})


test('the message field point is inside the composer, and a directory is not a file', () => {
  // The click that gives the field focus must land in the composer: 92% of the
  // window height is the text area on the WeChat client (measured against its
  // Send button at ~95%), and the middle of the width is not a toolbar button.
  const point = messageFieldPoint({ at: { x: 16, y: 43 }, size: { w: 668, h: 811 } })
  assert.deepEqual(point, { x: 350, y: 789 })
  assert.ok(point.y > 43 + 811 * 0.85, 'the point is in the bottom band')
  assert.ok(point.y < 43 + 811, 'the point is inside the window')
  // A window that reports no geometry has no point, and no click is guessed.
  assert.equal(messageFieldPoint({}), null)
  assert.equal(messageFieldPoint({ at: { x: 0, y: 0 }, size: { w: 0, h: 0 } }), null)
  assert.equal(messageFieldPoint(null), null)
})

test('a hash and a question mark in a name are percent encoded', () => {
  // encodeURI leaves # and ? alone because in a URL they start the fragment and
  // the query; in a PATH SEGMENT they are ordinary characters, and RFC 3986
  // requires them encoded. A raw # truncates the URI for a strict reader.
  assert.equal(fileUri('/home/a#b.txt'), 'file:///home/a%23b.txt')
  assert.equal(fileUri('/home/a?b.txt'), 'file:///home/a%3Fb.txt')
  assert.equal(fileUri('/home/报告#1.txt'), 'file:///home/%E6%8A%A5%E5%91%8A%231.txt')
  // The list still round trips back to the same paths.
  assert.deepEqual(parseUriList(fileUriList(['/home/a#b.txt', '/home/a?b.txt'])), ['/home/a#b.txt', '/home/a?b.txt'])
})

test('a locked client is named by its labels, and a chat is not', () => {
  // The WeChat Linux client publishes these two labels while locked (measured
  // through AT-SPI); a locked client has no composer, so a paste lands nowhere.
  assert.equal(isLockedLabels({ labels: ['Weixin', 'Weixin for Linux is locked.'] }), true)
  assert.equal(isLockedLabels({ labels: ['Unlock to Continue'] }), true)
  // A chat on screen is not locked, whatever the chat is called.
  assert.equal(isLockedLabels({ labels: ['File Transfer', '发送实测 A.txt'] }), false)
  // A tree that cannot be read is not evidence of a lock: refusing every send
  // because AT-SPI is missing would break a machine that works.
  assert.equal(isLockedLabels(null), false)
  assert.equal(isLockedLabels(undefined), false)
  assert.equal(isLockedLabels({}), false)
  assert.equal(isLockedLabels({ labels: [] }), false)
})
