import assert from 'node:assert/strict'
import { apply } from '../lib/index.js'
const tools = new Map()
const disposers = []
apply({ logger:{info(){},warn(){}}, tools:{register:(d)=>tools.set(d.name,d)}, inject:()=>({dispose(){}}), effect:(f)=>{ const d=f(); if (typeof d==='function') disposers.push(d); return {dispose:()=>{}} }, attachments:undefined, llm:undefined }, { instance:'', viewer:{enabled:false} })
const b = tools.get('hypr_browser')
const exec = { signal: new AbortController().signal }
let n = 0
const ok = (label, cond, detail) => { n += 1; console.log((cond?'✅':'❌') + ' ' + String(n).padStart(2) + '. ' + label.padEnd(24) + (detail ?? '')); assert.ok(cond, label) }
const run = (args) => b.execute(args, exec)

try {
  await run({ action: 'open', url: 'http://127.0.0.1:8765/dialog.html' })
  await run({ action: 'wait', mode: 'idle', timeoutMs: 15000 })
  const page = await run({ action: 'text', maxLines: 20 })
  ok('页面标题', page.title === 'Prompt Fixture', page.title)

  // 1. 没有对话框时 prompt 必须报错，而不是静默成功
  const none = await run({ action: 'prompt' }).catch((e) => ({ err: e.code }))
  ok('无对话框时被拒绝', none.err !== undefined, none.err ?? 'no error')

  // 2. alert：先点按钮，页面会挂住，然后 handlePrompt 必须放行
  const alertBtn = (await run({ action: 'find', query: 'alert', maxElements: 3 })).elements?.[0]
  const clickPromise = run({ action: 'click', id: alertBtn.id, timeoutMs: 3000 }).catch((e) => ({ err: e.code }))
  await new Promise((r) => setTimeout(r, 900))
  const alerted = await run({ action: 'prompt', accept: true }).catch((e) => ({ err: e.code }))
  ok('alert 被接受', alerted.err === undefined, JSON.stringify(alerted).slice(0, 80))
  await clickPromise
  const afterAlert = await run({ action: 'text', maxLines: 20 })
  ok('alert 后页面继续', (afterAlert.lines ?? []).some((l) => String(l.text ?? '').includes('已确认')), '页面显示「已确认」')

  // 3. prompt：接受并写入文本
  const askBtn = (await run({ action: 'find', query: 'prompt', maxElements: 3 })).elements?.[0]
  const askPending = run({ action: 'click', id: askBtn.id, timeoutMs: 3000 }).catch((e) => ({ err: e.code }))
  await new Promise((r) => setTimeout(r, 900))
  // The dialog blocks the one BiDi connection, so a text read queues behind
  // the click that opened it: the modal is proven by the prompt below instead.
  const answered = await run({ action: 'prompt', accept: true, text: '王五' }).catch((e) => ({ err: e.code }))
  ok('prompt 被接受', answered.err === undefined && answered.accepted === true, JSON.stringify(answered).slice(0, 70))
  ok('prompt 带回文本', answered.userText === '王五', String(answered.userText))
  await askPending
  await new Promise((r) => setTimeout(r, 400))
  const afterAsk = await run({ action: 'text', maxLines: 20 })
  ok('prompt 的答案进了页面', (afterAsk.lines ?? []).some((l) => String(l.text ?? '').includes('王五')), '页面显示「回答:王五」')

  // 4. confirm：拒绝
  const confirmBtn = (await run({ action: 'find', query: 'confirm', maxElements: 3 })).elements?.[0]
  const confirming = run({ action: 'click', id: confirmBtn.id, timeoutMs: 3000 }).catch((e) => ({ err: e.code }))
  await new Promise((r) => setTimeout(r, 900))
  const declined = await run({ action: 'prompt', accept: false }).catch((e) => ({ err: e.code }))
  ok('confirm 被拒绝', declined.err === undefined && declined.accepted === false, JSON.stringify(declined).slice(0, 70))
  await confirming
  // confirm() returns before the page paints the result, so the check waits
  // for the line instead of reading once.
  await run({ action: 'wait', mode: 'visible', text: '确认', timeoutMs: 5000 }).catch(() => null)
  const afterConfirm = await run({ action: 'text', maxLines: 20 })
  const said = (afterConfirm.lines ?? []).map((l) => String(l.text ?? '')).join(' | ')
  // Measured before: accept:false omitted the field, Firefox used its own
  // default, and confirm() answered yes where the caller asked to decline.
  ok('confirm 拒绝真的生效', said.includes('确认:no'), said.slice(0, 120))

  console.log()
  console.log('全部通过')
} finally {
  for (const d of disposers) await d()
}
process.exit(0)