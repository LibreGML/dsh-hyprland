/**
 * hypr_browser prompt: the dialog stays open, and a dismissal dismisses.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const transport = readFileSync(new URL('../lib/browser/transport.js', import.meta.url), 'utf8')
const session = readFileSync(new URL('../lib/browser/session.js', import.meta.url), 'utf8')

test('the session keeps native dialogs open for the caller', () => {
  // unhandledPromptBehavior defaults to dismiss, so Firefox closed every
  // dialog at once and handleUserPrompt had nothing left: prompt always
  // failed with BROWSER_FAILED.
  assert.match(transport, /unhandledPromptBehavior/, 'no unhandledPromptBehavior')
  assert.match(transport, /default: 'ignore'/, 'dialogs are not ignored')
  const start = transport.indexOf("'session.new'")
  const body = transport.slice(start, start + 500)
  assert.match(body, /alwaysMatch/, 'capabilities are not built with alwaysMatch')
})

test('a dismissal is sent as accept:false, not omitted', () => {
  // Omitting accept left Firefox on its own default: a caller that asked to
  // decline answered yes.
  assert.match(session, /accept: accept !== false/, 'accept is not sent explicitly')
  assert.ok(!/\.\.\.\(accept === false \? \{\} : \{ accept: true \}\)/.test(session), 'accept is still omitted')
})

test('detach clears the context before the transport goes', () => {
  // The statement after a return never ran, so a detached session kept the
  // old context id.
  const start = session.indexOf('  detach() {')
  const body = session.slice(start, session.indexOf('}', start))
  const returnAt = body.indexOf('return this.#transport.detach()')
  const clearAt = body.indexOf('this.#context = null')
  assert.ok(clearAt > 0, 'detach does not clear the context')
  assert.ok(clearAt < returnAt, 'the clear after the return never runs')
})

test('the webview probe never claims the DOM is readable without a handshake', () => {
  const webview = readFileSync(new URL('../lib/a11y/webview.js', import.meta.url), 'utf8')
  // listening is not readable: the inspector accepts a TCP connection and
  // then says nothing, which a caller must not read as success.
  assert.match(webview, /listening: true/, 'no listening branch')
  assert.match(webview, /domReachable: false/, 'the silent branch claims the DOM')
  assert.match(webview, /remedies:/, 'no remedies')
  assert.match(webview, /WEBKIT_INSPECTOR_SERVER/, 'no environment hint')
})