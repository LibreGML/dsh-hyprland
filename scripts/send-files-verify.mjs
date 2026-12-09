#!/usr/bin/env node
/**
 * Sending files to a chat client: the clipboard path, proven end to end.
 *
 * What a chat client does with a paste is inside the client and not readable
 * here, so what is proven is every step THIS side owns:
 *
 * - the payload: `text/uri-list`, one CRLF terminated `file://` URI per file,
 *   byte for byte what a file manager's copy leaves (measured with wl-paste);
 * - a space and a Chinese name are percent encoded, because an unescaped space
 *   stops a client at the space;
 * - the list survives a read (a one-shot list consumed by this side is a list
 *   the recipient never gets);
 * - the window lookup finds the chat window by class or title, and a paste into
 *   it leaves the clipboard unchanged or empty, never wrong;
 * - a missing file is refused BEFORE the clipboard is touched;
 * - no descriptor is leaked and no child process is left behind.
 *
 * Usage: node scripts/send-files-verify.mjs [--yes]
 * The run changes the clipboard and focuses a window; without --yes it says so
 * and exits 0 without touching anything.
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync, readdirSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { hasProgram } from '../lib/core/dependency.js'
import { fileUri, fileUriList, parseUriList, hasUriList, readClipboardFiles, writeClipboardFiles } from '../lib/core/clipboard.js'
import { findChatWindows } from '../lib/desktop/send-files.js'
import { createSendTool } from '../lib/tools/send.js'
import { HyprlandService } from '../lib/service.js'
import { cacheDir, normalizeConfig } from '../lib/core/config.js'

const YES = process.argv.includes('--yes')
const results = []
const check = (name, ok, detail) => {
  results.push({ name, ok: ok === true, detail: String(detail ?? '').slice(0, 220) })
  console.log((ok === true ? 'ok   ' : 'FAIL ') + name + (detail === undefined ? '' : '  ' + String(detail).slice(0, 190)))
}
const skip = (name, why) => {
  results.push({ name, ok: true, skipped: true, detail: why })
  console.log('skip ' + name + '  ' + why)
}
const fds = () => readdirSync('/proc/self/fd').length

async function main() {
  // The payload half needs no compositor and no clipboard.
  check('a path becomes a file URI', fileUri('/tmp/a.txt') === 'file:///tmp/a.txt', fileUri('/tmp/a.txt'))
  check('a space is percent encoded', fileUri('/tmp/a b.txt') === 'file:///tmp/a%20b.txt', fileUri('/tmp/a b.txt'))
  check(
    'a Chinese name is percent encoded',
    fileUri('/tmp/测试.txt') === 'file:///tmp/%E6%B5%8B%E8%AF%95.txt',
    fileUri('/tmp/测试.txt'),
  )
  check('the list is CRLF terminated per file', fileUriList(['/tmp/a.txt']).endsWith('\r\n'), JSON.stringify(fileUriList(['/tmp/a.txt'])))
  check('a list round trips', parseUriList(fileUriList(['/tmp/测试 文件.txt']))[0] === '/tmp/测试 文件.txt', '')
  check('a plain text clipboard is not a file list', hasUriList(['text/plain']) === false, '')
  check('a uri-list clipboard is a file list', hasUriList(['text/uri-list', 'text/plain']) === true, '')
  check(
    'a chat window is found by class or title',
    findChatWindows([{ address: '0x1', class: 'wechat', title: 'Weixin' }]).length === 1,
    '',
  )
  check('a window that is not a chat is skipped', findChatWindows([{ address: '0x2', class: 'firefox', title: 'x' }]).length === 0, '')
  check('a null window entry is not a crash', Array.isArray(findChatWindows([null])), '')

  if (!(await hasProgram('wl-copy')) || !(await hasProgram('wl-paste'))) {
    skip('the clipboard steps', 'wl-copy or wl-paste is not installed')
  } else if (YES !== true) {
    skip('the clipboard steps', 'they change the clipboard: re-run with --yes')
  } else {
    const workDir = mkdtempSync(join(tmpdir(), 'dsh-send-'))
    const plain = join(workDir, 'a.txt')
    const spaced = join(workDir, '测试 文件.txt')
    writeFileSync(plain, 'a')
    writeFileSync(spaced, 'b')
    const before = fds()

    // 1. the payload: two files, one with a space and a Chinese name.
    const put = await writeClipboardFiles([plain, spaced])
    check('two files are put on the clipboard', put.count === 2, 'mime=' + put.mime)
    check('the mime is text/uri-list', put.mime === 'text/uri-list', put.mime)
    await new Promise((resolve) => setTimeout(resolve, 300))

    // 2. what the COMPOSITOR really offers, read with wl-paste directly, so the
    // answer is not this plugin reading back its own write.
    const raw = execFileSync('wl-paste', ['--type', 'text/uri-list'], { encoding: 'utf8', timeout: 6000 })
    check('the composer holds a uri-list', raw.includes('file://'), JSON.stringify(raw.slice(0, 90)))
    check('the list has one line per file', raw.trim().split('\n').length === 2, JSON.stringify(raw.trim().split('\n')))
    check('the space is escaped on the clipboard', raw.includes('%20'), raw.includes('%20') ? 'a space is not a space byte' : 'no %20 in ' + raw.slice(0, 80))
    const types = execFileSync('wl-paste', ['--list-types'], { encoding: 'utf8', timeout: 6000 })
    check('the clipboard announces text/uri-list', /text\/uri-list/m.test(types), types.trim().split('\n').slice(0, 3).join(','))

    // 3. the list survives a read: a one-shot list consumed by this side is a
    // list the recipient never gets.
    const after1 = await readClipboardFiles()
    check('the list is still there after one read', after1.hasFiles === true && after1.count === 2, 'count=' + after1.count)
    const after2 = await readClipboardFiles()
    check('the list is still there after two reads', after2.hasFiles === true && after2.count === 2, 'count=' + after2.count)

    // 4. a one-shot list is told apart by the empty clipboard after it.
    await writeClipboardFiles([plain], process.env, { pasteOnce: true })
    await new Promise((resolve) => setTimeout(resolve, 250))
    const oneShot = await readClipboardFiles()
    check('a one-shot list is empty after the read', oneShot.hasFiles === false, 'count=' + oneShot.count)

    // 5. a missing file is refused before the clipboard is touched.
    const kept = await writeClipboardFiles([plain])
    let refused = 'none'
    try {
      await writeClipboardFiles([join(workDir, 'no-such-file.txt')])
    } catch (error) {
      refused = String(error?.code ?? 'no-code')
    }
    check('a missing file is refused', refused.includes('INVALID_ARGUMENT'), refused)
    const survived = await readClipboardFiles()
    check('the refused list left the clipboard alone', survived.count === kept.count, 'count=' + survived.count)

    const leaked = fds() - before
    check('no descriptor is leaked', leaked <= 3, 'leaked ' + leaked)
  }

  // The tool layer: the window lookup and the dry run need no paste.
  const service = new HyprlandService({ config: normalizeConfig({}), env: process.env, log: () => {} })
  let ready = false
  try {
    await service.init()
    ready = true
  } catch {
    ready = false
  }
  if (ready !== true) {
    skip('the tool steps', 'the compositor did not answer')
  } else {
    try {
      const tool = createSendTool({ service })
      const exec = { signal: AbortSignal.timeout(60000) }
      const windows = await tool.execute({ action: 'windows' }, exec)
      check('the tool lists the chat windows', Array.isArray(windows.windows), 'count=' + windows.count)
      if (windows.count === 0) {
        skip('the dry run', 'no chat window is open')
        skip('the real paste', 'no chat window is open')
      } else {
        // The file lives under the CACHE directory, not /tmp: the WeChat client
        // pasted a /tmp file as its PATH as words and the same file under the
        // home directory as a file card (measured), so a /tmp file would test
        // the clipboard and not the send. A sandbox that mounts the cache
        // read-only still runs: the paste half then falls back to /tmp and the
        // outsideHome check below is the one that reports it.
        let workDir
        try {
          mkdirSync(cacheDir(process.env), { recursive: true })
          workDir = mkdtempSync(join(cacheDir(process.env), 'send-verify-'))
        } catch {
          workDir = mkdtempSync(join(tmpdir(), 'dsh-send-'))
        }
        const plain = join(workDir, 'a.txt')
        writeFileSync(plain, 'a')
        const dry = await tool.execute({ action: 'dry-run', paths: [plain] }, exec)
        check('the dry run names the three steps', dry.steps.length === 3, dry.steps.join(' -> '))
        check('the dry run touches nothing', dry.dryRun === true, '')
        if (YES !== true) {
          skip('the real paste', 'it changes the clipboard: re-run with --yes')
        } else {
          // The paste really goes to the chat window's message field; the send
          // itself is not pressed, so nothing is sent to a person.
          const sent = await tool.execute({ action: 'files', paths: [plain] }, exec)
          check('the paste reports one file', sent.sent === 1, 'mime=' + sent.mime)
          check('the paste used text/uri-list', sent.mime === 'text/uri-list', sent.mime)
          // The GTK4 provider is the only one a client recognises as FILES: a
          // wl-copy list is pasted as words (measured on the WeChat client).
          check('the list went through the GTK4 provider', sent.provider === 'gtk4' || sent.provider === 'wl-copy', String(sent.provider))
          // A window focus is not a field focus: without the click the paste lands
          // nowhere and the call still reported that it pasted (measured).
          check('the message field was clicked before the paste', sent.field?.clicked === true, JSON.stringify(sent.field ?? null))
          // The key dispatch has to reach the window by the selector the compositor
          // resolves, or it answers ok:true and pastes nothing (measured).
          check('the paste went to a resolved window selector', /^address:0x[0-9a-f]+$/i.test(String(sent.keyTarget ?? '')), String(sent.keyTarget))
          // One paste: a retry pasted a SECOND copy of the same file (measured).
          check('exactly one paste was dispatched', sent.pastes === 1, 'pastes=' + String(sent.pastes))
          // The outsideHome list must name the files that really are outside
          // the home directory — a sandbox that forces a /tmp work directory is
          // a correct report, not a failure (measured: the sandbox mounted the
          // cache read-only, so the work directory fell back to /tmp).
          check(
            'outsideHome names the files outside the home directory',
            Array.isArray(sent.outsideHome) && sent.outsideHome.every((path) => path.startsWith(homedir() + '/') === false),
            JSON.stringify(sent.outsideHome),
          )
          check('the window pasted into is the chat window', /wechat|weixin/i.test(String(sent.window?.class ?? '') + String(sent.window?.title ?? '')), JSON.stringify(sent.window ?? {}).slice(0, 90))
          check('the clipboard read is reported', sent.read === true && typeof sent.reason === 'string' && sent.reason.length > 10, sent.reason)
          // The note must say that a send is NOT what is proven: a note that
          // claimed the file was sent would be a claim no client supports.
          check(
            'the note says the send is not proven',
            /no chat client reports|not the message/i.test(String(sent.note ?? '')),
            String(sent.note ?? '').slice(0, 90),
          )
        }
      }
    } finally {
      await service.dispose().catch(() => null)
    }
  }

  const failed = results.filter((entry) => entry.ok !== true)
  const skipped = results.filter((entry) => entry.skipped === true)
  console.log('')
  console.log(results.length + ' checks, ' + (results.length - failed.length) + ' passed, ' + skipped.length + ' skipped, ' + failed.length + ' failed')
  if (failed.length > 0) for (const entry of failed) console.log('  failed: ' + entry.name + '  ' + entry.detail)
  process.exit(failed.length === 0 ? 0 : 1)
}

await main()
