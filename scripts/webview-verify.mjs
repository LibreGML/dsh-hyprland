import assert from 'node:assert/strict'
import { createServer } from 'node:net'
import { apply } from '../lib/index.js'
const tools = new Map()
const disposers = []
apply({ logger:{info(){},warn(){}}, tools:{register:(d)=>tools.set(d.name,d)}, inject:()=>({dispose(){}}), effect:(f)=>{ const d=f(); if (typeof d==='function') disposers.push(d); return {dispose:()=>{}} }, attachments:undefined, llm:undefined }, { instance:'', viewer:{enabled:false} })
const app = tools.get('hypr_app')
const exec = { signal: new AbortController().signal }
let n = 0
const ok = (label, cond, detail) => { n += 1; console.log((cond?'✅':'❌') + ' ' + String(n).padStart(2) + '. ' + label.padEnd(26) + (detail ?? '')); assert.ok(cond, label) }

// 1. 没有监听：必须说清怎么办
const none = await app.execute({ action: 'probe-webview', port: 9999 }, exec)
ok('无监听 listening', none.listening === false, 'listening=' + none.listening)
ok('无监听 domReachable', none.domReachable === false)
ok('无监听 有 remedies', Array.isArray(none.remedies) && none.remedies.length >= 2, (none.remedies ?? []).length + ' 条')
ok('无监听 说明环境变量', /WEBKIT_INSPECTOR_SERVER/.test(none.reason ?? ''), JSON.stringify(none.reason ?? '').slice(0, 80))
ok('无监听 给 error 码', typeof none.error === 'string' && none.error.length > 0, none.error)

// 2. 有监听但不说话：必须如实报告 listening 但 domReachable 为假
const server = createServer((socket) => { socket.on('data', () => {}) })
await new Promise((resolve) => server.listen(9977, '127.0.0.1', resolve))
const silent = await app.execute({ action: 'probe-webview', port: 9977 }, exec)
ok('静默监听 listening', silent.listening === true, 'listening=' + silent.listening)
ok('静默监听 domReachable', silent.domReachable === false, 'domReachable=' + silent.domReachable)
ok('静默监听 有 reason', typeof silent.reason === 'string' && silent.reason.length > 10, JSON.stringify(silent.reason ?? '').slice(0, 70))
ok('静默监听 有 remedies', Array.isArray(silent.remedies) && silent.remedies.length >= 2, (silent.remedies ?? []).length + ' 条')
await new Promise((resolve) => server.close(resolve))

// 3. 有监听且回话：必须报告 handshake
const server2 = createServer((socket) => { socket.on('data', () => socket.write('{"message":"hello"}\n')) })
await new Promise((resolve) => server2.listen(9966, '127.0.0.1', resolve))
const answered = await app.execute({ action: 'probe-webview', port: 9966 }, exec)
ok('回话 listening', answered.listening === true)
ok('回话 domReachable', answered.domReachable === true, 'domReachable=' + answered.domReachable)
ok('回话 带 handshake', /hello/.test(answered.handshake ?? ''), JSON.stringify(answered.handshake ?? '').slice(0, 40))
await new Promise((resolve) => server2.close(resolve))

// 4. 默认参数（9222）不能崩
const def = await app.execute({ action: 'probe-webview' }, exec).catch((e) => ({ err: e.code }))
ok('默认端口不崩', def.err === undefined, 'listening=' + def.listening)

console.log()
console.log('全部通过')
for (const d of disposers) await d()
process.exit(0)