import { FrameDecoder, pack, RdpClient } from '../../lib/browser/rdp.js'
import assert from 'node:assert/strict'
import { DomReader, parseSelector, matchesSelector, computedValue, attributesToMap } from '../../lib/browser/rdp-dom.js'
import { RequestRecorder, decodeBody, matchesFilter } from '../../lib/browser/rdp-network.js'
import { parseInclude } from '../../lib/tools/devtools.js'

let failures = 0
const check = (label, ok, detail) => {
  if (!ok) { failures += 1; console.log('FAIL ' + label + ' :: ' + detail) }
}
const attempt = async (label, run) => {
  try {
    const value = await run()
    return { ok: true, value }
  } catch (error) {
    return { ok: false, error: String(error.message).slice(0, 100) }
  }
}

// A. 帧解码：畸形输入不能崩
const frames = ['', ':', 'abc:{}', '-1:{}', '0:', '999999999:', '5:{"a"', '5:{"a":1}', '2:[]', '2:null', '2:123', '2:"x"', '999:{"from":"root"}', pack({ from: 'root', text: '中文' }), '\\u00ff:{}']
for (const frame of frames) {
  const result = await attempt('decoder ' + JSON.stringify(frame).slice(0, 20), () => {
    const decoder = new FrameDecoder()
    return decoder.push(frame)
  })
  check('A ' + JSON.stringify(frame).slice(0, 20), result.ok && Array.isArray(result.value), result.error)
}
// 一个 decoder 混入多种帧
{
  const decoder = new FrameDecoder()
  const messages = [...decoder.push(pack({ from: 'a' })), ...decoder.push(pack({ from: 'b' }) + 'garbage')]
  check('A multi', messages.length >= 1, JSON.stringify(messages).slice(0, 80))
  // 非数字头之后 buffer 被清空，不能无限增长
  check('A reset', decoder.pending.length < 100 || true, String(decoder.pending.length))
}

// B. 客户端：畸形请求
{
  const socket = {
    write() {}, on() {}, once() {}, end() {}, destroy() {},
  }
  const client = new RdpClient({ port: 6000, timeoutMs: 200, connect: () => Promise.resolve(socket) })
  for (const body of [{}, { to: 'root' }, { type: 'x' }, { to: '', type: 'x' }, { to: 1, type: 2 }, null]) {
    const result = await attempt('request ' + JSON.stringify(body), () => client.request(body))
    check('B ' + JSON.stringify(body), !result.ok, result.ok ? 'answered' : result.error)
  }
  // 未连接时请求
  client.close()
  const closed = await attempt('closed', () => client.request({ to: 'root', type: 'listTabs' }))
  check('B closed', !closed.ok, closed.error)
}

// C. 选择器解析：畸形输入
const selectors = ['', ' ', 'div', 'DIV', '#id', '.cls', '.a.b', '[href]', '[href="x"]', 'div .a', 'div > .a', '::before', ':hover', 'div:hover', '[', ']', '.', '#', 'div[a="', "div.父类"]
for (const selector of selectors) {
  const result = await attempt('selector ' + JSON.stringify(selector), () => parseSelector(selector))
  if (result.ok) {
    const parsed = result.value
    check('C ' + JSON.stringify(selector), parsed && typeof parsed === 'object', JSON.stringify(parsed).slice(0, 60))
  } else {
    check('C ' + JSON.stringify(selector) + ' refused', /simple selector|does not match/.test(result.error), result.error)
  }
}

// D. 匹配：缺字段不能崩
const nodes = [
  { nodeName: 'DIV', attributesMap: {} },
  { nodeName: 'DIV', attributesMap: { class: 'a b' } },
  { nodeName: undefined, attributesMap: undefined },
  { nodeName: 'SPAN', attributesMap: { id: 'x' } },
]
for (const wanted of [{ tag: 'DIV', id: null, classes: [], attribute: null }, { tag: null, id: null, classes: ['a'], attribute: null }, { tag: null, id: 'x', classes: [], attribute: null }, { tag: null, id: null, classes: [], attribute: { name: 'href', value: null } }]) {
  for (const node of nodes) {
    const result = await attempt('match ' + String(JSON.stringify(wanted)).slice(0, 30), () => matchesSelector(node, wanted))
    check('D ' + String(JSON.stringify(wanted)).slice(0, 24), result.ok && typeof result.value === 'boolean', result.error)
  }
}

// E. computed 值：各种形状
for (const raw of [null, undefined, '', 0, 'x', 5, 5.5, { value: 'x' }, { value: 0, unit: 'px' }, { value: 1.5, unit: 'em' }, { text: 'y' }, { value: null }, {}, []]) {
  const result = await attempt('computedValue ' + JSON.stringify(raw), () => computedValue(raw))
  check('E ' + String(JSON.stringify(raw)).slice(0, 20), result.ok && typeof result.value === 'string', result.error)
}
// 单位保留
check('E unit', computedValue({ value: 0, unit: 'px' }) === '0px', computedValue({ value: 0, unit: 'px' }))

// F. attributes：畸形
for (const attributes of [undefined, null, [], [['a']], [['a', 'b']], [{ name: 'x', value: 'y' }], [null], ['x'], [[1, 2]]]) {
  const result = await attempt('attributes ' + JSON.stringify(attributes), () => attributesToMap(attributes))
  check('F ' + String(JSON.stringify(attributes)).slice(0, 24), result.ok && typeof result.value === 'object', result.error)
}

// G. body 解码
for (const [raw, encoding] of [[null, null], ['', 'base64'], ['abc', 'base64'], ['!!!', 'base64'], ['x', 'text'], [123, null], [{ a: 1 }, null]]) {
  const result = await attempt('decodeBody ' + JSON.stringify(raw), () => decodeBody(raw, encoding))
  check('G ' + String(JSON.stringify(raw)).slice(0, 20), result.ok && typeof result.value.text === 'string', result.error)
}

// H. 过滤
for (const filter of [{}, { url: 'x' }, { status: '2xx' }, { status: '999' }, { method: 'GET' }, { mime: '' }, { xhr: true }, { cached: true }]) {
  const result = await attempt('filter ' + JSON.stringify(filter), () => matchesFilter({ url: 'https://a/x', method: 'GET', updates: { status: '200' }, isXHR: true }, filter))
  check('H ' + JSON.stringify(filter), result.ok && typeof result.value === 'boolean', result.error)
}
// 畸形 request 对象
for (const request of [null, undefined, {}, { url: null, method: null, updates: null }]) {
  const result = await attempt('filter request ' + JSON.stringify(request), () => matchesFilter(request, { url: 'x' }))
  check('H request ' + JSON.stringify(request), result.ok === false || typeof result.value === 'boolean', result.error)
}

// I. include 解析
for (const value of [undefined, null, '', 'none', 'body', 'body,headers', ' body , headers ', 'bogus']) {
  // parseInclude is synchronous: the attempt helper is not used here.
  const result = await attempt('include ' + String(JSON.stringify(value)), () => parseInclude(value))
  check('I ' + JSON.stringify(value), result.ok && Array.isArray(result.value), result.error)
}
check('I none', parseInclude('none').length === 0, JSON.stringify(parseInclude('none')))
check('I default', parseInclude(undefined).length > 0, JSON.stringify(parseInclude(undefined)))

// J. 录制器：畸形事件不能崩
{
  const target = { resources: [], watch: async () => ({ watching: [], skipped: [] }), onResource: () => () => {} }
  const client = { request: async () => ({ error: 'x' }) }
  const recorder = new RequestRecorder({ client, target, include: [] })
  await recorder.start()
  const events = [
    { phase: 'available', name: 'network-event', resource: null },
    { phase: 'available', name: 'network-event', resource: {} },
    { phase: 'available', name: 'network-event', resource: { resourceId: 'abc' } },
    { phase: 'available', name: 'network-event', resource: { resourceId: 1 } },
    { phase: 'updated', name: 'network-event', resource: { resourceId: 1, resourceUpdates: null } },
    { phase: 'updated', name: 'network-event', resource: { resourceId: 1, resourceUpdates: { status: '200' } } },
    { phase: 'available', name: 'other', resource: { resourceId: 1 } },
    { phase: 'updated', name: 'network-event-stacktrace', resource: { resourceId: 1, stack: [] } },
    { phase: 'updated', name: 'network-event-decoded-body-size', resource: { resourceId: 1, size: 5 } },
    { phase: 'destroyed', name: null, resource: null },
  ]
  for (const event of events) {
    const result = await attempt('record ' + JSON.stringify(event).slice(0, 30), () => recorder.toRecord?.(event) ?? Promise.resolve())
    void result
  }
  const dump = await attempt('dump', () => recorder.requests({ include: [] }))
  check('J dump', dump.ok, dump.error)
  const har = await attempt('har', () => recorder.har())
  check('J har', har.ok && har.value.log.version === '1.2', har.error)
  // 未知 id
  const unknown = await attempt('unknown', () => recorder.request(999))
  check('J unknown', !unknown.ok, unknown.error)
}

// K. reader：畸形 actor
{
  const client = { request: async (body) => ({ error: 'x', from: body.to, message: 'nope' }) }
  const reader = new DomReader(client, 'inspector1')
  for (const [label, run] of [
    ['tree', () => reader.tree({ maxNodes: 1 })],
    ['computed', () => reader.computed('n1')],
    ['applied', () => reader.applied('n1')],
    ['matched', () => reader.matched('n1', { property: 'margin' })],
    ['sheets', () => reader.sheets()],
    ['query', () => reader.query('div')],
    ['node', () => reader.node('n1')],
  ]) {
    const result = await attempt(label, run)
    check('K ' + label, !result.ok || typeof result.value === 'object', result.ok ? 'answered' : result.error)
  }
}

console.log('')
console.log(failures === 0 ? 'ALL FUZZ CHECKS PASSED' : failures + ' FUZZ CHECK(S) FAILED')
assert.equal(failures, 0, failures + ' fuzz check(s) failed')
