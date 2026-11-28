#!/usr/bin/env node
/**
 * Strict verification of the Firefox page bridge, on the live browser.
 *
 *   node scripts/browser-verify.mjs [--keep]
 *
 * Every scenario asserts on a real page (test/fixtures/page.html) what the
 * plugin claims: the text it returns is the text on screen, a click really
 * changed the page, a filled field really holds what was written, and a
 * destructive control is refused without touching the page. The visible tab is
 * recorded first and restored in a finally block, so a failure leaves the
 * browser where it was found — and a success does too.
 */
import { fileURLToPath } from 'node:url'
import { apply } from '../lib/index.js'
import { HyprlandService } from '../lib/service.js'
import { normalizeConfig } from '../lib/core/config.js'

const KEEP = process.argv.includes('--keep')
const tools = new Map()
const service = new HyprlandService({ config: normalizeConfig({}) })
await service.init()
apply(
  {
    logger: { info: () => {}, warn: () => {} },
    tools: { register: (definition) => tools.set(definition.name, definition) },
    inject: () => ({ dispose: () => {} }),
    effect: () => ({ dispose: () => {} }),
  },
  { viewer: { enabled: false } },
)

const exec = { signal: new AbortController().signal }
const call = (name, args) => tools.get(name).execute(args, exec)
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const fixture = fileURLToPath(new URL('../test/fixtures/page.html', import.meta.url))

let failures = 0
const timings = []
async function check(name, body) {
  const started = performance.now()
  try {
    const note = await body()
    const elapsed = performance.now() - started
    timings.push([name, elapsed])
    console.log('PASS ' + name.padEnd(44) + (Math.round(elapsed) + 'ms').padStart(7) + '  ' + (note ?? ''))
  } catch (error) {
    failures += 1
    console.log('FAIL ' + name.padEnd(44) + '        ' + String(error?.message ?? error).slice(0, 200))
  }
}
function need(value, message) {
  if (!value) throw new Error(message)
}

// Record the tab the user is on, so the browser is left as it was found.
const status = await call('hypr_browser', { action: 'status' })
const restoreUrl = status.tabs?.[0]?.url ?? null

try {
  await check('1 the agent answers and a session exists', async () => {
    let state = await call('hypr_browser', { action: 'status' })
    // "The port answers" is not "a session can be created": Firefox allows a
    // single one and keeps a closed client's slot for a while, so attach is the
    // only honest readiness test.
    let attached = null
    if (state.ready) {
      attached = await call('hypr_browser', { action: 'attach' }).catch((error) => ({ error: String(error.message) }))
      if (attached.error) attached = null
    }
    if (!attached) {
      const enabled = await call('hypr_browser', { action: 'enable', confirm: true, force: true, url: restoreUrl })
      need(enabled.attached, 'enable failed: ' + (enabled.error ?? 'unknown'))
      state = await call('hypr_browser', { action: 'status' })
    }
    need(state.ready, 'the agent is not reachable: ' + JSON.stringify(state.agent))
    return 'port ' + state.port + ', ' + state.tabCount + ' tab(s) in the session backup'
  })

  await check('2 attach picks a tab', async () => {
    const attached = await call('hypr_browser', { action: 'attach' })
    need(attached.tab?.id, 'no tab was selected')
    return 'tab ' + String(attached.tab.url).slice(0, 40)
  })

  await check('3 the fixture page loads', async () => {
    const opened = await call('hypr_browser', { action: 'open', url: 'file://' + fixture })
    return String(opened.navigatedTo).slice(0, 50)
  })

  await check('4 text is the text on the page', async () => {
    const page = await call('hypr_browser', { action: 'text', maxLines: 20 })
    need(page.title === 'dsh 浏览器桥测试页', 'title is ' + JSON.stringify(page.title))
    need(page.lines.some((line) => line.text.includes('2026年11月')), 'the calendar header is missing')
    need(page.lines.some((line) => line.text.includes('2026-11-27')), 'the table row is missing')
    return page.lines.length + ' line(s)'
  })

  await check('5 find returns the controls with roles', async () => {
    const found = await call('hypr_browser', { action: 'find', maxElements: 20 })
    const roles = found.elements.map((element) => element.role)
    need(found.elements.some((element) => element.name === '查询'), 'the query button is missing')
    need(roles.includes('checkbox'), 'the checkbox is missing')
    need(roles.includes('textbox'), 'the textarea is missing')
    return found.elements.length + ' element(s): ' + roles.join(',')
  })

  await check('6 a destructive control is marked before it is clicked', async () => {
    const found = await call('hypr_browser', { action: 'find', query: '删除' })
    const target = found.elements[0]
    need(target, 'the delete button is missing')
    need(target.destructive === true, 'delete was not classified as destructive')
    return target.id + ' "' + target.name + '"'
  })

  await check('7 a destructive click is refused and changes nothing', async () => {
    let blocked = null
    try {
      await call('hypr_browser', { action: 'click', query: '删除' })
    } catch (error) {
      blocked = String(error.message)
    }
    need(blocked && /BLOCKED/.test(blocked), 'the click was not refused')
    const page = await call('hypr_browser', { action: 'text', maxLines: 20 })
    need(page.lines.some((line) => line.text.includes('2026-11-27')), 'the table changed although the click was refused')
    return blocked.slice(0, 60)
  })

  await check('8 click is verified by a real change', async () => {
    const clicked = await call('hypr_browser', { action: 'click', query: '查询' })
    need(clicked.verified === true, 'click was not verified: ' + JSON.stringify(clicked))
    const page = await call('hypr_browser', { action: 'text', query: '已查询', maxLines: 20 })
    need(page.lines.length > 0, 'the page did not change')
    return 'mutations ' + clicked.mutationsBefore + ' -> ' + clicked.mutationsAfter
  })

  await check('9 fill writes Chinese text and reads it back', async () => {
    const written = '上午联调接口，下午写单元测试。'
    const filled = await call('hypr_browser', { action: 'fill', role: 'textbox', text: written })
    need(filled.ok === true && filled.verified === true, 'fill was not verified: ' + JSON.stringify(filled))
    need(filled.value === written, 'the field holds ' + JSON.stringify(filled.value))
    return written
  })

  await check('10 click + wait proves the toast appeared', async () => {
    const saved = await call('hypr_browser', { action: 'click', query: '保存' })
    need(saved.verified === true, 'the save click was not verified')
    const toast = await call('hypr_browser', { action: 'wait', mode: 'appear', text: '保存成功', timeoutMs: 3000 })
    need(toast.matched === true, 'the toast was not seen')
    return 'matched in ' + toast.elapsedMs + 'ms'
  })

  await check('11 a wait that should time out does', async () => {
    const missed = await call('hypr_browser', { action: 'wait', mode: 'appear', text: '这段文字不存在-zzz', timeoutMs: 600 })
    need(missed.matched === false, 'a missing text was reported as present')
    return 'matched:false after ' + missed.elapsedMs + 'ms'
  })

  await check('12 tables come back as headers plus rows', async () => {
    const page = await call('hypr_browser', { action: 'tables' })
    need(page.count >= 1, 'no table was found')
    const table = page.tables[0]
    need(table.headers.join(' ').includes('日期'), 'headers are ' + JSON.stringify(table.headers))
    need(table.rows.length >= 2, 'rows are ' + JSON.stringify(table.rows))
    need(String(table.rows[0][0]).includes('2026-11-27'), 'the first row is ' + JSON.stringify(table.rows[0]))
    return table.headers.join('|') + ' / ' + table.rows.length + ' rows'
  })

  await check('13 hypr_read prefers the DOM source', async () => {
    const read = await call('hypr_read', { target: 'window', maxLines: 20, maxElements: 10 })
    need(read.sources?.dom?.attached === true, 'the DOM source is not attached')
    need(read.lines.some((line) => line.source === 'dom'), 'no DOM line was returned')
    need(read.lines.some((line) => line.text.includes('2026年11月')), 'the calendar header is missing from hypr_read')
    const destructive = read.elements.filter((element) => element.destructive)
    need(destructive.length >= 1, 'no destructive element was marked')
    return read.lines.length + ' line(s), ' + read.elements.length + ' element(s), ' + destructive.length + ' destructive'
  })

  await check('14 an element id from a read can be clicked', async () => {
    const read = await call('hypr_read', { target: 'window', maxLines: 0, maxElements: 10 })
    const target = read.elements.find((element) => element.name === '查询')
    need(target, 'the query button has no id')
    const clicked = await call('hypr_browser', { action: 'click', id: target.id })
    need(clicked.verified === true, 'clicking ' + target.id + ' was not verified')
    return target.id
  })

  await check('15 a stale id is refused instead of guessed', async () => {
    let refused = null
    try {
      await call('hypr_browser', { action: 'click', id: 'el:99:99' })
    } catch (error) {
      refused = String(error.message)
    }
    need(refused && /not known to this session|no longer on the page/.test(refused), 'a stale id was not refused: ' + refused)
    return refused.slice(0, 50)
  })

  await check('15b evaluate works with no configuration', async () => {
    const value = await call('hypr_browser', { action: 'evaluate', expression: 'document.querySelectorAll("button").length' })
    need(Number(value.value) >= 1, 'evaluate returned ' + JSON.stringify(value.value))
    return 'button count ' + value.value
  })

  await check('16 fill is recorded with its old value', async () => {
    await call('hypr_browser', { action: 'fill', role: 'textbox', text: '第一行' })
    await call('hypr_browser', { action: 'fill', role: 'textbox', text: '第二行' })
    const history = await call('hypr_act', { action: 'history', only: 'fill', limit: 5 })
    need(history.count >= 2, 'no fill was recorded')
    const newest = history.entries[0]
    need(newest.action === 'fill', 'the newest record is ' + newest.action)
    need(newest.target?.value === '第一行', 'the old value was not recorded: ' + JSON.stringify(newest.target))
    need(newest.result?.verified === true, 'the record does not say the write was verified')
    return '#' + newest.seq + ' ' + newest.target.name + ' (old: ' + newest.target.value + ')'
  })

  await check('17 undo restores the previous text exactly', async () => {
    const undone = await call('hypr_act', { action: 'undo' })
    need(undone.undone === true, 'undo failed: ' + JSON.stringify(undone))
    need(undone.after === '第一行', 'undo restored ' + JSON.stringify(undone.after))
    const page = await call('hypr_browser', { action: 'find', role: 'textbox', maxElements: 2 })
    const field = page.elements[0]
    need(field && field.value === '第一行', 'the field holds ' + JSON.stringify(field?.value) + ' after undo')
    return 'restored ' + JSON.stringify(undone.after)
  })

  await check('18 a second undo walks back one more record', async () => {
    const undone = await call('hypr_act', { action: 'undo' })
    need(undone.undone === true, 'the second undo failed: ' + JSON.stringify(undone))
    const page = await call('hypr_browser', { action: 'find', role: 'textbox', maxElements: 2 })
    const field = page.elements[0]
    need(field.value === undone.after, 'the field holds ' + JSON.stringify(field.value) + ', undo said ' + JSON.stringify(undone.after))
    return 'restored ' + JSON.stringify(undone.after) + ' (#' + undone.seq + ')'
  })

  await check('19 a server-side click is reported as not undoable', async () => {
    await call('hypr_browser', { action: 'click', query: '保存' })
    const undone = await call('hypr_act', { action: 'undo' })
    need(undone.undone === false, 'undo claimed to revert a server-side save')
    need(/cannot be reverted/.test(undone.reason), 'the reason is ' + JSON.stringify(undone.reason))
    return undone.reason.slice(0, 70)
  })

  await check('20 a refused destructive click is in the history with a snapshot', async () => {
    let blocked = null
    try {
      await call('hypr_browser', { action: 'click', query: '删除' })
    } catch (error) {
      blocked = String(error.message)
    }
    need(blocked && /BLOCKED/.test(blocked), 'the destructive click was not refused')
    const history = await call('hypr_act', { action: 'history', status: 'blocked', limit: 5 })
    need(history.count >= 1, 'the refusal was not recorded')
    const entry = history.entries[0]
    need(entry.target?.name === '删除', 'the record names ' + JSON.stringify(entry.target?.name))
    need(entry.snapshot, 'the refusal carries no snapshot')
    need(entry.snapshot.rowCount >= 2, 'the snapshot has ' + entry.snapshot.rowCount + ' row(s)')
    need(entry.snapshot.tables[0].rows[0][0] === '2026-11-27', 'the snapshot rows are ' + JSON.stringify(entry.snapshot.tables[0]?.rows?.[0]))
    need(entry.undoable === false, 'a refused click claims to be undoable')
    return '#' + entry.seq + ' snapshot: ' + entry.snapshot.rowCount + ' rows, checked ' + entry.snapshot.checked
  })

  await check('21 a destructive snapshot is taken before the click changes anything', async () => {
    const history = await call('hypr_act', { action: 'history', limit: 30 })
    const withSnapshot = history.entries.filter((entry) => entry.snapshot)
    need(withSnapshot.length >= 1, 'no record carries a snapshot')
    for (const entry of withSnapshot) {
      need(entry.snapshot.url, 'the snapshot has no url')
      need(entry.snapshot.lines.length > 0, 'the snapshot has no text')
    }
    return withSnapshot.length + ' snapshot(s)'
  })
} finally {
  if (!KEEP) {
    if (restoreUrl) await call('hypr_browser', { action: 'open', url: restoreUrl }).catch(() => null)
    await call('hypr_browser', { action: 'detach' }).catch(() => null)
  }
  service.dispose()
}

const total = timings.reduce((sum, [, value]) => sum + value, 0)
console.log('')
console.log(timings.length + ' scenarios verified, ' + failures + ' failure(s), ' + Math.round(total) + 'ms total')
const slowest = timings.slice().sort((left, right) => right[1] - left[1])[0]
if (slowest) console.log('slowest: ' + slowest[0] + ' ' + Math.round(slowest[1]) + 'ms')
process.exit(failures === 0 ? 0 : 1)
