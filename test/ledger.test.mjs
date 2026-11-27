import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const dir = mkdtempSync(join(tmpdir(), "dsh-ledger-"))
process.env.DSH_HYPRLAND_LEDGER = join(dir, "ledger.json")

const { record, list, restore, forget, pending, recover } = await import("../lib/hypr/ledger.js")

const reset = () => {
  writeFileSync(process.env.DSH_HYPRLAND_LEDGER, "[]")
  return forget()
}

test("a recorded change is written to disk immediately", async () => {
  await reset()
  record({ kind: "device", detail: "elan-touchpad enabled=false", state: { type: "device", changes: [{ name: "elan-touchpad", enabled: true }] }, undo: async () => {} })
  const rows = JSON.parse(readFileSync(process.env.DSH_HYPRLAND_LEDGER, "utf8"))
  assert.equal(rows.length, 1)
  assert.equal(rows[0].state.changes[0].enabled, true, "the PREVIOUS state must be stored")
  assert.equal(rows[0].detail, "elan-touchpad enabled=false")
})

test("restore empties the durable copy", async () => {
  await reset()
  let undone = 0
  record({ kind: "device", detail: "x", state: { type: "device", changes: [] }, undo: async () => { undone += 1 } })
  const result = await restore()
  assert.equal(undone, 1)
  assert.equal(result.reverted.length, 1)
  assert.deepEqual(JSON.parse(readFileSync(process.env.DSH_HYPRLAND_LEDGER, "utf8")), [])
})

test("pending reads what a killed process left", async () => {
  await reset()
  writeFileSync(process.env.DSH_HYPRLAND_LEDGER, JSON.stringify([
    { id: 1, at: new Date().toISOString(), kind: "device", detail: "elan-touchpad enabled=false", state: { type: "device", changes: [{ name: "elan-touchpad", enabled: true }] } },
  ]))
  const rows = await pending()
  assert.equal(rows.length, 1)
  assert.equal(rows[0].state.changes[0].enabled, true)
})

test("recovery applies the recorded state and clears the file", async () => {
  await reset()
  const calls = []
  writeFileSync(process.env.DSH_HYPRLAND_LEDGER, JSON.stringify([
    { id: 1, at: new Date().toISOString(), kind: "device", detail: "elan-touchpad enabled=false", state: { type: "device", changes: [{ name: "elan-touchpad", enabled: true }] } },
  ]))
  const service = { lua: async (code) => { calls.push(code); return { ok: true, value: { ok: true } } } }
  const result = await recover(service)
  assert.equal(result.recovered.length, 1)
  assert.equal(result.failed.length, 0)
  assert.match(calls[0], /enabled = true/)
  assert.deepEqual(JSON.parse(readFileSync(process.env.DSH_HYPRLAND_LEDGER, "utf8")), [])
})

test("an unknown previous device state recovers as enabled", async () => {
  await reset()
  const calls = []
  writeFileSync(process.env.DSH_HYPRLAND_LEDGER, JSON.stringify([
    { id: 1, at: new Date().toISOString(), kind: "device", detail: "x", state: { type: "device", changes: [{ name: "elan-touchpad", enabled: true }] } },
  ]))
  const service = { lua: async (code) => { calls.push(code); return { ok: true, value: { ok: true } } } }
  await recover(service)
  assert.match(calls[0], /enabled = true/)
})

test("list never exposes the undo closure", async () => {
  await reset()
  record({ kind: "a11y", detail: "IsEnabled false -> true", state: { type: "a11y", enabled: false }, undo: async () => {} })
  const rows = list()
  assert.equal(rows.length, 1)
  assert.deepEqual(Object.keys(rows[0]).sort(), ["at", "detail", "id", "kind"])
})
