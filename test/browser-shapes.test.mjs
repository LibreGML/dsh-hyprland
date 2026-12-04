/**
 * hypr_browser: tree returns elements, key uses code points, hover moves.
 *
 * Pinned on the source, because each one is a shape that silently did the
 * wrong thing instead of failing: tree returned the tab list, key sent the
 * label, and hover passed -1 to click.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const browserTool = readFileSync(new URL('../lib/tools/browser.js', import.meta.url), 'utf8')
const session = readFileSync(new URL('../lib/browser/session.js', import.meta.url), 'utf8')

test('tree walks the DOM instead of listing tabs', () => {
  // browsingContext.getTree returns the browsing contexts, one per tab and
  // frame, so "tree" was a second "tabs" and never reported an element.
  const start = browserTool.indexOf("if (action === 'tabs')")
  const end = browserTool.indexOf("if (action === 'select')")
  const body = browserTool.slice(start, end)
  assert.match(body, /if \(action === 'tree'\)/, 'tree is not handled apart from tabs')
  assert.match(body, /browser\.describe\(/, 'tree does not walk the DOM')
  const treeStart = body.indexOf("if (action === 'tree')")
  const treeBody = body.slice(treeStart)
  // describe() is the DOM walk; the getTree call only names the contexts.
  // The literal appears in the comment above the branch, so the assertion
  // looks for the call, not the word.
  const describeAt = treeBody.indexOf('browser.describe(')
  const contextsAt = treeBody.indexOf("transport.send('browsingContext")
  assert.ok(describeAt > 0, 'tree does not call describe')
  assert.ok(contextsAt < 0 || describeAt < contextsAt, 'tree reads the tab list first')
  assert.match(treeBody, /elements:/, 'tree returns no elements')
})

test('a key press names keys by their code point', () => {
  // WebDriver BiDi names Enter \\uE007: the label "Enter" sent five literal
  // characters and Firefox refused the whole action.
  assert.match(browserTool, /KEY_CODES/, 'no key code table')
  assert.match(browserTool, /Enter: '\\uE007'/, 'Enter has no code point')
  assert.match(browserTool, /Tab: '\\uE004'/, 'Tab has no code point')
  assert.match(browserTool, /Escape: '\\uE00C'/, 'Escape has no code point')
  const start = browserTool.indexOf('async function pressKey')
  const body = browserTool.slice(start, browserTool.indexOf('function ', start + 20))
  assert.match(body, /keyValue\(/, 'pressKey does not map the key')
})

test('hover moves the pointer without pressing a button', () => {
  // The tool passed -1 to click() as a placeholder, and -1 is not a valid
  // index, so every hover failed with STALE_ELEMENT.
  assert.ok(!/action === 'hover' \? -1/.test(browserTool), 'hover still passes -1 to click')
  assert.match(browserTool, /browser\.hover\(/, 'the tool does not call hover')
  const start = session.indexOf('async hover(')
  assert.ok(start > 0, 'session has no hover method')
  const body = session.slice(start, session.indexOf('async click(', start))
  assert.match(body, /pointerMove/, 'hover does not move the pointer')
  assert.ok(!/pointerDown/.test(body), 'hover presses a button')
  assert.match(body, /scrollTo\(/, 'hover does not scroll the element into view')
})

test('a protocol failure is a HyprlandError with a code in the message', async () => {
  // Measured: a plain Error left guard() unable to prefix the code, so the
  // model saw "Could not start a browser session" where every other tool
  // says "BROWSER_FAILED: ...".
  const { protocolError } = await import('../lib/browser/transport.js')
  const { formatError } = await import('../lib/core/errors.js')
  const error = protocolError('Could not start a browser session.', 'BROWSER_FAILED')
  assert.equal(error.name, 'HyprlandError')
  assert.equal(error.code, 'BROWSER_FAILED')
  assert.equal(formatError(error), 'BROWSER_FAILED: Could not start a browser session.')
})
