/**
 * Element identity.
 *
 * A screenshot gives a model pixels; a click needs a *thing*. This registry is
 * the bridge between them: every read that finds an actionable element hands
 * out a short id (el:<generation>:<n>) that names it by what it is (app, path,
 * role, text, rectangle) rather than by where it happened to be drawn. A later
 * click asks for that id, the registry re-checks that the same element is still
 * there, and only then acts. When the page moved on, the click is refused with
 * STALE_ELEMENT and the caller gets the candidates instead of a blind tap at
 * coordinates that now mean something else.
 * @module dsh-hyprland/core/registry
 */

/** How many elements one generation keeps before the oldest are dropped. */
const MAX_PER_GENERATION = 800

/** How many generations are kept at once. */
const MAX_GENERATIONS = 8

export class ElementRegistry {
  #generations = new Map()
  #current = 0

  /** Start a new generation (every read) and return its number. */
  begin() {
    this.#current += 1
    this.#generations.set(this.#current, [])
    while (this.#generations.size > MAX_GENERATIONS) {
      const oldest = Math.min(...this.#generations.keys())
      this.#generations.delete(oldest)
    }
    return this.#current
  }

  /** The generation id a read should stamp on its elements. */
  get generation() {
    return this.#current
  }

  /**
   * Register one element and return its id.
   * @param {{ source: string, app?: string, path?: number[], role?: string, name?: string, text?: string, rect?: any, logical?: any, window?: any, actions?: string[], state?: any, [key: string]: any }} element
   */
  add(element, generation = this.#current) {
    let bucket = this.#generations.get(generation)
    if (!bucket) {
      bucket = []
      this.#generations.set(generation, bucket)
    }
    if (bucket.length >= MAX_PER_GENERATION) bucket.shift()
    const index = bucket.length
    bucket.push(element)
    return 'el:' + generation + ':' + index
  }

  /** Resolve one id back to its element, or null when it is gone. */
  get(id) {
    const match = /^el:(\d+):(\d+)$/.exec(String(id ?? ''))
    if (!match) return null
    const bucket = this.#generations.get(Number(match[1]))
    if (!bucket) return null
    const element = bucket[Number(match[2])]
    return element ?? null
  }

  /** Whether an id looks like an element id at all. */
  static looksLikeId(value) {
    return /^el:\d+:\d+$/.test(String(value ?? ''))
  }

  /** Drop every generation (the tree was re-read from scratch). */
  clear() {
    this.#generations.clear()
    this.#current = 0
  }

  /** Number of registered elements, for the bench and the tests. */
  get size() {
    let total = 0
    for (const [, bucket] of this.#generations) total += bucket.length
    return total
  }
}
