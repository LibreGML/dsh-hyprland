/**
 * Sending files to a chat client, the way a person does it by hand.
 *
 * The path is the one a human takes: copy the file in a file manager (which
 * leaves `text/uri-list` on the clipboard), then press Ctrl+V in the chat window.
 * A chat client does not accept a path typed into the field as text — that sends
 * the path AS a message — so the clipboard has to carry a URI list.
 *
 * Measured on this machine: `wl-copy --type text/uri-list` puts a list on the
 * clipboard that reads back byte for byte (`/tmp/测试 文件.txt` included), and a
 * space that is not percent-encoded stops a client at the space.
 *
 * The three steps are separate because each can fail on its own, and each names
 * what it did:
 *   1. put     — the file list on the clipboard (`writeClipboardFiles`)
 *   2. focus   — the chat window in front
 *   3. paste   — Ctrl+V into that window (`pressKeys`)
 * @module dsh-hyprland/desktop/send-files
 */
import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { Code, HyprlandError } from '../core/errors.js'
import { writeClipboardFiles, readClipboardFiles } from '../core/clipboard.js'
import { pressKeys } from '../hypr/text.js'

/** fail() with a message, the way every module in this plugin reports. */
function fail(code, message) {
  throw new HyprlandError(code, message)
}

/**
 * The chat windows that are open, by class or title.
 *
 * A class is what a window is, a title is what it says: WeChat's Linux client
 * answers class `wechat` (or `weixin`) and a title that carries the chat name, so
 * both are searched and the reason is reported when neither matches.
 * @param {Array<{address:string, class:string, title:string, workspace:string|number, monitor:string}>} windows
 * @param {string|undefined} wanted
 */
export function findChatWindows(windows, wanted) {
  const rows = Array.isArray(windows) ? windows : []
  const pattern = typeof wanted === 'string' && wanted !== '' ? wanted : undefined
  const matches = rows.filter((row) => {
    const text = String(row?.class ?? '') + ' ' + String(row?.title ?? '')
    // WeChat ships as `wechat`, `weixin` and a Linux port that names the
    // Chinese client `wechat`; all three are the same client to a caller.
    if (/wechat|weixin|微信/i.test(text) === false) return false
    if (pattern === undefined) return true
    return text.toLowerCase().includes(pattern.toLowerCase())
  })
  return matches.map((row) => ({
    address: String(row.address ?? ''),
    class: String(row.class ?? ''),
    title: String(row.title ?? ''),
    workspace: row.workspace,
    monitor: row.monitor,
  }))
}

/**
 * How a clipboard read answers after a paste.
 *
 * A paste from a client that reads the selection leaves the clipboard empty when
 * it was written with `--paste-once`, and a client that ignored the paste leaves
 * the list in place. Neither is a proof on its own — a client may keep its own
 * copy — so the answer names what was seen and never claims the file was sent.
 * @param {{ hasFiles: boolean, count: number, files: string[] }} after
 * @param {number} wanted
 */
export function readPasteVerdict(after, wanted) {
  if (after.hasFiles === true && after.count === wanted) {
    return { read: true, reason: 'the list is still on the clipboard, so this read cannot tell whether the client took it' }
  }
  if (after.hasFiles === false) {
    return { read: true, reason: 'the clipboard is empty after the paste, which is what a one-shot selection leaves' }
  }
  return { read: true, reason: 'the clipboard holds ' + after.count + ' file(s) instead of ' + wanted }
}

/**
 * Send files to a chat client: clipboard, focus, paste.
 *
 * Every file is checked BEFORE the clipboard is touched, the window is looked up
 * before the paste, and the clipboard is read back afterwards. A caller that wants
 * a confirmation asks for it: the read says what it saw and never claims the
 * message was sent, because no client reports that to this layer.
 * @param {{
 *   service: any,
 *   paths: string[],
 *   window?: string,
 *   pasteOnce?: boolean,
 *   settleMs?: number,
 *   dryRun?: boolean,
 * }} options
 * @param {{ signal?: AbortSignal }} exec
 */
export async function sendFiles(options, exec = {}) {
  const service = options.service
  const list = (Array.isArray(options.paths) ? options.paths : [options.paths]).filter((path) => typeof path === 'string' && path !== '')
  if (list.length === 0) {
    fail(Code.INVALID_ARGUMENT, 'send-files needs at least one path.')
  }
  const absolute = []
  const missing = []
  for (const path of list) {
    const full = path.startsWith('/') ? path : join(process.cwd(), path)
    if (existsSync(full) === false) missing.push(full)
    else absolute.push(full)
  }
  // A missing file is refused before the clipboard changes, so a caller does not
  // paste a list that silently lost one of its files.
  if (missing.length > 0) {
    fail(Code.INVALID_ARGUMENT, 'there is no file at ' + missing.join(', ') + '.')
  }

  const windows = await service.windows()
  const targets = findChatWindows(windows, options.window)
  if (targets.length === 0) {
    const seen = windows.map((row) => String(row.class ?? '')).filter(Boolean).slice(0, 12)
    fail(
      Code.NOT_SUPPORTED,
      'no chat window is open' + (options.window === undefined ? '' : ' for ' + JSON.stringify(options.window)) +
        '. Open windows: ' + (seen.length === 0 ? '(none)' : seen.join(', ')) + '. Open the chat and try again.',
    )
  }
  const target = targets[0]

  if (options.dryRun === true) {
    return {
      dryRun: true,
      files: absolute,
      count: absolute.length,
      window: target,
      candidates: targets.length,
      steps: ['put on the clipboard', 'focus the window', 'press Ctrl+V'],
    }
  }

  // 1. the clipboard: the same payload a file manager's copy leaves.
  // The list is put on the clipboard WITHOUT paste-once by default: the read
  // below has to see it, and a one-shot list consumed by this read is a list the
  // chat window never gets. `pasteOnce:true` is the explicit opt-in for a caller
  // that wants the empty clipboard after the paste as its confirmation.
  const put = await writeClipboardFiles(absolute, process.env, { pasteOnce: options.pasteOnce === true })
  const before = await readClipboardFiles(process.env)

  // 2. the window in front, because Ctrl+V goes to the focused window.
  await service.dispatchExpression('hl.dsp.focus({ window = "address:' + target.address + '" })', options)

  // 3. the paste, into that window by address: the focus is not trusted to be
  // still be there after a dispatch that can race a window manager.
  await pressKeys(service.client, 'CTRL+V', 'tap', 'address:' + target.address, { signal: exec.signal })

  const settle = Math.max(200, Number(options.settleMs) || 600)
  await new Promise((resolve) => setTimeout(resolve, settle))

  // 4. the read: what the clipboard holds after the paste.
  const after = await readClipboardFiles(process.env)
  const verdict = readPasteVerdict(after, absolute.length)
  return {
    sent: absolute.length,
    files: absolute,
    count: absolute.length,
    mime: put.mime,
    pasteOnce: put.pasteOnce,
    window: target,
    candidates: targets.length,
    clipboardBefore: { hasFiles: before.hasFiles, count: before.count },
    clipboardAfter: { hasFiles: after.hasFiles, count: after.count },
    read: verdict.read,
    reason: verdict.reason,
    note: 'no chat client reports a send to this layer: the clipboard is what is proven, not the message',
  }
}
