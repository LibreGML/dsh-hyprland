/**
 * The debugger's pure halves: the options an attach sends, the location a
 * breakpoint needs, and the rows a caller reads back.
 *
 * The attach shape is the one measured fact this module exists for: an object
 * `eventBreakpoints` was refused with "ids is not iterable" and a missing
 * `options` with "undefined passed where a value is required".
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { attachOptions, checkLocation, frameRow, sourceRow } from '../lib/browser/rdp-debugger.js'

test('the attach options are the shape this backend parses', () => {
  const options = attachOptions({ pause: true })
  assert.deepEqual(options.eventBreakpoints, [])
  assert.deepEqual(options.breakpoints, {})
  assert.equal(options.pause, true)
  assert.equal(options.observeAsmJS, false)
  assert.equal(options.ignoreCaughtExceptions, false)
  // The three booleans default to false, so an attach that names nothing does
  // not silently pause or swallow an exception.
  assert.deepEqual(attachOptions(), {
    breakpoints: {},
    eventBreakpoints: [],
    observeAsmJS: false,
    pause: false,
    ignoreCaughtExceptions: false,
  })
})

test('eventBreakpoints is always a list, whatever the caller sends', () => {
  // A map is what this backend answered "ids is not iterable" to, so it is
  // turned into the list it can read instead of being sent as it is.
  assert.deepEqual(attachOptions({ eventBreakpoints: { a: true } }).eventBreakpoints, [])
  assert.deepEqual(attachOptions({ eventBreakpoints: ['a', 'b'] }).eventBreakpoints, ['a', 'b'])
  assert.deepEqual(attachOptions({ eventBreakpoints: ['1'] }).eventBreakpoints, ['1'])
  // A breakpoint map is kept as it is, because that is what it wants.
  assert.deepEqual(attachOptions({ breakpoints: { src: [{ line: 3 }] } }).breakpoints, { src: [{ line: 3 }] })
  assert.deepEqual(attachOptions({ breakpoints: ['not-a-map'] }).breakpoints, {})
})

test('a breakpoint location is refused before a request is sent', () => {
  assert.throws(() => checkLocation(null), /needs a location/)
  assert.throws(() => checkLocation({ line: 3 }), /sourceActor/)
  assert.throws(() => checkLocation({ sourceActor: '', line: 3 }), /sourceActor/)
  // Line 0 is not a whole-file breakpoint on this backend: it numbers from 1.
  assert.throws(() => checkLocation({ sourceActor: 'a', line: 0 }), /line from 1/)
  assert.throws(() => checkLocation({ sourceActor: 'a', line: 1.5 }), /line from 1/)
  assert.throws(() => checkLocation({ sourceActor: 'a', line: 1, column: -1 }), /column is 0 or more/)
  assert.deepEqual(checkLocation({ sourceActor: 'a', line: 3 }), { sourceActor: 'a', line: 3, column: 0 })
  // A location spelled `sourceId` and `source` are the same location.
  assert.deepEqual(checkLocation({ sourceId: 'b', line: 2, column: 4 }), { sourceActor: 'b', line: 2, column: 4 })
  assert.deepEqual(checkLocation({ source: 'c', line: 1 }), { sourceActor: 'c', line: 1, column: 0 })
})

test('a frame reports what the backend did not say as null', () => {
  const row = frameRow({
    actor: 'frame1',
    type: 'call',
    where: { url: 'http://a/b.js', line: 12, column: 3, source: 'src1' },
    displayName: 'compute',
  })
  assert.deepEqual(row, {
    actor: 'frame1',
    type: 'call',
    url: 'http://a/b.js',
    line: 12,
    column: 3,
    functionName: 'compute',
    sourceActor: 'src1',
  })
  // A native frame has no source, which is null and not an empty string.
  const native = frameRow({ actor: 'frame2', type: 'call', displayName: 'loop' })
  assert.equal(native.url, null)
  assert.equal(native.line, null)
  assert.equal(native.sourceActor, null)
  // The older spelling of the location is read too.
  assert.equal(frameRow({ actor: 'f', location: { url: 'u', line: 2 } }).line, 2)
})

test('a source reports what the backend did not say as null', () => {
  const row = sourceRow({ actor: 's1', url: 'http://a/b.js', introductionType: 'scriptElement' })
  assert.equal(row.actor, 's1')
  assert.equal(row.url, 'http://a/b.js')
  assert.equal(row.sourceMapURL, null)
  assert.equal(row.isBlackboxed, undefined)
  assert.equal(row.isBlackBoxed, false)
  // A field the backend did not report is null and named, never false.
  assert.equal(row.isSourceOnThread, null)
  assert.equal(sourceRow({ actor: 's2', isSourceOnThread: false }).isSourceOnThread, false)
  assert.equal(sourceRow({ actor: 's3', sourceMapURL: 'x.map' }).sourceMapURL, 'x.map')
})
