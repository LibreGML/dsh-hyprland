import { createMcpServer } from '../../lib/mcp/server.js'
import assert from 'node:assert/strict'
import { normalizeConfig } from '../../lib/core/config.js'
import { createTools } from '../../lib/tools/registry.js'

const service = {
  config: { dryRun: false },
  env: process.env,
  async init() {},
  assertMutable() {},
  async dispose() {},
}
const tools = createTools({ service, llm: null, config: normalizeConfig({}) })
const server = createMcpServer({ service, tools, config: normalizeConfig({}) })
const META = (v) => ({ _meta: { 'io.modelcontextprotocol/protocolVersion': v, 'io.modelcontextprotocol/clientCapabilities': {} } })

let failures = 0
const check = (label, ok, detail) => {
  if (!ok) { failures += 1; console.log('FAIL ' + label + ' :: ' + detail) }
  else console.log('ok   ' + label + (detail ? ' :: ' + detail : ''))
}

// A. 畸形输入不能崩
const malformed = [
  null, undefined, 0, 1, '', 'text', [], {}, { jsonrpc: '2.0' },
  { jsonrpc: '2.0', id: 1 },
  { jsonrpc: '2.0', id: 1, method: 123 },
  { jsonrpc: '2.0', id: {}, method: 'ping' },
  { jsonrpc: '2.0', id: 2, method: 'tools/call', params: null },
  { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 123 } },
  { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'hypr_system', arguments: 'not-object' } },
  { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'hypr_system', arguments: null } },
  { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'hypr_system', arguments: {}, _meta: 'not-object' } },
  { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'hypr_system', arguments: { action: 'load' }, _meta: { 'io.modelcontextprotocol/protocolVersion': 123 } } },
  { jsonrpc: '2.0', id: 8, method: 'server/discover', params: null },
  { jsonrpc: '2.0', id: 9, method: 'server/discover', params: { _meta: null } },
]
for (const [index, message] of malformed.entries()) {
  try {
    const reply = await server.handle(message)
    const ok = reply === null || (reply && typeof reply === 'object' && !Array.isArray(reply))
    check('A' + index + ' 畸形输入', ok, String(JSON.stringify(message)).slice(0, 50) + ' -> ' + String(JSON.stringify(reply)).slice(0, 60))
  } catch (error) {
    failures += 1
    console.log('FAIL A' + index + ' 抛异常 :: ' + String(JSON.stringify(message)).slice(0, 50) + ' :: ' + String(error.message).slice(0, 80))
  }
}

// B. 版本边界
const versions = ['2026-07-28', '2025-11-25', '2025-06-18', '2024-11-05', 'draft', '', '2026-07-29', '2026-07-27', null, 123, {}, []]
for (const version of versions) {
  const reply = await server.handle({ jsonrpc: '2.0', id: 10, method: 'tools/list', params: { _meta: { 'io.modelcontextprotocol/protocolVersion': version, 'io.modelcontextprotocol/clientCapabilities': {} } } })
  // A claim the server cannot use is refused either way: -32022 for a revision
  // it does not know, -32602 for a value that is not a revision at all.
  const refused = reply.error?.code === -32022 || reply.error?.code === -32602
  const expected = version === '2026-07-28' || version === '2025-11-25' || version === '2025-06-18'
  // The count is the table the plugin registers: a literal here made the test
  // stale every time a tool was added.
  const registered = (await import('../../lib/tools/registry.js')).TOOL_FACTORIES.length
  check('B ' + JSON.stringify(version), expected ? !refused && reply.result?.tools?.length === registered : refused, (refused ? 'refused ' + reply.error.code : 'accepted') + (reply.result ? ' ttl=' + (reply.result.ttlMs ?? 'absent') : ''))
}

// C. cacheScope/ttlMs 在所有 cacheable 方法上
for (const method of ['tools/list', 'server/discover']) {
  for (const version of ['2026-07-28', '2025-11-25', '2025-06-18']) {
    const reply = await server.handle({ jsonrpc: '2.0', id: 11, method, params: META(version) })
    const hasCache = reply.result?.ttlMs !== undefined && reply.result?.cacheScope !== undefined
    const wantCache = method === 'server/discover' || version === '2026-07-28'
    check('C ' + method + ' ' + version, hasCache === wantCache, 'ttlMs=' + (reply.result?.ttlMs ?? 'absent') + ' cacheScope=' + (reply.result?.cacheScope ?? 'absent'))
  }
}

// D. resultType 必须在每个结果上
const calls = {
  initialize: { _meta: { 'io.modelcontextprotocol/protocolVersion': '2025-06-18', 'io.modelcontextprotocol/clientCapabilities': {} } },
  ping: {},
  'tools/list': { _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} } },
  'tools/call': { name: 'hypr_system', arguments: { action: 'load' }, _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} } },
  'server/discover': {},
}
for (const [method, params] of Object.entries(calls)) {
  const reply = await server.handle({ jsonrpc: '2.0', id: 12, method, params })
  // "The result MUST include a resultType field": an error response is not a
  // Result, so only a successful one is checked here.
  check('D ' + method + ' resultType', reply.result?.resultType === 'complete', 'resultType=' + (reply.result?.resultType ?? 'absent'))
}

// E. serverInfo 在每个结果上
for (const method of ['tools/list', 'server/discover']) {
  const reply = await server.handle({ jsonrpc: '2.0', id: 13, method, params: META('2026-07-28') })
  const info = reply.result?._meta?.['io.modelcontextprotocol/serverInfo']
  check('E ' + method + ' serverInfo', info?.name === 'dsh-hyprland' && typeof info.version === 'string', JSON.stringify(info))
}

// F. 并发：100 个混合请求
const started = Date.now()
const mixed = await Promise.all(Array.from({ length: 100 }, (_, i) => {
  const choice = i % 4
  if (choice === 0) return server.handle({ jsonrpc: '2.0', id: 100 + i, method: 'tools/list', params: META('2026-07-28') })
  if (choice === 1) return server.handle({ jsonrpc: '2.0', id: 100 + i, method: 'server/discover' })
  if (choice === 2) return server.handle({ jsonrpc: '2.0', id: 100 + i, method: 'tools/call', params: { name: 'hypr_system', arguments: { action: 'load' }, ...META('2026-07-28')._meta ? { _meta: META('2026-07-28')._meta } : {} } })
  return server.handle({ jsonrpc: '2.0', id: 100 + i, method: 'ping' })
}))
check('F 100 并发混合', mixed.every((r) => r && r.id >= 100), Date.now() - started + 'ms, ' + mixed.filter((r) => r.error).length + ' errors')

// G. 并发同一工具调用（读操作，不改桌面）
const same = await Promise.all(Array.from({ length: 30 }, (_, i) => server.handle({ jsonrpc: '2.0', id: 200 + i, method: 'tools/call', params: { name: 'hypr_system', arguments: { action: 'memory' }, ...META('2026-07-28')._meta ? { _meta: META('2026-07-28')._meta } : {} } })))
check('G 30 并发同一调用', same.every((r) => !r.error && r.result?.structuredContent), same.filter((r) => r.error).length + ' errors')

// H. 通知永不响应
for (const method of ['notifications/initialized', 'notifications/cancelled', 'notifications/progress', 'unknown/notification']) {
  const reply = await server.handle({ jsonrpc: '2.0', method, params: { requestId: 999 } })
  check('H ' + method, reply === null, String(reply))
}

// I. 批量永不接受
for (const batch of [[], [{ jsonrpc: '2.0', id: 1, method: 'ping' }], [1, 2, 3]]) {
  const reply = await server.handleLine(JSON.stringify(batch))
  check('I batch ' + JSON.stringify(batch).slice(0, 30), reply?.error?.code === -32600, JSON.stringify(reply?.error?.code))
}

// J. 半帧与坏 JSON
for (const text of ['{"jsonrpc":', 'null', '123', '"text"', '[]', '']) {
  const reply = await server.handleLine(text).catch((e) => ({ thrown: String(e.message).slice(0, 40) }))
  const ok = reply === null || reply?.error || reply?.thrown
  check('J ' + JSON.stringify(text).slice(0, 20), ok, JSON.stringify(reply)?.slice(0, 60))
}

console.log('')
console.log(failures === 0 ? 'ALL FUZZ CHECKS PASSED' : failures + ' FUZZ CHECK(S) FAILED')
await server.close()
assert.equal(failures, 0, failures + ' fuzz check(s) failed')
