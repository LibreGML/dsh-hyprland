/**
 * The change feed: one place that says "something happened".
 *
 * Waiting used to mean sleeping or polling pixels, because there was no way to
 * know when the desktop or a page changed. Hyprland publishes an event socket,
 * the accessibility bridge publishes AT-SPI events, and the browser bridge will
 * publish BiDi events; this module merges them into one bounded stream with
 * cheap predicates, so a wait resolves on the event instead of on a timer.
 *
 * Every waiter has a deadline. A timeout is a normal answer ("nothing
 * changed"), never an error.
 * @module dsh-hyprland/core/change-feed
 */

/** Bounded stream of raw changes with predicate waiters. */
export class ChangeFeed {
  #buffer
  #limit
  #waiters = new Set()
  #counter = 0

  /** @param {{ buffer?: number }} [options] */
  constructor(options = {}) {
    this.#limit = Math.max(16, Number(options.buffer) || 500)
    this.#buffer = []
  }

  /** Monotonic counter: two reads compare it to know whether anything moved. */
  get generation() {
    return this.#counter
  }

  /** Number of buffered changes. */
  get size() {
    return this.#buffer.length
  }

  /**
   * Publish one change.
   * @param {{ kind: string, [key: string]: any }} change
   */
  publish(change) {
    const item = { at: Date.now(), seq: this.#counter + 1, ...change }
    this.#counter = item.seq
    this.#buffer.push(item)
    if (this.#buffer.length > this.#limit) this.#buffer.splice(0, this.#buffer.length - this.#limit)
    for (const waiter of [...this.#waiters]) {
      let matched = false
      try {
        matched = waiter.predicate(item) === true
      } catch {
        matched = false
      }
      if (matched) waiter.resolve(item)
    }
    return item
  }

  /** Everything published so far, newest last. */
  recent(limit = 20) {
    return this.#buffer.slice(-Math.max(1, Math.min(limit, this.#limit)))
  }

  /**
   * Wait until a change matches, or the deadline expires.
   *
   * `before` is checked first so a change that already happened is not missed,
   * and a value returned from the predicate is handed back to the caller.
   * @param {(change: any) => any} predicate
   * @param {{ timeoutMs?: number, signal?: AbortSignal, sinceGeneration?: number }} [options]
   * @returns {Promise<{ matched: boolean, elapsedMs: number, change: any | null }>}
   */
  waitFor(predicate, options = {}) {
    const timeoutMs = Math.max(1, Math.min(600000, Number(options.timeoutMs) || 5000))
    const since = Number.isFinite(options.sinceGeneration) ? options.sinceGeneration : -1
    const started = Date.now()
    if (since >= 0) {
      for (const change of this.#buffer) {
        if (change.seq <= since) continue
        let value
        try {
          value = predicate(change)
        } catch {
          value = false
        }
        if (value) return Promise.resolve({ matched: true, elapsedMs: 0, change })
      }
    }
    return new Promise((resolve, reject) => {
      const waiter = { predicate, resolve: null, cancel: null }
      const finish = (matched, change) => {
        this.#waiters.delete(waiter)
        clearTimeout(timer)
        options.signal?.removeEventListener('abort', onAbort)
        resolve({ matched, elapsedMs: Date.now() - started, change: change ?? null })
      }
      waiter.resolve = (change) => finish(true, change)
      waiter.cancel = () => finish(false, null)
      const timer = setTimeout(() => finish(false, null), timeoutMs)
      timer.unref?.()
      const onAbort = () => {
        this.#waiters.delete(waiter)
        clearTimeout(timer)
        const error = new Error('The operation was aborted.')
        error.name = 'AbortError'
        reject(error)
      }
      if (options.signal?.aborted) {
        onAbort()
        return
      }
      options.signal?.addEventListener('abort', onAbort, { once: true })
      this.#waiters.add(waiter)
    })
  }

  /** Drop every waiter (plugin teardown). A waiter resolves as unmatched. */
  dispose() {
    for (const waiter of [...this.#waiters]) waiter.cancel()
    this.#waiters.clear()
    this.#buffer.length = 0
  }
}
