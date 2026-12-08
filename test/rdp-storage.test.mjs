/**
 * The storage expressions and the row shapes: the pure halves of the one channel
 * this build gives for local storage, session storage and IndexedDB.
 *
 * The expressions are built here and not by the caller, so every one of them is
 * checked: an expression that reads the wrong store is a wrong answer that looks
 * right, and one that reads a value as text is mojibake.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  asyncPollSource,
  asyncSource,
  clearStorageSource,
  listCachesSource,
  listDatabasesSource,
  readCacheSource,
  readIndexedDBSource,
  readStorageSource,
  removeStorageSource,
  RESULT_KEY,
  STORES,
  writeStorageSource,
} from '../lib/browser/rdp-storage.js'

test('a storage read names the store it reads and returns JSON', () => {
  const local = readStorageSource('local')
  assert.match(local, /localStorage/)
  assert.match(local, /JSON\.stringify/)
  assert.match(local, /"local"/)
  // The session store is a different store, not the local one with a flag.
  const session = readStorageSource('session')
  assert.match(session, /sessionStorage/)
  assert.doesNotMatch(session, /localStorage/)
  assert.match(session, /"session"/)
  // The limit is written into the expression, so one call cannot read forever.
  assert.match(readStorageSource('local', { limit: 7 }), /limit = 7/)
  assert.match(readStorageSource('local', { maxChars: 99 }), /maxChars = 99/)
  assert.deepEqual(STORES, ['local', 'session', 'indexeddb', 'caches'])
})

test('a write and a removal name the key and answer JSON', () => {
  const written = writeStorageSource('local', 'token', 'abc')
  assert.match(written, /setItem\("token", "abc"\)/)
  assert.match(written, /JSON\.stringify/)
  // A key with a quote in it is escaped, not spliced into the expression.
  const quoted = writeStorageSource('local', 'a"b', 'v')
  assert.match(quoted, /"a\\"b"/)
  const removed = removeStorageSource('session', 'token')
  assert.match(removed, /sessionStorage\.removeItem\("token"\)/)
  assert.match(removed, /JSON\.stringify/)
  const cleared = clearStorageSource('local')
  assert.match(cleared, /localStorage\.clear\(\)/)
})

test('the asynchronous reads are wrapped so their value can be read back', () => {
  // The wrapper stores the answer under the module's own name, so a page's
  // variable is not overwritten by accident.
  const wrapped = asyncSource("Promise.resolve(1)")
  assert.match(wrapped, /__dshStorageResult/)
  assert.match(wrapped, /Promise\.resolve/)
  assert.match(wrapped, /done: true/)
  const poll = asyncPollSource()
  assert.match(poll, /__dshStorageResult/)
  assert.match(poll, /JSON\.stringify/)
  assert.equal(RESULT_KEY, '__dshStorageResult')
  // The IndexedDB and cache reads answer JSON, so they can be read back.
  assert.match(listDatabasesSource(), /JSON\.stringify/)
  assert.match(listDatabasesSource(), /indexedDB\.databases\(\)/)
  assert.match(listCachesSource(), /caches\.keys\(\)/)
  // The name is passed as a variable the expression declares, which is the
  // same value without a literal spliced into the code.
  assert.match(readCacheSource('v1'), /const name = "v1"/)
  assert.match(readCacheSource('v1'), /caches\.open\(name\)/)
  // A database read names the store, and a missing store is reported as a
  // field instead of an empty list.
  const rows = readIndexedDBSource('db', { store: 's1', limit: 5 })
  assert.match(rows, /const name = "db"/)
  assert.match(rows, /indexedDB\.open\(name\)/)
  assert.match(rows, /getAll\(\)/)
  assert.match(rows, /limit = 5/)
  assert.match(readIndexedDBSource('db'), /wanted = null/)
})

test('a store the caller misspells is refused before a request', () => {
  // `readStorageSource` takes only the two stores: a third name is refused
  // here instead of reading the local one under a wrong label.
  assert.throws(() => readStorageSource('indexeddb'), /Unknown store/)
})
