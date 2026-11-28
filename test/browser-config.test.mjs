/**
 * The page-evaluate switch: on by default, and still switchable off.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeConfig } from '../lib/core/config.js'

test('browser.allowEval is on by default', () => {
  assert.equal(normalizeConfig({}).browser.allowEval, true)
})

test('browser.allowEval can still be turned off', () => {
  assert.equal(normalizeConfig({ browser: { allowEval: false } }).browser.allowEval, false)
})

test('the rest of the browser defaults are unchanged', () => {
  const browser = normalizeConfig({}).browser
  assert.equal(browser.enabled, true)
  assert.equal(browser.port, 9222)
  assert.equal(browser.allowRestart, true)
  assert.equal(browser.timeoutMs, 15000)
})
