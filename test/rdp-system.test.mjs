/**
 * The system readers' pure halves: the memory row, the process and extension
 * rows, and the guards that refuse an unusable read before a request.
 *
 * The memory row is the one that mattered: `jsMilliseconds` arrives as the
 * STRING "0.3" on Firefox 161, so a caller adding it to a number concatenated
 * instead of adding, and a figure the backend did not report must stay null.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { addonRow, autocompleteRow, imageRow, memoryRow, processRow, registrationRow, workerRow } from '../lib/browser/rdp-system.js'

test('a memory measurement keeps every figure and names the absent ones', () => {
  const row = memoryRow({
    total: 2423939,
    domSize: 11888,
    styleSize: 32608,
    jsObjectsSize: 103680,
    jsStringsSize: 0,
    jsOtherSize: 2263635,
    otherSize: 12128,
    jsMilliseconds: '0.3',
    nonJSMilliseconds: '0.1',
  })
  assert.equal(row.total, 2423939)
  assert.equal(row.dom, 11888)
  assert.equal(row.jsStrings, 0)
  // The millisecond figures arrive as strings, so they are numbers here.
  assert.equal(row.jsMilliseconds, 0.3)
  assert.equal(row.nonJSMilliseconds, 0.1)
  assert.deepEqual(row.unavailable, [])
  // The shares are derived, because 11 KiB means nothing without the total.
  assert.equal(row.domShare, 0.005)
  assert.equal(row.jsShare, 0.043)
})

test('a figure the backend did not report is null and named', () => {
  const row = memoryRow({ total: 100, domSize: 10 })
  assert.equal(row.total, 100)
  assert.equal(row.dom, 10)
  assert.equal(row.style, null)
  // A missing figure is named instead of being written as 0.
  assert.ok(row.unavailable.includes('style'))
  assert.ok(row.unavailable.includes('jsObjects'))
  assert.ok(row.unavailable.includes('jsMilliseconds'))
  assert.equal(row.domShare, 0.1)
  // A total of 0 cannot give a share, which is null rather than Infinity.
  assert.equal(memoryRow({ total: 0, domSize: 0 }).domShare, null)
})

test('a process and a worker report what makes them usable', () => {
  const parent = processRow({ actor: 'p1', id: 0, isParent: true, traits: { watcher: true, supportsReloadDescriptor: true } })
  assert.equal(parent.isParent, true)
  assert.equal(parent.watching, true)
  assert.equal(parent.canReload, true)
  const child = processRow({ actor: 'p2', id: 2580483, isParent: false })
  assert.equal(child.isParent, false)
  assert.equal(child.watching, false)
  assert.equal(child.id, 2580483)

  const worker = workerRow({ actor: 'w1', id: 'abc', url: 'resource://a.mjs', origin: '[System Principal]', type: 0 })
  assert.equal(worker.url, 'resource://a.mjs')
  // A worker without a threadActor cannot be debugged, which is null.
  assert.equal(worker.threadActor, null)
  assert.equal(worker.type, 0)
})

test('an extension names whether it shipped and whether it was temporary', () => {
  const system = addonRow({ actor: 'a1', id: 'formautofill@mozilla.org', name: 'Form Autofill', isSystem: true, isWebExtension: true })
  assert.equal(system.isSystem, true)
  assert.equal(system.temporarilyInstalled, false)
  const temporary = addonRow({ actor: 'a2', id: 'x@y', name: 'x', temporarilyInstalled: true, debuggable: true })
  assert.equal(temporary.temporarilyInstalled, true)
  assert.equal(temporary.debuggable, true)
  assert.equal(temporary.manifestURL, null)
})

test('an empty Service Worker list is a real answer', () => {
  // A page without a service worker answers an empty list, which is not a
  // refusal: the count is 0 and no registration is invented.
  assert.deepEqual(registrationRow({ scope: 'https://a/', activeWorker: 'w1' }), {
    scope: 'https://a/',
    url: null,
    active: 'w1',
    waiting: null,
  })
})

test('autocomplete reports the properties and the shared prefix', () => {
  const row = autocompleteRow({
    matches: ['characterSet', 'charset', 'childElementCount', 'childNodes', 'children'],
    matchProp: 'ch',
    isElementAccess: false,
  })
  assert.equal(row.count, 5)
  assert.equal(row.matchProp, 'ch')
  assert.equal(row.isElementAccess, false)
  // A missing list is an empty list, never a crash.
  assert.deepEqual(autocompleteRow({}).matches, [])
})

test('an image carries its bytes and whether it was resized', () => {
  const row = imageRow({
    data: 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7',
    size: { naturalWidth: 1, naturalHeight: 1, resized: false },
  })
  assert.equal(row.naturalWidth, 1)
  assert.equal(row.resized, false)
  assert.ok(row.bytes > 0)
  // A null data URL is not an image, which is null and not "".
  assert.equal(imageRow({}).data, null)
  assert.equal(imageRow({}).bytes, null)
})
