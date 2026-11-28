/**
 * What was done, in words, and what can be put back.
 *
 * A tool that only remembers coordinates cannot answer "what did I just do" or
 * "how many rows did that delete touch". This log keeps one semantic record per
 * UI action — timestamp, window, control label, role, outcome, and the context
 * that mattered at the time (URL, row count, how many rows were selected) — so
 * the model and the user can read it back without a screenshot and without a
 * log file: everything lives in memory for the life of the process.
 *
 * Undo is deliberately narrow. It only reverts what this plugin itself wrote
 * into a page or a field (a textarea's old value, a checkbox's previous state,
 * a select's previous option) and it verifies the value by reading it back.
 * Anything the server already acted on is reported as not undoable, with the
 * reason, rather than silently skipped.
 * @module dsh-hyprland/core/action-log
 */

/** How many records are kept when the config does not say. */
const DEFAULT_LIMIT = 200

/** Strip the closured undo from a record so the reply is pure data. */
function view(entry, includeSnapshot = true) {
  return {
    seq: entry.seq,
    at: entry.at,
    action: entry.action,
    app: entry.app ?? null,
    window: entry.window ?? null,
    url: entry.url ?? null,
    target: entry.target ?? null,
    result: entry.result ?? null,
    context: entry.context ?? null,
    undoable: entry.undo ? true : false,
    ...(entry.undoReason ? { undoReason: entry.undoReason } : {}),
    ...(entry.undoneAt ? { undoneAt: entry.undoneAt } : {}),
    ...(includeSnapshot && entry.snapshot ? { snapshot: entry.snapshot } : {}),
  }
}

export class ActionLog {
  #limit
  #entries = []
  #seq = 0

  constructor({ limit = DEFAULT_LIMIT } = {}) {
    this.#limit = Math.max(10, Math.min(5000, Number(limit) || DEFAULT_LIMIT))
  }

  /** How many records are retained. */
  get limit() {
    return this.#limit
  }

  /** Number of records held. */
  get size() {
    return this.#entries.length
  }

  /**
   * Record one action.
   *
   * `undo` is a function that puts the old value back and resolves to
   * `{ ok, value }`; when it is absent the record is history only and `undo`
   * will say so.
   */
  record(entry) {
    this.#seq += 1
    const item = {
      seq: this.#seq,
      at: new Date().toISOString(),
      ...entry,
    }
    this.#entries.push(item)
    if (this.#entries.length > this.#limit) this.#entries.splice(0, this.#entries.length - this.#limit)
    return view(item)
  }

  /**
   * The log, newest first.
   * @param {{ limit?: number, action?: string, status?: string, seq?: number, sinceSeq?: number, snapshot?: boolean }} [options]
   */
  history(options = {}) {
    const limit = Math.max(1, Math.min(this.#limit, Number(options.limit) || 50))
    let rows = this.#entries.slice().reverse()
    if (options.action) rows = rows.filter((entry) => entry.action === options.action)
    if (options.status) rows = rows.filter((entry) => (entry.result?.status ?? 'ok') === options.status)
    if (Number.isFinite(options.sinceSeq)) rows = rows.filter((entry) => entry.seq > Number(options.sinceSeq))
    if (Number.isFinite(options.seq)) rows = rows.filter((entry) => entry.seq === Number(options.seq))
    const kept = rows.slice(0, limit)
    return {
      count: kept.length,
      total: this.#entries.length,
      entries: kept.map((entry) => view(entry, options.snapshot !== false)),
    }
  }

  /**
   * The newest record an undo would look at: already-undone records are
   * skipped, so repeated calls walk backwards one record at a time. A record
   * without an undo is returned too — the caller has to report it rather than
   * quietly step over it.
   */
  nextUndoable() {
    for (let index = this.#entries.length - 1; index >= 0; index -= 1) {
      const entry = this.#entries[index]
      if (entry.undoneAt) continue
      return entry
    }
    return null
  }

  /** Whether any record can still be undone. */
  get undoableCount() {
    return this.#entries.filter((entry) => entry.undo && !entry.undoneAt).length
  }

  /**
   * Undo the newest undoable record.
   *
   * Only one record is reverted per call; a second call reverts the next one
   * back. A record whose effect lives on the server (a submitted form, a
   * deleted row) carries no undo function and is reported by name.
   */
  async undo(options = {}) {
    // Already-undone records are stepped over, so a second call reverts the
    // one before it instead of repeating the first.
    const newest = this.nextUndoable()
    const seen = this.#entries[this.#entries.length - 1]
    if (!newest) {
      if (!seen) return { undone: false, reason: 'nothing has been recorded yet', total: 0 }
      return {
        undone: false,
        reason: 'every record in the log has already been undone',
        entry: view(seen),
        undoable: 0,
      }
    }
    if (typeof newest.undo !== 'function') {
      return {
        undone: false,
        reason:
          'the newest record (#' +
          newest.seq +
          ' ' +
          newest.action +
          ') cannot be reverted: ' +
          (newest.undoReason ?? 'its effect happened somewhere this plugin cannot write to'),
        entry: view(newest),
        undoable: this.undoableCount,
      }
    }
    if (options.dryRun === true) {
      return { undone: false, dryRun: true, would: view(newest), undoable: this.undoableCount }
    }
    const before = newest.target?.value ?? null
    const outcome = await newest.undo()
    if (outcome?.ok === true) {
      newest.undoneAt = new Date().toISOString()
      return {
        undone: true,
        seq: newest.seq,
        action: newest.action,
        target: newest.target ?? null,
        before: outcome.value ?? before,
        after: before,
        verified: outcome.verified !== false,
        ...(outcome.value === undefined ? {} : { restored: outcome.value }),
        undoable: this.undoableCount,
      }
    }
    return {
      undone: false,
      seq: newest.seq,
      action: newest.action,
      target: newest.target ?? null,
      reason: outcome?.error ?? 'the application refused the write',
      readBack: outcome?.value ?? null,
      undoable: this.undoableCount,
    }
  }

  /** Drop every record (the plugin was disposed, or a test asks for a clean log). */
  clear() {
    this.#entries.length = 0
  }
}

/**
 * A text snapshot of a page, for a click that removes something.
 *
 * Only text: the lines on screen, the URL, the tables as headers plus rows and
 * how many rows/checkboxes were in play. No image, so nothing is stored on
 * disk and the record stays readable.
 * @param {any} page the result of BrowserSession.describe()
 * @param {{ maxLines?: number, maxRows?: number }} [options]
 */
export function snapshotPage(page, options = {}) {
  const maxLines = Math.max(5, Math.min(400, Number(options.maxLines) || 120))
  const maxRows = Math.max(1, Math.min(200, Number(options.maxRows) || 80))
  const lines = (page?.lines ?? []).slice(0, maxLines).map((line) => String(line.text).slice(0, 200))
  const tables = (page?.tables ?? []).slice(0, 4).map((table) => ({
    headers: (table.headers ?? []).map((cell) => String(cell).slice(0, 60)),
    rows: (table.rows ?? []).slice(0, maxRows).map((row) => row.map((cell) => String(cell).slice(0, 120))),
  }))
  const rowCount = tables.reduce((sum, table) => sum + table.rows.length, 0)
  const checked = (page?.elements ?? []).filter((element) => element.checked === true).length
  return {
    at: new Date().toISOString(),
    url: page?.url ?? null,
    title: page?.title ?? null,
    modal: page?.modal ?? null,
    checked,
    rowCount,
    lines,
    tables,
    truncated: (page?.lines ?? []).length > lines.length,
  }
}

/** A context summary for a record: URL, row count, selected count, scroll. */
export function snapshotContext(page) {
  if (!page) return null
  const tables = page.tables ?? []
  const rowCount = tables.reduce((sum, table) => sum + (table.rows?.length ?? 0), 0)
  return {
    url: page.url ?? null,
    title: page.title ?? null,
    rows: rowCount,
    checked: (page.elements ?? []).filter((element) => element.checked === true).length,
    scroll: page.scroll ?? null,
  }
}
