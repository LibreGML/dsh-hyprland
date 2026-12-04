import { apply } from '../lib/index.js'
import { readFileSync } from 'node:fs'
const doc = readFileSync('docs/tools.md', 'utf8')
const tools = new Map()
apply({ logger:{info(){},warn(){}}, tools:{register:(d)=>tools.set(d.name,d)}, inject:()=>({dispose(){}}), effect:()=>({dispose(){}}), attachments:undefined, llm:undefined }, { instance:'', viewer:{enabled:false} })
let bad = 0
for (const [name, def] of tools) {
  const start = doc.indexOf('## `' + name + '`')
  if (start < 0) { console.log('❌ 缺小节: ' + name); bad += 1; continue }
  const end = doc.indexOf('## `', start + 5)
  const block = doc.slice(start, end < 0 ? doc.length : end)
  const props = def.parameters?.properties ?? def.parameters ?? {}
  for (const key of Object.keys(props)) {
    if (!block.includes('| `' + key + '` |')) { console.log('❌ ' + name + ' 缺参数 ' + key); bad += 1 }
  }
  const enumValues = props.action?.enum ?? []
  for (const action of enumValues) {
    if (!block.includes('`' + action + '`')) { console.log('❌ ' + name + ' 缺 action ' + action); bad += 1 }
  }
}
console.log(bad === 0 ? '✅ 全部工具的参数与 action 都与文档一致' : '共 ' + bad + ' 处不一致')
process.exit(0)