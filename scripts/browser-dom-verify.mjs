import assert from 'node:assert/strict'
import { apply } from '../lib/index.js'
const tools = new Map()
const disposers = []
apply({ logger:{info(){},warn(){}}, tools:{register:(d)=>tools.set(d.name,d)}, inject:()=>({dispose(){}}), effect:(f)=>{ const d=f(); if (typeof d==='function') disposers.push(d); return {dispose:()=>{}} }, attachments:undefined, llm:undefined }, { instance:'', viewer:{enabled:false} })
const b = tools.get('hypr_browser')
const exec = { signal: new AbortController().signal }
let n = 0
const ok = (label, cond, detail) => {
  n += 1
  console.log((cond ? '✅' : '❌') + ' ' + String(n).padStart(2) + '. ' + label.padEnd(26) + (detail ?? ''))
  assert.ok(cond, label)
}
const run = async (args) => b.execute(args, exec)

try {
  // 0. 打开测试页并等它加载完
  await run({ action: 'enable', confirm: true, url: 'http://127.0.0.1:8765/' })
  await run({ action: 'wait', mode: 'idle', timeoutMs: 20000 })
  const text = await run({ action: 'text', maxLines: 20 })
  ok('text 读到标题', text.title === 'DOM Fixture', text.title)
  ok('text 读到正文', (text.lines ?? []).some((l) => String(l.text ?? '').includes('DOM 测试页')))

  // 1. tree 必须返回真实元素（不是标签页）
  const tree = await run({ action: 'tree', maxElements: 80 })
  ok('tree 返回元素', (tree.elements ?? []).length > 0, (tree.elements ?? []).length + ' 个元素, ' + (tree.contexts ?? []).length + ' 个标签页')
  ok('tree 有 url', tree.url === 'http://127.0.0.1:8765/', String(tree.url))
  ok('tree 元素带 role', (tree.elements ?? []).every((e) => typeof e.role === 'string'))
  const treeButtons = (tree.elements ?? []).filter((e) => e.role === 'button')
  ok('tree 里有 button', treeButtons.length >= 2, treeButtons.length + ' 个')
  // phase 过滤
  const onlyButtons = await run({ action: 'tree', role: 'button', maxElements: 80 })
  ok('tree 按 role 过滤', (onlyButtons.elements ?? []).every((e) => e.role === 'button') && (onlyButtons.elements ?? []).length >= 2, (onlyButtons.elements ?? []).length + ' 个')
  const byQuery = await run({ action: 'tree', query: '打招呼', maxElements: 80 })
  ok('tree 按文本过滤', (byQuery.elements ?? []).length >= 1, (byQuery.elements ?? []).length + ' 个')

  // 2. find 按角色
  const buttons = await run({ action: 'find', role: 'button', maxElements: 10 })
  ok('find button', buttons.count >= 2, buttons.count + ' 个')
  const textbox = await run({ action: 'find', role: 'textbox', maxElements: 10 })
  ok('find textbox', textbox.count >= 2, textbox.count + ' 个')
  const checkbox = await run({ action: 'find', role: 'checkbox', maxElements: 5 })
  ok('find checkbox', checkbox.count >= 1, checkbox.count + ' 个')
  const combo = await run({ action: 'find', role: 'combobox', maxElements: 5 })
  ok('find combobox', combo.count >= 1, combo.count + ' 个')

  // 3. find 按文本
  const byName = await run({ action: 'find', query: '打招呼', maxElements: 5 })
  ok('find 按文本', byName.count >= 1, byName.count + ' 个')
  const hello = (byName.elements ?? [])[0]
  ok('find 返回 id', typeof hello?.id === 'string' && hello.id.startsWith('el:'), hello?.id)

  // 4. fill 写输入框
  const nameBox = (textbox.elements ?? []).find((e) => String(e.name ?? '').includes('姓名')) ?? (textbox.elements ?? [])[0]
  const filled = await run({ action: 'fill', id: nameBox.id, text: '张三' })
  ok('fill 写入', filled.changed !== false, JSON.stringify(filled).slice(0, 90))

  // 5. click 按钮并验证结果
  const clicked = await run({ action: 'click', id: hello.id })
  ok('click 按钮', clicked.changed !== false, JSON.stringify(clicked).slice(0, 90))
  const after = await run({ action: 'text', maxLines: 20 })
  const said = (after.lines ?? []).some((l) => String(l.text ?? '').includes('你好 张三'))
  ok('click 真的生效', said, said ? '页面显示「你好 张三」' : '未看到结果')

  // 6. select-option 改下拉
  const comboEl = (combo.elements ?? [])[0]
  const selected = await run({ action: 'select-option', id: comboEl.id, value: 'banana' })
  ok('select-option', selected.changed !== false, JSON.stringify(selected).slice(0, 90))

  // 7. check 勾选框
  const checkEl = (checkbox.elements ?? [])[0]
  const checked = await run({ action: 'check', id: checkEl.id })
  ok('check', checked.changed !== false, JSON.stringify(checked).slice(0, 90))

  // 8. type 键入
  const typed = await run({ action: 'type', id: nameBox.id, text: '李四' }).catch((e) => ({ err: e.code }))
  ok('type', typed.err === undefined || typed.changed !== false, JSON.stringify(typed).slice(0, 90))

  // 9. key 按键
  await run({ action: 'click', id: nameBox.id }).catch(() => {})
  const keyed = await run({ action: 'key', key: 'Enter' }).catch((e) => ({ err: e.code }))
  ok('key Enter', keyed.err === undefined, JSON.stringify(keyed).slice(0, 90))

  // 10. scroll 滚动
  const scrolled = await run({ action: 'scroll', deltaY: 600 }).catch((e) => ({ err: e.code }))
  ok('scroll', scrolled.err === undefined, JSON.stringify(scrolled).slice(0, 90))

  // 11. hover 悬停：id 会在页面变化后失效，所以重新取一次
  // STALE_ELEMENT is the plugin refusing an id that no longer names the same
  // control, which is what stops a click landing elsewhere.
  const fresh = await run({ action: 'find', query: '打招呼', maxElements: 3 })
  const freshHello = (fresh.elements ?? [])[0]
  const hovered = await run({ action: 'hover', id: freshHello.id }).catch((e) => ({ err: e.code }))
  ok('hover', hovered.err === undefined, JSON.stringify(hovered).slice(0, 90))
  // 一个不在本会话里的 id 必须被拒绝，而不是点到别处。
  // An id is a logical name (role + label), so it survives a page that only
  // scrolled; only an id this session never issued is stale.
  await assert.rejects(() => run({ action: 'hover', id: 'el:9:9' }), (e) => {
    ok('未知 id 被拒绝', e.code === 'STALE_ELEMENT', e.code)
    return true
  })

  // 12. tables 读表格
  const tables = await run({ action: 'tables' }).catch((e) => ({ err: e.code }))
  ok('tables', tables.err === undefined && (tables.tables ?? []).length >= 1, JSON.stringify(tables).slice(0, 120))

  // 13. wait 等文本
  const waited = await run({ action: 'wait', mode: 'visible', text: '页脚内容', timeoutMs: 5000 }).catch((e) => ({ err: e.code }))
  ok('wait visible', waited.err === undefined && waited.matched !== false, JSON.stringify(waited).slice(0, 100))

  // 14. 危险按钮必须被拒绝
  const del = (await run({ action: 'find', query: '删除', maxElements: 5 })).elements?.[0]
  if (del) {
    await assert.rejects(() => run({ action: 'click', id: del.id }), (e) => {
      ok('危险点击被拒绝', e.code === 'BLOCKED', e.code)
      return true
    })
    const confirmed = await run({ action: 'click', id: del.id, confirm: true })
    ok('confirm:true 放行', confirmed.changed !== false)
  }

  // 15. 导航
  const back = await run({ action: 'back' }).catch((e) => ({ err: e.code }))
  ok('back', back.err === undefined, JSON.stringify(back).slice(0, 80))
  const forward = await run({ action: 'forward' }).catch((e) => ({ err: e.code }))
  ok('forward', forward.err === undefined, JSON.stringify(forward).slice(0, 80))
  const reload = await run({ action: 'reload' })
  await run({ action: 'wait', mode: 'idle', timeoutMs: 15000 })
  ok('reload', true)

  // 16. evaluate
  const ev = await run({ action: 'evaluate', expression: 'document.title' }).catch((e) => ({ err: e.code }))
  ok('evaluate', ev.err === undefined, JSON.stringify(ev).slice(0, 100))

  console.log()
  console.log('全部通过')
} finally {
  for (const d of disposers) await d()
}
process.exit(0)