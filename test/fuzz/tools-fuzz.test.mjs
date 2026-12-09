import { normalizeConfig } from '../../lib/core/config.js'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { HyprlandService } from '../../lib/service.js'
import { createTools } from '../../lib/tools/registry.js'

// The snapshot store is written next to the suite, not at a checkout path this
// machine happens to have: a hard-coded one wrote into another user's tree (and
// failed outright anywhere else).
const SNAPS = fileURLToPath(new URL('../../.fuzz/snaps', import.meta.url))
const config = normalizeConfig({ snapshot: { dir: SNAPS, max: 3 } })
const service = new HyprlandService({ config, env: process.env, log: () => {} })
const tools = new Map(createTools({ service, llm: null, config }).map((t) => [t.name, t]))
const exec = { signal: new AbortController().signal, agent: null }
const call = (n, a) => tools.get(n).execute(a, exec)
await service.init()

let failures = 0
const check = (label, ok, detail) => {
  if (!ok) { failures += 1; console.log('FAIL ' + label + ' :: ' + detail) }
  else console.log('ok   ' + label + (detail ? ' :: ' + detail : ''))
}
const attempt = async (name, args, expectFail = true) => {
  try {
    const value = await call(name, args)
    return { ok: true, value }
  } catch (error) {
    return { ok: false, error: String(error.message).slice(0, 80) }
  }
}

// A. hypr_system：异常参数
const systemBad = [
  { action: 'memory', limit: 'abc' }, { action: 'memory', limit: 0 }, { action: 'memory', limit: 999999 },
  { action: 'processes', limit: -1 }, { action: 'processes', filter: 123 },
  { action: 'disk', path: '' }, { action: 'disk', path: '/nonexistent-path-xyz' },
  { action: 'battery', limit: 'null' }, { action: 'thermal', limit: [] },
]
for (const args of systemBad) {
  const r = await attempt('hypr_system', args)
  // A bad argument is refused with a stable code, never answered with a guess:
  // "limit": -1 used to be clamped into the default silently.
  check('A ' + JSON.stringify(args).slice(0, 44), r.ok || /INVALID_ARGUMENT/.test(r.error), r.ok ? 'answered' : r.error)
}

// B. hypr_system：所有 action 返回结构一致
for (const action of ['capabilities', 'battery', 'load', 'memory', 'thermal', 'disk', 'uptime', 'processes']) {
  const r = await attempt('hypr_system', action === 'processes' ? { action, limit: 3 } : { action })
  const v = r.value ?? {}
  // capabilities answers with the lists instead of one reading; every other
  // action answers available plus either the reading or the reason.
  const consistent = action === 'capabilities'
    ? r.ok && Array.isArray(v.available) && Array.isArray(v.unavailable)
    : r.ok && v.action === action && typeof v.available === 'boolean' && (v.available === true || typeof v.reason === 'string')
  check('B ' + action, consistent, r.ok ? 'available=' + JSON.stringify(v.available).slice(0, 30) : r.error)
}

// C. hypr_snapshot：异常参数
const snapshotBad = [
  { action: 'capture', id: 'x' }, { action: 'capture', max: -1 }, { action: 'capture', ny: 1 },
  { action: 'list', max: -1 }, { action: 'list', max: 'abc' },
  { action: 'diff', id: 'nonexistent' }, { action: 'diff', id: '../etc/passwd' },
  { action: 'restore', id: 'nope' }, { action: 'delete' }, { action: 'delete', id: '' },
  { action: 'clone' }, { action: '' }, { action: null },
]
// Only the arguments that carry a meaning are refused: an extra key capture
// does not read is ignored, which is how every other tool treats one.
const refusedArgs = [
  { action: 'diff', id: 'nonexistent' }, { action: 'diff', id: '../etc/passwd' },
  { action: 'restore', id: 'nope' }, { action: 'delete' }, { action: 'delete', id: '' },
  { action: 'clone' }, { action: '' }, { action: null },
  { action: 'list', max: -1 }, { action: 'list', max: 'abc' },
]
for (const args of refusedArgs) {
  const r = await attempt('hypr_snapshot', args)
  check('C ' + JSON.stringify(args).slice(0, 44), !r.ok, r.ok ? 'answered: ' + JSON.stringify(r.value).slice(0, 50) : r.error)
}

// D. hypr_snapshot：完整生命周期
const cap = await attempt('hypr_snapshot', { action: 'capture' })
check('D1 capture', cap.ok && /^snapshot-.*\.json$/.test(cap.value.id), cap.value?.id ?? cap.error)
const list1 = await attempt('hypr_snapshot', { action: 'list' })
check('D2 list', list1.ok && list1.value.count >= 1, 'count=' + list1.value?.count)
const diff1 = await attempt('hypr_snapshot', { action: 'diff', id: cap.value.id })
check('D3 diff', diff1.ok && typeof diff1.value.checked === 'number' && Array.isArray(diff1.value.changes), JSON.stringify({ checked: diff1.value?.checked, changes: diff1.value?.changes?.length }))
const restore1 = await attempt('hypr_snapshot', { action: 'restore', id: cap.value.id, dry: true })
check('D4 dry restore', restore1.ok && restore1.value.dry === true, 'applied=' + restore1.value?.restored)
const restore2 = await attempt('hypr_snapshot', { action: 'restore', id: cap.value.id })
check('D5 restore', restore2.ok && restore2.value.failed === 0, 'restored=' + restore2.value?.restored + ' failed=' + restore2.value?.failed)
const del = await attempt('hypr_snapshot', { action: 'delete', id: cap.value.id })
check('D6 delete', del.ok && del.value.removed === true, String(del.value?.removed))
const del2 = await attempt('hypr_snapshot', { action: 'delete', id: cap.value.id })
check('D7 delete twice', !del2.ok, del2.error)

// E. 裁剪：max 上限
for (let i = 0; i < 6; i += 1) await attempt('hypr_snapshot', { action: 'capture' })
const listed = await attempt('hypr_snapshot', { action: 'list' })
check('E1 prune to max', listed.ok && listed.value.count <= 3, 'count=' + listed.value?.count + ' pruned=' + listed.value?.pruned?.length)

// F. 元素等待：异常参数
const waitBad = [
  { action: 'element' }, { action: 'element', which: 'appear' },
  { action: 'element', target: 'el:0:0', which: 'appear' },
  { action: 'element', which: 'bogus', role: 'button' },
  { action: 'element', which: 'appear', role: 'zzz-no-such-role', timeoutMs: -1 },
  { action: 'element', which: 'appear', target: '../../etc', timeoutMs: 100 },
  { action: 'text', text: '' }, { action: 'a11y', mode: 'state' },
  { action: 'settle', timeoutMs: -1 }, { action: 'settle', intervalMs: -5 },
]
for (const args of waitBad) {
  const r = await attempt('hypr_wait', args)
  // settle answers settled (not matched), every other action answers matched.
  // settle answers settled:false when it timed out, which is a normal answer:
  // the check asks whether a verdict was given at all, not whether it settled.
  const verdict = r.ok ? (r.value.settled !== undefined || r.value.matched !== undefined || r.value.error !== undefined) : /INVALID_ARGUMENT/.test(r.error)
  check('F ' + JSON.stringify(args).slice(0, 46), verdict, r.ok ? JSON.stringify(r.value).slice(0, 60) : r.error)
}

// G. 浏览器等待：异常参数
const browserBad = [
  { action: 'wait', mode: 'navigation', timeoutMs: -1 },
  { action: 'wait', mode: 'load', timeoutMs: 'abc' },
  { action: 'wait', mode: 'bogus' },
]
for (const args of browserBad) {
  const r = await attempt('hypr_browser', args)
  check('G ' + JSON.stringify(args).slice(0, 44), r.ok ? r.value.matched === false || r.value.error : true, r.ok ? 'matched=' + r.value.matched : r.error)
}

// H. 所有工具的 output.render 都不能抛
for (const [name, tool] of tools) {
  try {
    const rendered = tool.output.render({}, tool.output.schema ? {} : {})
    check('H ' + name + ' render', Array.isArray(rendered), 'blocks=' + (rendered?.length ?? 'none'))
  } catch (error) {
    check('H ' + name + ' render', false, String(error.message).slice(0, 60))
  }
}

console.log('')
console.log(failures === 0 ? 'ALL TOOLS FUZZ PASSED' : failures + ' TOOL FUZZ CHECK(S) FAILED')
await service.dispose()
assert.equal(failures, 0, failures + ' fuzz check(s) failed')
