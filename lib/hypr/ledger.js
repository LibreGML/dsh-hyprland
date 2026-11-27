/**
 * Runtime mutation ledger.
 *
 * Everything this plugin changes runs inside the live compositor and is
 * therefore in-memory only: binds registered with hl.bind, device fields set
 * with hl.device, workspace rules created with hl.workspace_rule, and config
 * values set with hl.config. A Hyprland restart discards all of them because
 * nothing is ever written to a config file. This ledger keeps the undo for each
 * change so it can be reverted without waiting for a restart.
 * @module dsh-hyprland/hypr/ledger
 */
const entries = []
let counter = 0

/** Record one runtime change with the function that undoes it. */
export function record(entry) {
  counter += 1
  const item = { id: counter, at: new Date().toISOString(), ...entry }
  entries.push(item)
  return item
}

/** The runtime changes made since this process started. */
export function list() {
  return entries.map(({ id, at, kind, detail }) => ({ id, at, kind, detail }))
}

/** Revert every change, newest first; failures are reported, never hidden. */
export async function restore() {
  const reverted = []
  const failed = []
  while (entries.length > 0) {
    const entry = entries.pop()
    try {
      await entry.undo()
      reverted.push({ id: entry.id, kind: entry.kind, detail: entry.detail })
    } catch (error) {
      failed.push({ id: entry.id, kind: entry.kind, detail: entry.detail, error: String(error?.message ?? error) })
    }
  }
  return { reverted, failed }
}

/** Drop the ledger without undoing anything (the compositor already did). */
export function forget() {
  const count = entries.length
  entries.length = 0
  return { forgotten: count }
}

