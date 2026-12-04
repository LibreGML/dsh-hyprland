import { apply } from '../lib/index.js'
const tools = new Map()
apply({ logger:{info(){},warn(){}}, tools:{register:(d)=>tools.set(d.name,d)}, inject:()=>({dispose(){}}), effect:()=>({dispose(){}}), attachments:undefined, llm:undefined }, { instance:'', viewer:{enabled:false} })
const exec = { signal: new AbortController().signal }
const e = tools.get('hypr_events')
const a = await e.execute({ action: 'recent' }, exec)
const b = await e.execute({ action: 'recent', limit: 'abc' }, exec)
console.log('不传 limit:', a.count)
console.log('传 abc   :', b.count)
console.log(a.count === b.count ? '✅ 一致（abc 用了默认，缓冲区本身是 ' + a.count + ' 条）' : '❌ 不一致：' + a.count + ' vs ' + b.count)
process.exit(0)