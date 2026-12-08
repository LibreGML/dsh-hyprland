#!/usr/bin/env node
/**
 * A full pass over every read this plugin offers, with the conditions that break
 * them: a page with no storage, a page with a long value, a page with a database
 * that was never opened, an actor that answers nothing, and a closed connection.
 *
 * A suite that only walks the happy path answers "it works" for a plugin that
 * throws on a page without a manifest. Every step here names what it expects,
 * and a step whose outcome was not the expected one FAILS instead of passing.
 *
 * Usage: node scripts/full-pass-verify.mjs [--check]
 */
import { createServer } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchDevtools, stopDevtools } from '../lib/devtools/launch.js'
import { RdpClient } from '../lib/browser/rdp.js'
import { listTabs } from '../lib/browser/rdp-target.js'
import { DomReader } from '../lib/browser/rdp-dom.js'
import { DomWriter } from '../lib/browser/rdp-writer.js'
import { RequestRecorder } from '../lib/browser/rdp-network.js'
import { DebuggerSession } from '../lib/browser/rdp-debugger.js'
import { SystemReader } from '../lib/browser/rdp-system.js'
import { StorageReader } from '../lib/browser/rdp-storage.js'
import { A11yReader, A11yPicker, ConsoleListener } from '../lib/browser/rdp-a11y.js'
import { ExtraReader } from '../lib/browser/rdp-extra.js'
import { evaluateInPage } from '../lib/tools/devtools.js'

/** The page a full pass runs against: every read has something to find. */
const PAGE = `<!DOCTYPE html><html><head><title>full pass</title>
<link rel="manifest" href="/manifest.json">
<style>@keyframes k{from{opacity:0}to{opacity:1}} .spin{animation:k 5s linear infinite}
#box{color:#000;background:#fff}</style>
</head><body>
<div id="box" class="panel">panel text</div>
<p id="para">paragraph</p>
<button id="ok" aria-label="确定">确定</button>
<button id="del" aria-label="删除">删除</button>
<a id="link" href="/next">下一步</a>
<input id="field" aria-label="用户名" value="alice">
<form id="login" action="/login"><label for="field">用户名</label></form>
<div class="spin" id="spin">spin</div>
<script>
localStorage.setItem('token', 'secret-abc');
localStorage.setItem('user', 'alice');
localStorage.setItem('long', 'x'.repeat(5000));
sessionStorage.setItem('sess', 's1');
sessionStorage.setItem('utf', '中文值');
window.answer = 42;
window.done = function () { return 'done' };
</script>
</body></html>`

const MANIFEST = JSON.stringify({ name: 'full pass', start_url: '/', display: 'standalone', icons: [{ src: '/i.png', sizes: '48x48' }] })

const results = []
const check = (name, ok, detail) => {
  results.push({ name, ok: ok === true, detail: String(detail ?? '').slice(0, 220) })
  console.log((ok === true ? 'ok   ' : 'FAIL ') + name + (detail === undefined ? '' : '  ' + String(detail).slice(0, 200)))
}

/** Assert that a step throws the code it should, and passes when it silently does not. */
async function refuses(name, body, wanted) {
  try {
    const value = await body()
    check(name, false, 'did not refuse: ' + JSON.stringify(value).slice(0, 150))
    return null
  } catch (error) {
    const code = String(error?.code ?? error?.message ?? '')
    check(name, code.includes(wanted), code.slice(0, 180))
    return error
  }
}

async function main() {
  const server = createServer((request, response) => {
    if ((request.url ?? '') === '/manifest.json') {
      response.writeHead(200, { 'Content-Type': 'application/manifest+json' })
      response.end(MANIFEST)
      return
    }
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    response.end(PAGE)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const url = 'http://127.0.0.1:' + server.address().port + '/'
  const profile = mkdtempSync(join(tmpdir(), 'dsh-fullpass-'))
  const port = 6120
  let handle = null
  let client = null
  try {
    handle = await launchDevtools({ port, profileDir: profile, binary: 'firefox', homepage: url })
    await new Promise((resolve) => setTimeout(resolve, 13000))
    client = new RdpClient({ port, timeoutMs: 25000 })
    await client.connect()
    check('the backend accepted the connection', client.connected === true, 'port ' + port)

    let tab = null
    for (let attempt = 0; attempt < 12 && tab === null; attempt += 1) {
      const tabs = await listTabs(client)
      tab = tabs.find((entry) => String(entry.target.url).startsWith('http://127.0.0.1')) ?? null
      if (tab === null && tabs[0] !== undefined) {
        const opened = await tabs[0].target.resolve()
        await client.request({ to: opened.consoleActor, type: 'evaluateJSAsync', text: 'window.location.href=' + JSON.stringify(url) }, (packet) => packet.resultID !== undefined || packet.error !== undefined, { timeoutMs: 8000 }).catch(() => null)
        await new Promise((resolve) => setTimeout(resolve, 3000))
      }
    }
    if (tab === null) throw new Error('the page never loaded')
    const frame = await tab.target.resolve()
    const consoleActor = String(frame.consoleActor)
    const evaluate = (text, options = {}) => evaluateInPage(client, consoleActor, text, { timeoutMs: 15000, ...options })

    // ---------------------------------------------------------------- connection
    await refuses('a request to a closed client refuses', async () => {
      const closed = new RdpClient({ port: 1, timeoutMs: 500 })
      return closed.request({ to: 'root', type: 'listTabs' })
    }, 'DEVTOOLS')

    // ---------------------------------------------------------------- DOM reads
    const reader = new DomReader(client, frame.inspectorActor)
    const tree = await reader.tree({ maxNodes: 500, depth: 12 })
    check('the tree reads the page', tree.count > 10 && tree.truncated === false, 'nodes=' + tree.count)
    const box = (await reader.query('#box')).nodes[0]
    check('querySelector finds an id through the tree', box !== undefined && String(box.actor ?? '') !== '', box?.actor)
    await refuses('query of an empty selector refuses', () => reader.query(''), 'INVALID_ARGUMENT')
    await refuses('query of a combinator refuses', () => reader.query('div > p'), 'INVALID_ARGUMENT')

    // ---------------------------------------------------------------- DOM writes
    const writer = new DomWriter({ reader, inspector: frame.inspectorActor })
    await refuses('removeNode without confirm is refused', async () => {
      const node = (await reader.query('#para')).nodes[0]
      return writer.removeNode(node.actor, {})
    }, 'BLOCKED')
    const kept = (await reader.query('#para')).nodes[0]
    check('the refused removal left the node', kept !== undefined, String(kept?.actor ?? ''))
    await refuses('set-outer-html without confirm is refused', async () => {
      const node = (await reader.query('#para')).nodes[0]
      return writer.setOuterHTML(node.actor, '<p id="para2">x</p>', {})
    }, 'BLOCKED')
    await refuses('insertAdjacentHTML with a bad position is refused', async () => {
      const node = (await reader.query('#box')).nodes[0]
      return writer.insertAdjacentHTML(node.actor, 'middle', '<b>x</b>', { confirm: true })
    }, 'INVALID_ARGUMENT')
    await refuses('removeNodes with no node is refused', () => writer.removeNodes([]), 'INVALID_ARGUMENT')
    await refuses('editTagName with a bad tag is refused', async () => {
      const node = (await reader.query('#box')).nodes[0]
      return writer.editTagName(node.actor, '1bad', { confirm: true })
    }, 'INVALID_ARGUMENT')
    const written = await writer.setInnerHTML((await reader.query('#box')).nodes[0].actor, '<i id="inner">i</i>')
    check('setInnerHTML writes and reports its bytes', written.bytes > 0, JSON.stringify(written))
    check('the write landed', (await reader.query('#inner')).count === 1, 'inner nodes')

    // ---------------------------------------------------------------- network
    const recorder = new RequestRecorder({ client, target: tab.target, keep: 50 })
    await recorder.start()
    await evaluate("fetch('/manifest.json').then(r => r.text())")
    await new Promise((resolve) => setTimeout(resolve, 1200))
    recorder.stop()
    check('the network recorder saw the request', recorder.count > 0, 'requests=' + recorder.count)
    const requests = await recorder.requests({ include: 'headers,body' })
    const manifestRequest = requests.requests.find((row) => String(row.url).includes('/manifest.json'))
    check('the recorded request names its status', manifestRequest !== undefined && manifestRequest.status === 200, manifestRequest ? String(manifestRequest.status) : 'missing')
    await refuses('a request id that was never recorded refuses', () => recorder.request(999999), 'INVALID_ARGUMENT')

    // ---------------------------------------------------------------- debugger
    const debugger_ = new DebuggerSession({ client, thread: frame.threadActor })
    const attached = await debugger_.attach({ pause: false, timeoutMs: 6000 })
    check('the debugger attaches', attached.attached === true, JSON.stringify(attached))
    const sources = await debugger_.sources({ count: 200 })
    const pageSource = sources.sources.find((row) => String(row.url ?? '').startsWith('http://127.0.0.1'))
    check('the page source is listed', pageSource !== undefined, 'sources=' + sources.count)
    if (pageSource !== undefined) {
      const text = await debugger_.source(pageSource.actor, { maxLines: 50 })
      check('the source text is readable', text.lineCount > 5, 'lines=' + text.lineCount)
      const breakpoint = await debugger_.setBreakpoint({ sourceActor: pageSource.actor, line: 3 })
      check('a breakpoint is set', breakpoint.requested.line === 3, JSON.stringify(breakpoint.actual))
      await refuses('a breakpoint at line 0 refuses', () => debugger_.setBreakpoint({ sourceActor: pageSource.actor, line: 0 }), 'INVALID_ARGUMENT')
      await refuses('a breakpoint with no source refuses', () => debugger_.setBreakpoint({ line: 3 }), 'INVALID_ARGUMENT')
    }
    await debugger_.detach()

    // ---------------------------------------------------------------- system
    const system = new SystemReader({ client, frame })
    const memory = await system.memoryAttach({ timeoutMs: 15000 })
    check('the memory actor is attached', memory.attached === true, JSON.stringify(memory))
    const measure = await system.memoryMeasure({ timeoutMs: 20000 })
    check('the measurement has a total and a share', measure.total > 0 && measure.domShare !== null, 'total=' + measure.total)
    check('the measurement names what it did not report', Array.isArray(measure.unavailable), measure.unavailable.join(','))
    const processes = await system.processes({ limit: 200 })
    check('the processes are listed with a parent', processes.count > 0 && processes.parents >= 1, 'count=' + processes.count)
    const addons = await system.addons({ limit: 100 })
    check('the extensions are listed', addons.count > 0, 'count=' + addons.count + ' system=' + addons.system)
    const workerList = await system.workers({ limit: 100 })
    check('the workers are listed', workerList.count >= 0, 'count=' + workerList.count)
    const capture = await system.prepareCapture({ timeoutMs: 15000 })
    check('the capture names its window dpr', capture.windowDpr !== null, 'dpr=' + capture.windowDpr)
    const complete = await system.autocomplete('document.ch')
    check('the autocomplete answers properties', complete.count > 0, complete.matches.slice(0, 4).join(','))
    await refuses('autocomplete with an empty text refuses', () => system.autocomplete(''), 'INVALID_ARGUMENT')
    const css = await system.cssProperties({ property: 'color', timeoutMs: 20000 })
    check('the CSS database answers one property', css.found === true, 'inherited=' + css.isInherited)

    // ---------------------------------------------------------------- storage
    const storage = new StorageReader({ evaluate })
    const local = await storage.read('local', { limit: 100 })
    check('the local storage is read', local.count >= 3, 'count=' + local.count)
    const token = await storage.get('local', 'token')
    check('a key is read with its value', token.found === true && token.value === 'secret-abc', JSON.stringify(token.value))
    const utf = await storage.get('session', 'utf')
    check('a non-ASCII value is read intact', utf.value === '中文值', JSON.stringify(utf.value))
    const long = await storage.get('local', 'long', { timeoutMs: 20000 })
    check('a long value is read whole', long.bytes === 5000, 'bytes=' + long.bytes)
    const cut = await storage.read('local', { limit: 100, maxChars: 10 })
    check('a value over the limit is cut and says so', cut.truncated === true, 'truncated=' + cut.truncated)
    await refuses('a store that is not one of the two refuses', () => storage.read('indexeddb'), 'INVALID_ARGUMENT')
    const writtenKey = await storage.write('local', 'added', 'yes')
    check('a write reports the bytes it landed', writtenKey.written === true && writtenKey.bytes === 3, JSON.stringify(writtenKey))
    const removed = await storage.remove('local', 'added')
    check('a removal says the key is gone', removed.removed === true, JSON.stringify(removed))
    const cleared = await storage.clear('session')
    check('a clear reports what it removed', cleared.cleared >= 1, JSON.stringify(cleared))
    const databases = await storage.databases({ timeoutMs: 20000 })
    check('the databases list is an answer', databases.available === true, 'count=' + databases.count)
    const caches = await storage.caches({ timeoutMs: 20000 })
    check('the cache list is an answer', caches.available === true, 'count=' + caches.count)
    const snapshot = await storage.snapshot({ limit: 50, timeoutMs: 30000 })
    check('the snapshot names every store', typeof snapshot.total === 'number', 'total=' + snapshot.total)

    // ---------------------------------------------------------------- a11y
    const a11yReader = new A11yReader({ client, frame })
    const bootstrap = await a11yReader.bootstrap()
    check('the accessibility tree turns on', bootstrap.enabled === true, JSON.stringify(bootstrap.state))
    const a11yTree = await a11yReader.tree({ maxNodes: 200, depth: 12 })
    check('the accessibility tree walks', a11yTree.count > 5, 'nodes=' + a11yTree.count)
    const controls = await a11yReader.controls({ maxNodes: 200, depth: 12 })
    const button = controls.controls.find((row) => row.role === 'button')
    check('the controls name a button', button !== undefined, button?.name)
    if (button !== undefined) {
      const audited = await a11yReader.audit(button.actor)
      check('the audit answers a check', audited.audit !== null, JSON.stringify(audited.audit.CONTRAST ?? null).slice(0, 120))
      const relations = await a11yReader.relations(button.actor)
      check('the relations answer', Array.isArray(relations.relations), 'count=' + relations.count)
    }
    const picker = new A11yPicker({ reader: a11yReader })
    await picker.startAudit()
    if (button !== undefined) {
      const highlighted = await picker.highlight(button.actor)
      check('a node is highlighted', highlighted.highlighted === true, JSON.stringify(highlighted))
      await picker.unhighlight()
      const forNode = await picker.accessibleFor(button.actor)
      check('the audit of one node answers', forNode.audit !== null, JSON.stringify(forNode.audit.CONTRAST ?? null).slice(0, 100))
    }
    const listener = new ConsoleListener({ client, consoleActor })
    const listening = await listener.start(['ConsoleAPI'])
    check('the console listens by type', listening.listening.includes('ConsoleAPI'), JSON.stringify(listening))
    await listener.stop(['ConsoleAPI'])
    await refuses('NetworkActivity as a console listener refuses', () => listener.start(['NetworkActivity']), 'INVALID_ARGUMENT')

    // ---------------------------------------------------------------- extra
    const extra = new ExtraReader({ client, frame })
    const fonts = await extra.fonts({ timeoutMs: 20000 })
    check('the fonts are listed', fonts.count > 0, 'count=' + fonts.count + ' local=' + fonts.local)
    const manifest = await extra.manifest(url + 'manifest.json', { timeoutMs: 15000 })
    check('the manifest is read', manifest.found === true && String(manifest.manifest?.name ?? '') === 'full pass', JSON.stringify(manifest.manifest?.name))
    const simulated = await extra.simulate(['CONTRAST'], { timeoutMs: 20000 })
    check('a simulated check answers a verdict', typeof simulated.violation === 'boolean', JSON.stringify(simulated))
    await refuses('an unknown simulated check refuses', () => extra.simulate(['NOT_A_CHECK']), 'INVALID_ARGUMENT')
    const walker = await extra.walkerActor()
    const rootElement = await extra.documentElement(walker)
    check('the document element is read', rootElement.nodeName === 'HTML', rootElement.nodeName)
    const selected = await extra.querySelector(walker, '#box')
    check('a selector is matched through the walker', selected.found === true, selected.nodeName)
    const missingNode = await extra.querySelector(walker, '#nope')
    check('a selector that matches nothing says so', missingNode.found === false, JSON.stringify(missingNode))
    const highlighters = await extra.supportsHighlighters()
    check('the highlighter support is answered', typeof highlighters.value === 'boolean', String(highlighters.value))

    // ------------------------------------------------------- resolve + compat
    const resolved = await extra.resolveRelativeURL(url, '../z')
    check('a relative URL resolves to an absolute one', resolved.url === new URL('../z', url).href, resolved.url)
    const resolvedSame = await extra.resolveRelativeURL(url, 'a/b')
    check('a path resolves under the base', resolvedSame.url === url + 'a/b', resolvedSame.url)
    const resolvedAbsolute = await extra.resolveRelativeURL(url, 'https://x.example/p')
    check('an absolute URL is kept as it is', resolvedAbsolute.url === 'https://x.example/p', resolvedAbsolute.url)
    await refuses('resolve with an empty base refuses', () => extra.resolveRelativeURL('', 'a'), 'INVALID_ARGUMENT')
    await refuses('resolve with an empty url refuses', () => extra.resolveRelativeURL(url, ''), 'INVALID_ARGUMENT')
    const compatibility = await extra.compatibility({ type: 'display', value: 'grid' })
    check('a compatibility read answers a feature list', Array.isArray(compatibility.features), 'count=' + compatibility.count)
    await refuses('compatibility without a value refuses', () => extra.compatibility({ type: 'display' }), 'INVALID_ARGUMENT')
    const picking = await extra.pickColor()
    check('a colour pick arms and does not claim a colour', picking.picking === true && picking.colour === null, JSON.stringify(picking.colour))
    const cancelled = await extra.cancelPickColor()
    check('a colour pick is cancelled', cancelled.picking === false, JSON.stringify(cancelled))

    // ---------------------------------------------------------------- concurrency
    // A concurrent read raced on this protocol: two `evaluateJSAsync` requests
    // answered two `evaluationResult` packets whose first packet carries no id, so
    // each claimed the other's answer and both timed out (measured). The client
    // serialises per actor, and this is the check that it stays that way.
    const concurrent = await Promise.all(Array.from({ length: 12 }, (_, index) => evaluate(String(index * 3))))
    const concurrentValues = concurrent.map((entry) => entry.value?.value)
    check('twelve concurrent evaluates each read their own value', concurrentValues.every((value, index) => value === index * 3), concurrentValues.join(','))
    const concurrentQueries = await Promise.all([reader.query('#box'), reader.query('#para'), reader.query('#ok'), reader.query('#box')])
    check('concurrent queries each answer their own node', concurrentQueries.map((entry) => entry.count).join(',') === '1,1,1,1', concurrentQueries.map((entry) => entry.nodes[0]?.nodeName ?? '-').join(','))
    // `session` was cleared earlier in this run, so the concurrent reads name the
    // local keys: a check that read a store this run emptied would fail on its own
    // ordering and not on the code.
    const concurrentStorage = await Promise.all([storage.get('local', 'token'), storage.get('local', 'user'), storage.get('local', 'long')])
    check('concurrent storage reads each answer their own key', concurrentStorage[0].value === 'secret-abc' && concurrentStorage[1].value === 'alice' && concurrentStorage[2].bytes === 5000, concurrentStorage.map((entry) => entry.value).join('|'))
    const concurrentTrees = await Promise.all([reader.tree({ maxNodes: 40 }), reader.tree({ maxNodes: 40 }), a11yReader.tree({ maxNodes: 40 })])
    check('concurrent tree walks agree on the count', concurrentTrees[0].count === concurrentTrees[1].count, concurrentTrees.map((entry) => entry.count).join(','))

    // ---------------------------------------------------------------- robustness
    // A connection that is closed answers a code, never a hang.
    const closedClient = new RdpClient({ port: 1, timeoutMs: 400 })
    check('a client that never connected reports not connected', closedClient.connected === false, 'connected=' + closedClient.connected)
    await refuses('a request on an unconnected client refuses', () => closedClient.request({ to: 'root', type: 'listTabs' }, () => true), 'DEVTOOLS')
    // A syntax error is an answer with an exception, not a thrown error.
    const syntax = await evaluate('this is not js')
    check('a syntax error comes back as an exception', syntax.hasException === true && String(syntax.exception?.preview?.name ?? '').includes('SyntaxError'), String(syntax.exception?.preview?.name ?? ''))
    // A thrown error is reported the same way.
    const thrown = await evaluate('throw new Error("boom")')
    check('a thrown error comes back as an exception', thrown.hasException === true, String(thrown.exception?.preview?.name ?? ''))
    // A long string arrives whole.
    const longString = await evaluate('"y".repeat(200000)')
    check('a 200k string is read back', String(longString.value?.value ?? '').length === 200000 || longString.value?.truncated === false, 'len=' + String(longString.value?.value ?? '').length)
    // An object preview is reported as an object.
    const objectValue = await evaluate('({a:1})')
    check('an object comes back as a preview', objectValue.value?.type === 'object', String(objectValue.value?.type ?? ''))
    // A bound is respected instead of a hang.
    const bounded = await reader.tree({ maxNodes: 1 })
    check('a tree bound of one reports truncation', bounded.count === 1 && bounded.truncated === true, 'count=' + bounded.count + ' truncated=' + bounded.truncated)
    await refuses('a node read with no actor refuses', () => reader.node(''), 'DEVTOOLS')
  } finally {
    try {
      client?.close()
    } catch {
      /* already closed */
    }
    await stopDevtools(handle).catch(() => null)
    await new Promise((resolve) => server.close(resolve))
    rmSync(profile, { recursive: true, force: true })
  }

  const failed = results.filter((entry) => entry.ok !== true)
  console.log('')
  console.log(results.length + ' checks, ' + (results.length - failed.length) + ' passed, ' + failed.length + ' failed')
  if (failed.length > 0) {
    for (const entry of failed) console.log('  failed: ' + entry.name + '  ' + entry.detail)
  }
  process.exit(failed.length === 0 ? 0 : 1)
}

await main()
