/**
 * The target classifier: what this plugin hands to the desktop and what it
 * refuses.
 *
 * A scheme that runs content is the case that matters: `xdg-open javascript:...`
 * answers the scheme it was given, so the refusal has to happen here.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ALLOWED_SCHEMES, classifyTarget, openTarget, REFUSED_SCHEMES } from '../lib/core/open.js'

test('a web URL is a URL', () => {
  for (const target of ['https://example.com', 'http://a.b/c?d=1', 'mailto:x@y.z', 'tel:+123']) {
    const found = classifyTarget(target)
    assert.equal(found.kind, 'url', target)
    assert.equal(found.reason, null, target)
  }
  assert.deepEqual(ALLOWED_SCHEMES, ['http', 'https', 'mailto', 'tel'])
})

test('a scheme that runs content is refused', () => {
  // `javascript:` in a browser runs code in the page; `data:` carries its own
  // document; `file:` reads the disk. None of them is a link to open.
  for (const target of ['javascript:alert(1)', 'data:text/html,<b>x</b>', 'file:///etc/passwd', 'vbscript:x', 'about:blank']) {
    const found = classifyTarget(target)
    assert.equal(found.kind, 'refused', target)
    assert.ok(found.reason.includes('scheme'), target)
  }
  assert.ok(REFUSED_SCHEMES.includes('javascript'))
  assert.ok(REFUSED_SCHEMES.includes('file'))
})

test('an unknown scheme is refused with the list of allowed ones', () => {
  const found = classifyTarget('sharepoint:foo')
  assert.equal(found.kind, 'refused')
  assert.ok(found.reason.includes('http'), found.reason)
})

test('a file that exists is a path and one that does not is not', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-open-'))
  const file = join(dir, 'note.txt')
  writeFileSync(file, 'x')
  assert.equal(classifyTarget(file).kind, 'path')
  assert.equal(classifyTarget(dir).kind, 'path')
  // A bare word is not a path: `xdg-open someword` hands it to a search, which is
  // not opening the file the caller named.
  const missing = classifyTarget('/nonexistent/dsh-probe')
  assert.equal(missing.kind, 'unknown')
  assert.ok(missing.reason.includes('no file'))
  assert.equal(classifyTarget('someword').kind, 'unknown')
})

test('a windows path is not a scheme and not a path here', () => {
  // "C:\Windows" matches the scheme shape, and calling it an unknown "c:" scheme
  // would be wrong: it is a path from another operating system.
  const found = classifyTarget('C:\\Windows')
  assert.equal(found.kind, 'unknown')
  assert.ok(found.reason.includes('Windows'))
})

test('an empty target is unknown, not an error', () => {
  assert.equal(classifyTarget('').kind, 'unknown')
  assert.equal(classifyTarget('   ').kind, 'unknown')
  assert.equal(classifyTarget(undefined).kind, 'unknown')
})

test('an open of a refused target throws before anything launches', async () => {
  // The refusal happens in the classifier, so no process is ever started.
  await assert.rejects(() => openTarget('javascript:alert(1)'), (error) => error.code === 'BLOCKED')
  await assert.rejects(() => openTarget('/nonexistent/dsh-probe'), (error) => error.code === 'INVALID_ARGUMENT')
})

test('a dry run never launches anything', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-open-'))
  const result = await openTarget(dir, process.env, { dryRun: true })
  assert.equal(result.opened, false)
  assert.equal(result.dryRun, true)
  assert.equal(result.kind, 'path')
})
