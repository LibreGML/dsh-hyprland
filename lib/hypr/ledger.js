/**
 * Runtime mutation ledger.
 *
 * Everything this plugin changes runs inside the live compositor and is
 * therefore in-memory only: binds registered with hl.bind, device fields set
 * with hl.device, workspace rules created with hl.workspace_rule, and config
 * values set with hl.config. A Hyprland restart discards all of them because
 * nothing is ever written to a config file. This ledger keeps the undo for each
 * change so it can be reverted without waiting for a restart.
 *
 * The ledger is also written to disk: a process that is killed between a
 * change and its undo (a test run stopped mid-scenario) would otherwise leave
 * the desktop changed forever, and that is exactly how a touchpad stayed
 * disabled. The next start restores it.
 * @module dsh-hyprland/hypr/ledger
 */
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

const entries = []
let counter = 0

/** Where the durable copy lives, so a killed process can still be undone. */
const FILE = process.env.DSH_HYPRLAND_LEDGER ?? join(homedir(), '.cache', 'dsh-hyprland', 'ledger.json')

/** Everything the plugin can put back, as data instead of a closure. */
function serialisable(entry) {
  if (!entry.state) return null
  return { id: entry.id, at: entry.at, kind: entry.kind, detail: entry.detail, state: entry.state }
}

/** Write the ledger synchronously: a killed process must leave its changes. */
function flush() {
  const rows = entries.map(serialisable).filter(Boolean)
  try {
    mkdirSync(dirname(FILE), { recursive: true })
    writeFileSync(FILE, JSON.stringify(rows, null, 2))
  } catch {
    /* the ledger stays in memory when the cache is not writable */
  }
}

/** Record one runtime change with the function that undoes it. */
export function record(entry) {
  counter += 1
  const item = { id: counter, at: new Date().toISOString(), ...entry }
  entries.push(item)
  flush()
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
  flush()
  return { reverted, failed }
}

/** Drop the ledger without undoing anything (the compositor already did). */
export async function forget() {
  const count = entries.length
  entries.length = 0
  flush()
  return { forgotten: count }
}

/** What a killed process left behind, newest first. */
export async function pending() {
  try {
    const rows = JSON.parse(readFileSync(FILE, 'utf8'))
    return Array.isArray(rows) ? rows : []
  } catch {
    return []
  }
}

/**
 * Put back what a killed process left behind and clear the file.
 * A device whose previous state is unknown is enabled: a touchpad that stays
 * off is never a sane default, and Hyprland does not report the flag back.
 */
export async function recover(service) {
  const rows = await pending()
  if (rows.length === 0) return { recovered: [], failed: [] }
  const recovered = []
  const failed = []
  for (const row of rows.reverse()) {
    try {
      await applyState(service, row.state)
      recovered.push({ id: row.id, kind: row.kind, detail: row.detail })
    } catch (error) {
      failed.push({ id: row.id, kind: row.kind, detail: row.detail, error: String(error?.message ?? error) })
    }
  }
  try { writeFileSync(FILE, '[]') } catch { /* cache not writable */ }
  return { recovered, failed }
}

/** Re-apply one recorded state through the same helpers the tools use. */
async function applyState(service, state) {
  if (!state || typeof state !== 'object') return
  const { recoverState } = await import('./recover.js')
  await recoverState(service, state)
}
