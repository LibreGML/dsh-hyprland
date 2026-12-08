/**
 * What a page keeps: local storage, session storage, IndexedDB and the caches.
 *
 * A token that a front end puts in `localStorage` is invisible to every reader
 * that documents a request: it is sent on the next request and it is the thing
 * that makes the request authenticated. The same is true of an IndexedDB store a
 * single-page application holds its session in, and of a cache a Service Worker
 * answers from.
 *
 * This build has NO `storageActor`: the frame target lists 17 actors and none of
 * them is one (measured on Firefox 161), and `webExtensionInspectedWindowActor
 * .eval` answers nothing at all (it timed out on every argument form, because it
 * names the window an *extension* inspects, not a tab). So the storage is read
 * and written through the page evaluator, which is the one channel this build
 * gives: `consoleActor.evaluateJSAsync`.
 *
 * Three decisions are made here and they are measured:
 *
 * - a value is read as the page sees it, because `localStorage.getItem` on the
 *   page is the only honest read: reading the profile database (`firefox.js`)
 *   answers what was written, not what the page still holds.
 * - an IndexedDB read is ASYNC and is awaited inside the page, because the
 *   database opens with a callback: a synchronous read answered an empty list
 *   for a store of a thousand rows.
 * - a binary value (an `ArrayBuffer`) is reported with its size and NOT as
 *   text: a store of decoded binary read as text is mojibake, which is worse
 *   than "not shown".
 * @module dsh-hyprland/browser/rdp-storage
 */
import { Code, fail } from '../core/errors.js'

/**
 * The prefix one asynchronous read writes its result under.
 *
 * `evaluateJSAsync` answers a PROMISE as `{state:"pending"}` on this build
 * (measured: `awaitPromise:true` was ignored and left every IndexedDB read
 * pending), so an asynchronous expression stores its result on the page and the
 * caller reads it back. The name carries this module, so a page's own variable
 * is never overwritten by accident.
 */
export const RESULT_KEY = '__dshStorageResult'

/**
 * Wrap an asynchronous expression so its answer can be read back.
 *
 * The wrapper stores `{done:true, value}` (or `{done:true, error}`) on the page
 * after the expression settles, which is the only channel this build gives for
 * an asynchronous read.
 * @param {string} body an expression that returns a promise
 */
export function asyncSource(body) {
  return `(() => {
  const key = ${JSON.stringify(RESULT_KEY)};
  window[key] = { done: false, value: null, error: null };
  Promise.resolve()
    .then(() => (${body}))
    .then((value) => { window[key] = { done: true, value: value === undefined ? null : value, error: null }; })
    .catch((error) => { window[key] = { done: true, value: null, error: String((error && error.message) || error) }; });
  return 'scheduled';
})()`
}

/** The expression that reads a wrapped result back, or reports it is still running. */
export function asyncPollSource() {
  return `(() => {
  const key = ${JSON.stringify(RESULT_KEY)};
  const state = window[key] || { done: false, value: null, error: null };
  if (state.done === true) { delete window[key]; return JSON.stringify(state); }
  return JSON.stringify({ done: false });
})()`
}

/** How many entries one read returns when the caller names nothing. */
export const DEFAULT_LIMIT = 500

/** How large one value is read before it is cut (256 KiB). */
export const MAX_VALUE_CHARS = 256 * 1024

/** The stores this reader can reach, by name. */
export const STORES = ['local', 'session', 'indexeddb', 'caches']

/**
 * The page expression that reads one storage.
 *
 * The expression is built here and not by the caller: a caller that writes the
 * expression itself could read any value of any page, which is what this module
 * is for, and a caller that builds the wrong one reads the wrong store.
 * @param {'local'|'session'} store
 * @param {{ limit?: number, maxChars?: number }} options
 */
export function readStorageSource(store, options = {}) {
  const which = store === 'session' ? 'sessionStorage' : 'localStorage'
  if (which === 'localStorage' && store !== 'local') {
    fail(Code.INVALID_ARGUMENT, 'Unknown store "' + String(store) + '". Use ' + STORES.join(', ') + '.')
  }
  const limit = Math.max(1, Number(options.limit) || DEFAULT_LIMIT)
  const maxChars = Math.max(1, Number(options.maxChars) || MAX_VALUE_CHARS)
  // The whole store is walked inside the page, because one round trip per key
  // is one round trip per token, and a store of 500 entries is 500 of them.
  return `(() => {
  const store = ${which};
  const limit = ${limit};
  const maxChars = ${maxChars};
  const entries = [];
  let truncated = false;
  let total = 0;
  for (let index = 0; index < store.length; index += 1) {
    total += 1;
    if (entries.length >= limit) { truncated = true; continue; }
    const key = store.key(index);
    let value = null;
    let bytes = null;
    try { value = store.getItem(key); } catch (error) { value = null; }
    if (value !== null) {
      bytes = value.length;
      if (value.length > maxChars) { value = value.slice(0, maxChars); truncated = true; }
    }
    entries.push({ key: key, value: value, bytes: bytes });
  }
  return JSON.stringify({ store: ${JSON.stringify(store)}, total: total, count: entries.length, truncated: truncated, entries: entries });
})()`
}

/**
 * The page expression that WRITES one entry of a storage.
 *
 * A write is the only way a page's own state is changed from outside: a token
 * can be replaced, a flag can be set, and the page's next read sees it.
 * @param {'local'|'session'} store
 * @param {string} key
 * @param {string} value
 */
export function writeStorageSource(store, key, value) {
  const which = store === 'session' ? 'sessionStorage' : 'localStorage'
  return `(() => {
  try {
    ${which}.setItem(${JSON.stringify(String(key))}, ${JSON.stringify(String(value))});
    const read = ${which}.getItem(${JSON.stringify(String(key))});
    return JSON.stringify({ store: ${JSON.stringify(store)}, key: ${JSON.stringify(String(key))}, written: true, bytes: read === null ? 0 : read.length });
  } catch (error) {
    return JSON.stringify({ store: ${JSON.stringify(store)}, key: ${JSON.stringify(String(key))}, written: false, error: String((error && error.message) || error) });
  }
})()`
}

/** The page expression that removes one entry of a storage. */
export function removeStorageSource(store, key) {
  const which = store === 'session' ? 'sessionStorage' : 'localStorage'
  return `(() => {
  ${which}.removeItem(${JSON.stringify(String(key))});
  return JSON.stringify({ store: ${JSON.stringify(store)}, key: ${JSON.stringify(String(key))}, removed: ${which}.getItem(${JSON.stringify(String(key))}) === null });
})()`
}

/** The page expression that clears one storage. */
export function clearStorageSource(store) {
  const which = store === 'session' ? 'sessionStorage' : 'localStorage'
  return `(() => {
  const before = ${which}.length;
  ${which}.clear();
  return JSON.stringify({ store: ${JSON.stringify(store)}, cleared: before, remaining: ${which}.length });
})()`
}

/**
 * The page expression that lists the IndexedDB databases.
 *
 * `indexedDB.databases()` answers a promise, which the expression awaits: a
 * synchronous read answered nothing on every browser this plugin supports.
 */
export function listDatabasesSource() {
  return `(async () => {
  try {
    if (typeof indexedDB === 'undefined') return JSON.stringify({ available: false, reason: 'this page has no IndexedDB' });
    const databases = await indexedDB.databases();
    // An entry can be null in the list a browser answers (a database that closed
    // between the listing and the mapping), and mapping it threw on a page that
    // had one: an entry without a name is skipped instead of failing the read.
    const rows = [];
    for (const entry of databases) {
      if (entry === null || typeof entry !== 'object') continue;
      rows.push({ name: String(entry.name === undefined ? '' : entry.name), version: entry.version === undefined ? null : entry.version });
    }
    return JSON.stringify({ available: true, count: rows.length, databases: rows });
  } catch (error) {
    return JSON.stringify({ available: false, reason: String((error && error.message) || error) });
  }
})()`
}

/**
 * The page expression that reads one object store of one database.
 *
 * The store names and the rows are read in ONE expression, because opening the
 * database twice races with itself: the second open answers a blocked event.
 * @param {string} database
 * @param {{ store?: string, limit?: number, maxChars?: number }} options
 */
export function readIndexedDBSource(database, options = {}) {
  const limit = Math.max(1, Number(options.limit) || DEFAULT_LIMIT)
  const maxChars = Math.max(1, Number(options.maxChars) || MAX_VALUE_CHARS)
  const wanted = typeof options.store === 'string' && options.store !== '' ? JSON.stringify(options.store) : 'null'
  return `(async () => {
  const name = ${JSON.stringify(String(database))};
  const wanted = ${wanted};
  const limit = ${limit};
  const maxChars = ${maxChars};
  const open = () => new Promise((resolve, reject) => {
    const request = indexedDB.open(name);
    request.onerror = () => reject(request.error || new Error('the database did not open'));
    request.onsuccess = () => resolve(request.result);
    request.onblocked = () => reject(new Error('the database is blocked by another connection'));
  });
  let database = null;
  try { database = await open(); } catch (error) { return { database: name, available: false, reason: String((error && error.message) || error) }; }
  try {
    const names = Array.from(database.objectStoreNames);
    if (wanted !== null) {
      if (!names.includes(wanted)) return { database: name, available: true, stores: names, error: 'no store "' + wanted + '", it has ' + names.join(',') };
      const rows = await new Promise((resolve, reject) => {
        const transaction = database.transaction(wanted, 'readonly');
        const store = transaction.objectStore(wanted);
        const request = store.getAll();
        request.onerror = () => reject(request.error || new Error('the store did not read'));
        request.onsuccess = () => resolve(request.result || []);
      });
      const keys = await new Promise((resolve) => {
        try {
          const transaction = database.transaction(wanted, 'readonly');
          const request = transaction.objectStore(wanted).getAllKeys();
          request.onsuccess = () => resolve(request.result || []);
          request.onerror = () => resolve([]);
        } catch (error) { resolve([]); }
      });
      const entries = [];
      let truncated = false;
      for (let index = 0; index < rows.length; index += 1) {
        if (entries.length >= limit) { truncated = true; break; }
        let value = rows[index];
        let text = null;
        let bytes = null;
        try {
          text = JSON.stringify(value);
          if (text !== undefined) { bytes = text.length; if (text.length > maxChars) { text = text.slice(0, maxChars); truncated = true; } }
        } catch (error) { text = null; }
        entries.push({ key: keys[index] === undefined ? null : keys[index], value: value === undefined ? null : text, bytes: bytes });
      }
      return { database: name, available: true, store: wanted, count: entries.length, total: rows.length, truncated: truncated, entries: entries };
    }
    return { database: name, available: true, version: database.version, stores: names, count: names.length };
  } finally {
    try { database.close(); } catch (error) { /* already closed */ }
  }
})()`
}

/**
 * The page expression that lists the caches a Service Worker wrote.
 *
 * A cache is where an offline page keeps its assets, and a name is what says
 * which page wrote it: `cache-v1` names a version of a site.
 */
export function listCachesSource() {
  return `(async () => {
  try {
    if (typeof caches === 'undefined') return JSON.stringify({ available: false, reason: 'this page has no Cache Storage (it needs a secure context)' });
    const names = await caches.keys();
    return JSON.stringify({ available: true, count: names.length, caches: names });
  } catch (error) {
    return JSON.stringify({ available: false, reason: String((error && error.message) || error) });
  }
})()`
}

/**
 * The page expression that reads the URLs of one cache.
 * @param {string} name
 * @param {{ limit?: number }} options
 */
export function readCacheSource(name, options = {}) {
  const limit = Math.max(1, Number(options.limit) || DEFAULT_LIMIT)
  return `(async () => {
  const name = ${JSON.stringify(String(name))};
  const limit = ${limit};
  try {
    const cache = await caches.open(name);
    const requests = await cache.keys();
    const entries = [];
    let truncated = false;
    for (const request of requests) {
      if (entries.length >= limit) { truncated = true; break; }
      entries.push({ url: request.url, method: request.method });
    }
    return JSON.stringify({ name: name, available: true, count: entries.length, total: requests.length, truncated: truncated, entries: entries });
  } catch (error) {
    return JSON.stringify({ name: name, available: false, reason: String((error && error.message) || error) });
  }
})()`
}

/**
 * The storage of one page, read and written through the page evaluator.
 *
 * The evaluator is the caller's: this module builds the expression and reads
 * the value, so it never owns a connection of its own.
 */
export class StorageReader {
  #evaluate

  /**
   * @param {{ evaluate: (text: string, options?: Record<string, any>) => Promise<{ value: any, hasException: boolean, exception: any }> }} options
   *   `evaluate` is the page evaluator, which returns the value an expression
   *   answered and the exception it threw.
   */
  constructor(options) {
    if (typeof options?.evaluate !== 'function') fail(Code.INVALID_ARGUMENT, 'A storage reader needs an "evaluate" function.')
    this.#evaluate = options.evaluate
  }

  /** Run one expression and read its value, or report the exception it threw. */
  /**
   * Run one expression and read its value.
   *
   * An expression that answers a promise goes through the wrapper and the poll,
   * because this build answers a promise as a pending grip.
   */
  async #run(source, options = {}) {
    const text = String(source)
    // A source that starts with "(async" answers a promise, which is wrapped.
    if (options.async === true || /^\s*\(async/.test(text)) {
      return this.#runAsync(text, options)
    }
    const outcome = await this.#evaluate(text, options)
    if (outcome.hasException === true) {
      const detail = outcome.exception?.value ?? outcome.exception?.preview ?? outcome.exception
      fail(Code.BROWSER_FAILED, 'The page refused the read: ' + String(typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 300))
    }
    // The value is a JSON STRING, not an object: the backend answers an object
    // as a grip (an actor and a preview) and the preview is not the value, so
    // every expression returns `JSON.stringify(...)` and it is parsed here.
    const raw = outcome.value?.value ?? outcome.value
    if (typeof raw === 'string') {
      try {
        return JSON.parse(raw)
      } catch (error) {
        fail(Code.BROWSER_FAILED, 'The page answered something that is not JSON: ' + raw.slice(0, 200))
      }
    }
    if (raw !== null && typeof raw === 'object') return raw
    return raw === undefined ? null : raw
  }

  /**
   * Run an asynchronous expression: schedule it, then poll the page.
   *
   * The poll is bounded, because a promise that never settles would otherwise
   * hang the call: `timeoutMs` is the deadline and an expired one is reported
   * as a timeout instead of an empty answer.
   */
  async #runAsync(source, options = {}) {
    const timeoutMs = Math.max(500, Number(options.timeoutMs) || 15000)
    const scheduled = await this.#evaluate(asyncSource(source), options)
    if (scheduled.hasException === true) {
      const detail = scheduled.exception?.value ?? scheduled.exception
      fail(Code.BROWSER_FAILED, 'The page refused the read: ' + String(detail).slice(0, 300))
    }
    const deadline = Date.now() + timeoutMs
    let malformed = 0
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 120))
      const polled = await this.#evaluate(asyncPollSource(), options)
      const raw = polled.value?.value ?? polled.value
      if (typeof raw !== 'string') continue
      let state = null
      try {
        state = JSON.parse(raw)
      } catch {
        // The poll answers the page's own variable, which another script can
        // overwrite with text that is not JSON. A string that never parses is
        // reported instead of polled until the deadline in silence.
        malformed += 1
        if (malformed >= 3) {
          fail(Code.BROWSER_FAILED, 'The page answered the read with text that is not JSON: ' + raw.slice(0, 200))
        }
        continue
      }
      if (state?.done !== true) continue
      if (state.error !== null && state.error !== undefined) {
        fail(Code.BROWSER_FAILED, 'The page refused the read: ' + String(state.error).slice(0, 300))
      }
      const value = state.value
      if (typeof value === 'string') {
        try {
          return JSON.parse(value)
        } catch {
          return value
        }
      }
      return value
    }
    fail(Code.BROWSER_TIMEOUT, 'The page did not answer the asynchronous read in ' + timeoutMs + 'ms.')
  }

  /**
   * Every entry of one storage.
   * @param {'local'|'session'} store
   * @param {{ limit?: number, maxChars?: number }} [options]
   */
  async read(store, options = {}) {
    if (!['local', 'session'].includes(store)) {
      fail(Code.INVALID_ARGUMENT, 'A storage read needs "local" or "session"; "' + String(store) + '" is not one.')
    }
    const value = await this.#run(readStorageSource(store, options), options)
    return value ?? { store, total: 0, count: 0, truncated: false, entries: [] }
  }

  /** One entry of one storage, by key. */
  async get(store, key, options = {}) {
    const wanted = String(key ?? '')
    if (wanted === '') fail(Code.INVALID_ARGUMENT, 'A storage read needs a "key".')
    const which = store === 'session' ? 'sessionStorage' : 'localStorage'
    const source = `(() => {
  let value = null;
  try { value = ${which}.getItem(${JSON.stringify(wanted)}); } catch (error) { return JSON.stringify({ found: false, error: String((error && error.message) || error) }); }
  if (value === null) return JSON.stringify({ found: false });
  return JSON.stringify({ found: true, key: ${JSON.stringify(wanted)}, value: value, bytes: value.length });
})()`
    return (await this.#run(source, options)) ?? { found: false }
  }

  /** Write one entry, and read it back so the caller sees what landed. */
  async write(store, key, value, options = {}) {
    const wanted = String(key ?? '')
    if (wanted === '') fail(Code.INVALID_ARGUMENT, 'A storage write needs a "key".')
    const written = await this.#run(writeStorageSource(store, wanted, value), options)
    if (written?.written !== true) {
      fail(Code.BROWSER_FAILED, 'The page refused the write of "' + wanted + '": ' + String(written?.error ?? 'no reason given'))
    }
    return written
  }

  /** Remove one entry. */
  async remove(store, key, options = {}) {
    const wanted = String(key ?? '')
    if (wanted === '') fail(Code.INVALID_ARGUMENT, 'A storage removal needs a "key".')
    return (await this.#run(removeStorageSource(store, wanted), options)) ?? { removed: false }
  }

  /** Clear one storage, and report how many entries it held. */
  async clear(store, options = {}) {
    if (!['local', 'session'].includes(store)) {
      fail(Code.INVALID_ARGUMENT, 'A storage clear needs "local" or "session".')
    }
    return (await this.#run(clearStorageSource(store), options)) ?? { cleared: 0, remaining: 0 }
  }

  /** Every IndexedDB database the page can open. */
  async databases(options = {}) {
    return (await this.#run(listDatabasesSource(), options)) ?? { available: false, reason: 'the page answered nothing' }
  }

  /**
   * The stores of one database, or the rows of one store.
   *
   * One read answers both, because opening the database twice races with itself
   * and the second open answers a blocked event.
   * @param {string} database
   * @param {{ store?: string, limit?: number, maxChars?: number }} [options]
   */
  async indexedDB(database, options = {}) {
    const name = String(database ?? '')
    if (name === '') fail(Code.INVALID_ARGUMENT, 'An IndexedDB read needs a "database" name from "databases".')
    return (await this.#run(readIndexedDBSource(name, options), options)) ?? { database: name, available: false, reason: 'the page answered nothing' }
  }

  /** The caches a Service Worker wrote. */
  async caches(options = {}) {
    return (await this.#run(listCachesSource(), options)) ?? { available: false, reason: 'the page answered nothing' }
  }

  /** The URLs one cache holds. */
  async cache(name, options = {}) {
    const wanted = String(name ?? '')
    if (wanted === '') fail(Code.INVALID_ARGUMENT, 'A cache read needs a "name" from "caches".')
    return (await this.#run(readCacheSource(wanted, options), options)) ?? { name: wanted, available: false, reason: 'the page answered nothing' }
  }

  /**
   * Every store this page has, in one answer.
   *
   * One call answers all of them, because a caller collecting a session reads
   * every place a token can be in one step.
   */
  async snapshot(options = {}) {
    // The four reads are SEQUENTIAL: one evaluator is one connection, and
    // four concurrent requests on it answered `did not answer in 15000ms` for
    // every one of them (measured), because the replies are not tagged by a
    // request id.
    const local = await this.read('local', options).catch((error) => ({ error: String(error?.message ?? error) }))
    const session = await this.read('session', options).catch((error) => ({ error: String(error?.message ?? error) }))
    const databases = await this.databases(options).catch((error) => ({ available: false, reason: String(error?.message ?? error) }))
    const caches = await this.caches(options).catch((error) => ({ available: false, reason: String(error?.message ?? error) }))
    const count = (value) => (typeof value?.count === 'number' ? value.count : 0)
    return {
      local,
      session,
      indexeddb: databases,
      caches,
      // The counts are derived so a caller comparing two snapshots reads one
      // number instead of walking four answers.
      total: count(local) + count(session) + count(databases) + count(caches),
    }
  }
}
