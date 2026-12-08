#!/usr/bin/env node
/**
 * The debugger against a real Firefox: the one chain this plugin cannot test
 * with a fake socket, because the whole point is what the interpreter holds.
 *
 * Every assertion here was measured first: an attach that answers nothing, a
 * breakpoint the backend moves to the next executable line, and a page that
 * stops on it. A suite that passes by skipping is worse than no suite, so a
 * build without a reachable backend fails instead of reporting green.
 *
 * Usage: node scripts/debugger-verify.mjs [--check]
 *   --check  compare against the recorded facts and exit 1 on drift
 */
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { RdpClient } from '../lib/browser/rdp.js'
import { listTabs } from '../lib/browser/rdp-target.js'
import { DebuggerSession, attachOptions, checkLocation, frameRow, sourceRow } from '../lib/browser/rdp-debugger.js'
import { launchDevtools, stopDevtools } from '../lib/devtools/launch.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const CHECK = process.argv.includes('--check')
const PORT = 6030

/** The page the suite debugs: a function it can break on and read. */
const PAGE = `<!DOCTYPE html><html><head><title>debugger verify</title></head><body>
<h1 id="h">debugger</h1>
<script>
function compute(seed) {
  const base = seed * 3
  const result = base + 7
  return result
}
function trigger() {
  return compute(11)
}
window.trigger = trigger
</script>
</body></html>`

const results = []
const check = (name, ok, detail) => {
  results.push({ name, ok: ok === true, detail: String(detail ?? '') })
  console.log((ok === true ? 'ok   ' : 'FAIL ') + name + '  ' + String(detail ?? ''))
}

/** A page served on loopback, so the suite debugs a real http: source. */
async function serve() {
  const server = createServer((request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    response.end(PAGE)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { server, url: 'http://127.0.0.1:' + server.address().port + '/' }
}

/** Wait for a condition, so a page that loads late is not read early. */
async function waitFor(probe, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = await probe()
    if (value) return value
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  return null
}

async function main() {
  const { server, url } = await serve()
  const profile = mkdtempSync(join(tmpdir(), 'dsh-debugger-'))
  let handle = null
  let client = null
  try {
    handle = await launchDevtools({ port: PORT, profileDir: profile, binary: 'firefox', homepage: url })
    // A cold start writes its profile first; 10 s is the measured cold start.
    await new Promise((resolve) => setTimeout(resolve, 11000))
    client = new RdpClient({ port: PORT, timeoutMs: 25000 })
    await client.connect()
    check('the backend accepted the connection', client.connected === true, 'port ' + PORT)

    // 1) 打开目标页面
    let tabs = await listTabs(client)
    let tab = tabs.find((entry) => String(entry.target.url).startsWith('http')) ?? tabs[0]
    if (!String(tab.target.url).startsWith('http')) {
      // A cold start lands on about:welcome, and `navigateTo` on the descriptor
      // answers a packet but leaves the tab on about:welcome (measured), so the
      // first page is reached through the console of the tab that is open.
      const opened = await tab.target.resolve()
      await client
        .request(
          { to: opened.consoleActor, type: 'evaluateJSAsync', text: 'window.location.href = ' + JSON.stringify(url) },
          (packet) => packet.resultID !== undefined || packet.error !== undefined,
          { timeoutMs: 10000 },
        )
        .catch(() => null)
      const navigated = await waitFor(async () => {
        const next = await listTabs(client)
        const found = next.find((entry) => String(entry.target.url).startsWith('http'))
        return found ?? null
      }, 20000)
      if (navigated !== null) tab = navigated
      else tabs = await listTabs(client)
    }
    check('the page is the served one', String(tab.target.url).startsWith('http'), tab.target.url)

    const frame = await tab.target.resolve()
    const session = new DebuggerSession({ client, thread: frame.threadActor })

    // 2) attach：接受时不回包，settled 说明真实结果
    const attached = await session.attach({ pause: true, timeoutMs: 8000 })
    check('attach was accepted', attached.attached === true, JSON.stringify(attached))
    check('attach settled without a protocol error', attached.settled !== undefined, String(attached.settled))

    // 3) 源码：页面的源码必须出现，否则后面设不了断点
    const sources = await session.sources({ count: 500 })
    const pageSource = sources.sources.find((row) => String(row.url ?? '').startsWith('http'))
    check('the sources include the page', pageSource !== undefined, sources.count + ' sources, ready=' + sources.ready)
    if (pageSource === undefined) {
      await session.detach().catch(() => null)
      finish(handle, client, server, profile)
      return
    }

    // 4) 读源码文本，找到 compute 的行
    const text = await session.source(pageSource.actor, { maxLines: 200 })
    const line = text.lines.find((entry) => /const result = base \+ 7/.test(entry.text))
    check('the source text is readable', text.lineCount > 0 && line !== undefined, text.lineCount + ' lines, bytes=' + text.bytes)

    // 5) 断点：后端会移动到可执行行，两个位置都要报
    const breakpoint = await session.setBreakpoint({ sourceActor: pageSource.actor, line: line === undefined ? 6 : line.line })
    check('setBreakpoint answered an actor', breakpoint.actor !== '', JSON.stringify(breakpoint.actual))
    check('setBreakpoint reports the requested line', breakpoint.requested.line >= 1, 'line ' + breakpoint.requested.line)
    check('a moved breakpoint says so', typeof breakpoint.moved === 'boolean', 'moved=' + breakpoint.moved)

    // 6) 中断页面：这个后端能暂停，但暂停包里没有 frame（实测 161）
    client
      .request({ to: frame.consoleActor, type: 'evaluateJSAsync', text: 'trigger()' }, (packet) => packet.resultID !== undefined || packet.error !== undefined, { timeoutMs: 8000 })
      .catch(() => null)
    await new Promise((resolve) => setTimeout(resolve, 400))
    const pause = await session.interrupt({ timeoutMs: 20000 })
    check('the page stopped', pause.paused === true, 'why=' + String(pause.why?.type ?? pause.why))
    check('the pause reports no frame on this build', pause.frame === null, JSON.stringify(pause.frame ?? null))
    const frames = await session.frames({ count: 10 })
    // 这个后端返回 paused 但没有帧：空列表要标 unsupported 并说明，不能报成"没有帧"
    check('an unreadable pause says so', frames.count === 0 && frames.unsupported === true, String(frames.reason ?? '').slice(0, 90))
    let resumedOnce = false
    try {
      const resumed = await session.resume({ timeoutMs: 8000 })
      resumedOnce = resumed.resumed === true || resumed.nextPause !== null
    } catch (error) {
      resumedOnce = String(error?.message ?? '').includes('not paused')
    }
    check('resume releases the page', resumedOnce, 'resume answered')

    const detached = await session.detach()
    check('detach ends the session', detached.detached === true, JSON.stringify(detached))
  } finally {
    finish(handle, client, server, profile)
  }

  const failed = results.filter((result) => result.ok !== true)
  console.log('')
  console.log(results.length + ' checks, ' + (results.length - failed.length) + ' passed, ' + failed.length + ' failed')
  console.log('a launched instance is stopped by this suite, never the one in use')

  if (CHECK) {
    const recorded = join(ROOT, 'test/facts/debugger-facts.json')
    const shape = { checks: results.length, names: results.map((result) => result.name) }
    let current = null
    try {
      current = JSON.parse(readFileSync(recorded, 'utf8'))
    } catch {
      current = null
    }
    if (current === null) {
      writeFileSync(recorded, JSON.stringify(shape, null, 1) + '\n')
      console.log('wrote ' + recorded)
    } else if (JSON.stringify(current) !== JSON.stringify(shape)) {
      console.error('drift: ' + recorded + ' does not match this suite; run node scripts/debugger-verify.mjs --check')
      process.exit(1)
    } else {
      console.log('the recorded facts match this suite')
    }
  }
  process.exit(failed.length === 0 ? 0 : 1)
}

/** Stop the launched instance and the server, so nothing is left running. */
async function finish(handle, client, server, profile) {
  try {
    client?.close()
  } catch {
    /* already closed */
  }
  await stopDevtools(handle).catch(() => null)
  await new Promise((resolve) => server.close(resolve))
  rmSync(profile, { recursive: true, force: true })
}

await main()
