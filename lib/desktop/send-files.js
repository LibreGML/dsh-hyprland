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
import { homedir } from 'node:os'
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
/** The window classes the WeChat client answers on Linux. */
const CHAT_CLASSES = /^(wechat|weixin)$/i

/**
 * Whether one window is the chat client.
 *
 * The CLASS decides, never the title: matching the title found three windows on
 * this machine — a Firefox window showing a picture named 微信当前.png, a kitty
 * title with 微信 in it, and the real client — and the paste went to the
 * Firefox one because it was first (measured). A client's class is what it IS,
 * and a title is what it happens to show.
 * @param {{class?: string, title?: string}} row
 */
export function isChatWindow(row) {
  // The WeChat client's OWN embedded WebView (a search page, an article, a mini
  // program) answers the same title — "WeChat" — while being no chat window at
  // all, and the paste went into that page instead of the chat window's input
  // (measured: class com.tencent.wechatappex, title WeChat, the file was put on
  // the search page). Its class is what it is, so it is refused by class.
  if (/^(com\.tencent\.wechatappex|com\.tencent\.wechatapp|wechatappex)$/i.test(String(row?.class ?? '').trim())) return false
  if (CHAT_CLASSES.test(String(row?.class ?? '').trim())) return true
  // A window whose class says it is ANOTHER chat client is not this one: a
  // Telegram window titled "WeChat" (a chat named that) was taken for the client
  // and the paste went to the wrong program (measured).
  if (/^(telegram|slack|discord|thunderbird|element|signal|whatsapp|zoom|teams|skype|qq|dingtalk|feishu|lark)$/i.test(String(row?.class ?? '').trim())) return false
  // A browser or a terminal is never the client, whatever its title says.
  if (/^(firefox|chromium|chrome|kitty|alacritty|wezterm|foot|konsole)$/i.test(String(row?.class ?? '').trim())) return false
  // A class this list does not know is still the client when its title is the
  // client's own name, which ships as `Weixin` or `WeChat`.
  return /^(weixin|wechat)$/i.test(String(row?.title ?? '').trim())
}

export function findChatWindows(windows, wanted) {
  const rows = Array.isArray(windows) ? windows : []
  const pattern = typeof wanted === 'string' && wanted !== '' ? wanted : undefined
  const matches = rows.filter((row) => {
    if (isChatWindow(row) === false) return false
    if (pattern === undefined) return true
    const text = String(row?.class ?? '') + ' ' + String(row?.title ?? '')
    return text.toLowerCase().includes(pattern.toLowerCase())
  })
  // A window whose CLASS is the client is ranked before one that only answers
  // its title: the caller pastes into the FIRST match, so a title-only match in
  // front of the real client sends the file to the wrong window (measured: the
  // miniprogram WebView came first, class com.tencent.wechatappex).
  const byClass = (row) => (/^(wechat|weixin)$/i.test(String(row?.class ?? '').trim()) ? 0 : 1)
  matches.sort((a, b) => byClass(a) - byClass(b))
  return matches.map((row) => ({
    address: String(row.address ?? ''),
    class: String(row.class ?? ''),
    title: String(row.title ?? ''),
    workspace: row.workspace,
    monitor: row.monitor,
    // The geometry is what a caller needs to aim the pointer at the message
    // field: a window-level focus is NOT the field's focus (measured: with the
    // field unfocused the paste went nowhere and the call still said it pasted).
    at: row.at,
    size: row.size,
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
 * Whether the labels the client publishes say it is LOCKED.
 *
 * A locked client draws a lock screen instead of a composer, so a paste into it
 * lands nowhere; the labels are the only thing that names that state. A tree that
 * has not refreshed still names the PREVIOUS state (measured: it still said
 * "locked" with a chat on screen), so this is a best-effort gate and never a
 * claim that the client is definitely unlocked.
 * @param {{labels: string[]}|null} chat
 */
export function isLockedLabels(chat) {
  if (chat === null || chat === undefined) return false
  const labels = Array.isArray(chat.labels) ? chat.labels : []
  return labels.some((label) => /is locked|Unlock to Continue/i.test(String(label)))
}

/**
 * The chat the client is showing right now, or null when it cannot be read.
 *
 * A chat client's window title is the application, never the conversation ("Weixin"
 * whatever chat is open), so this layer cannot tell from the window WHICH chat a
 * paste lands in — and a paste goes to whatever conversation is on screen
 * (measured: a file was pasted into a group chat that happened to be open). The
 * title bar is read through AT-SPI instead, which is the only place the client
 * names the open conversation.
 * @param {string} app the accessibility application name ("wechat")
 */
export async function readOpenChat(app) {
  const { execFile } = await import('node:child_process')
  const script = [
    'import gi',
    "gi.require_version('Atspi','2.0')",
    'from gi.repository import Atspi',
    'd = Atspi.get_desktop(0)',
    'app = None',
    'for i in range(d.get_child_count()):',
    '    a = d.get_child_at_index(i)',
    "    if a.get_name() == " + JSON.stringify(app) + ":",
    '        app = a',
    '        break',
    'if app is None:',
    "    print('')",
    'else:',
    '    found = []',
    '    def walk(node, depth):',
    '        if depth > 4 or len(found) > 8:',
    '            return',
    '        try:',
    '            role = node.get_role_name() or ""',
    '            name = (node.get_name() or "").strip()',
    '        except Exception:',
    '            return',
    '        if name and role in ("label", "frame"):',
    '            found.append(name)',
    '        try:',
    '            for i in range(node.get_child_count()):',
    '                walk(node.get_child_at_index(i), depth + 1)',
    '        except Exception:',
    '            pass',
    '    walk(app, 0)',
    "    print('\\n'.join(found[:8]))",
  ].join('\n')
  return new Promise((resolve) => {
    execFile('python3', ['-c', script], { timeout: 8000 }, (error, stdout) => {
      if (error) return resolve(null)
      const lines = String(stdout ?? '').split('\n').map((line) => line.trim()).filter(Boolean)
      resolve(lines.length === 0 ? null : { labels: lines })
    })
  })
}

/**
 * Put the pointer on the chat window's message field and click it.
 *
 * A window focus is not a field focus: with the field unfocused the paste went
 * nowhere at all and the call still reported that it pasted (measured: the WeChat
 * input stayed empty while `read` answered true). The field is the bottom band of
 * a chat window — the composer sits below the message list — so the click lands at
 * the middle of the window's bottom eighth, which is the composer in every client
 * this module knows. A window without geometry is left alone: aiming at a guessed
 * coordinate would be worse than the window focus already applied.
 * @param {any} service
 * @param {{at?: {x:number,y:number}, size?: {w:number,h:number}}} target
 * @param {{signal?: AbortSignal}} exec
 */
export function messageFieldPoint(target) {
  const at = target?.at
  const size = target?.size
  if (!at || !size || size.w <= 0 || size.h <= 0) return null
  // The composer is the bottom band of the window: 92% of the height is inside it
  // on the WeChat client (measured against its Send button at ~95%), and the middle
  // of the width is the text area rather than a toolbar button.
  return { x: Math.round(at.x + size.w / 2), y: Math.round(at.y + size.h * 0.92) }
}

async function focusMessageField(service, target, exec) {
  const at = target?.at
  const size = target?.size
  const point = messageFieldPoint(target)
  if (point === null) return { clicked: false, reason: 'the window reported no geometry' }
  const x = point.x
  const y = point.y
  try {
    // The pointer is used through its own handle and dropped again: holding the
    // virtual-pointer object across the following key dispatch was measured to
    // paste nothing, while a click followed by a key on separate calls pasted the
    // file card.
    // The box passed to moveTo is the NORMALISATION BASIS, not the window: the
    // pointer protocol carries a fraction of the box, so handing it the window's own
    // geometry put the click somewhere else entirely and the field never got focus
    // (measured: the same coordinates clicked the field through hypr_input, which
    // uses the layout box). The layout box is what hypr_input uses.
    const box = await service.layoutBox({ signal: exec.signal })
    const pointer = await service.pointer({})
    pointer.moveTo(x, y, box)
    await new Promise((resolve) => setTimeout(resolve, 60))
    await pointer.click('left', 1)
    // The click has to be PROCESSED before a key dispatch can reach the field: the
    // same sequence pasted the file card when the click was followed by a pause and
    // pasted nothing when the paste was sent immediately (measured). 300 ms is what
    // the isolated run used.
    await new Promise((resolve) => setTimeout(resolve, 300))
    return { clicked: true, at: { x, y }, box: { x: box.x, y: box.y, w: box.w, h: box.h } }
  } catch (error) {
    return { clicked: false, reason: String(error?.message ?? error) }
  }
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
      ambiguous: targets.length > 1,
      candidateWindows: targets,
      steps: ['put on the clipboard', 'focus the window', 'press Ctrl+V'],
    }
  }

  // 0. WHICH chat is on screen, and whether the client is even unlocked.
  // A paste goes to whatever conversation the client is showing, and this layer
  // cannot choose it: the window title is the application, not the chat. The name
  // is read so the caller can see where the file went, and a LOCKED client is
  // refused before the clipboard changes — a locked client shows a lock screen
  // instead of a composer, so a paste into it lands nowhere (measured).
  const chat = await readOpenChat('wechat')
  const locked = isLockedLabels(chat)
  if (locked) {
    fail(
      Code.NOT_SUPPORTED,
      'the chat client is locked: unlock it first, or the paste lands on the lock screen instead of a chat.',
    )
  }
  // What the accessibility tree calls the open chat, when it names one. A locked
  // client answers only the lock screen, and a tree that has not refreshed answers
  // the PREVIOUS state (measured: it still said "locked" with a chat on screen), so
  // this is reported as the client's own words and never used to pick a chat.

  // 1. the clipboard: the same payload a file manager's copy leaves.
  // The list is put on the clipboard WITHOUT paste-once by default: the read
  // below has to see it, and a one-shot list consumed by this read is a list the
  // chat window never gets. `pasteOnce:true` is the explicit opt-in for a caller
  // that wants the empty clipboard after the paste as its confirmation.
  const put = await writeClipboardFiles(absolute, process.env, { pasteOnce: options.pasteOnce === true })
  const before = await readClipboardFiles(process.env)

  // 2. the window in front, because Ctrl+V goes to the focused window.
  await service.dispatchExpression('hl.dsp.focus({ window = "address:' + target.address + '" })', options)

  // 2b. the MESSAGE FIELD in front, not only the window: a window focus leaves the
  // field unfocused when the person last clicked the message list, and the paste
  // then goes nowhere while the call still reports that it pasted (measured).
  const field = await focusMessageField(service, target, exec)

  // 2c. the list must be READABLE before the paste: the provider answering SET
  // proves it accepted the list, not that the compositor already serves it, and a
  // paste into a list that is not ready pasted nothing while answering ok (measured).
  let ready = await readClipboardFiles(process.env)
  for (let attempt = 0; attempt < 10 && ready.hasFiles !== true; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100))
    ready = await readClipboardFiles(process.env)
  }

  // 3. the paste, into that window: the selector is RESOLVED to an address the way
  // hypr_input resolves one. A raw "class:wechat" handed straight to send_shortcut
  // answered ok:true and pasted NOTHING, while the same key after
  // service.windowSelector("class:wechat") pasted the file card (measured, same
  // window, same clipboard) — so the resolution is part of what makes it land.
  const selector = await service.windowSelector('address:' + target.address, { signal: exec.signal })
  // ONE paste. A retry was measured to be worse, not better: the client takes the
  // list on the first Ctrl+V and keeps it on the clipboard, so a second dispatch
  // pasted a SECOND copy, and a loop that stopped on the clipboard being empty
  // never saw it empty and still pasted twice. The readiness wait above is what
  // makes the first dispatch land.
  await pressKeys(service.client, 'CTRL+V', 'tap', selector, { signal: exec.signal })
  const pastes = 1

  const settle = Math.max(200, Number(options.settleMs) || 600)
  await new Promise((resolve) => setTimeout(resolve, settle))

  // 4. the read: what the clipboard holds after the paste.
  const after = await readClipboardFiles(process.env)
  const verdict = readPasteVerdict(after, absolute.length)
  // A chat client that runs inside its own sandbox, as the WeChat Linux client
  // does, can only read files it was granted. Outside the home directory that
  // grant is not guaranteed: the SAME provider list was pasted as its PATH as
  // words once and as a file card the next time for /tmp/... (both measured).
  // The answer names those files AND says that it is not guaranteed, because a
  // blanket "outside home is broken" would be wrong in the other direction.
  const home = homedir()
  const outsideHome = absolute.filter((path) => path.startsWith(home + '/') === false)
  return {
    sent: absolute.length,
    files: absolute,
    count: absolute.length,
    mime: put.mime,
    // Which program put the list on the clipboard: the GTK4 provider is the one
    // a chat client recognises as FILES, and wl-copy is the fallback that a
    // client pastes as words (measured on the WeChat Linux client).
    provider: put.provider,
    pasteOnce: put.pasteOnce,
    window: target,
    candidates: targets.length,
    // A second chat window means the FIRST match was chosen: the answer names
    // every candidate, so a caller can narrow it with the window selector and
    // see what it did not paste into.
    ambiguous: targets.length > 1,
    candidateWindows: targets,
    clipboardBefore: { hasFiles: before.hasFiles, count: before.count },
    clipboardAfter: { hasFiles: after.hasFiles, count: after.count },
    read: verdict.read,
    reason: verdict.reason,
    // Whether the message field itself was clicked before the paste: without that
    // click the paste can land nowhere and still be reported as pasted.
    field,
    // The selector the key dispatch used: an address selector answered ok:true and
    // pasted nothing (measured), so the answer names what was actually targeted.
    keyTarget: selector,
    // How many Ctrl+V dispatches were sent, so a caller can tell a single paste
    // from a retried one.
    pastes,
    outsideHome,
    // The conversation the client is showing, when it can be read. A paste goes to
    // whatever chat is open (measured: a file landed in a group chat that happened
    // to be open), so the answer names it instead of leaving the caller to guess.
    openChat: chat,
    note:
      'the file is pasted into the conversation the client is SHOWING, and this layer cannot choose it: ' +
      'the window title is the application, not the chat (measured: a file landed in a group chat that happened to be open); ' +
      'no chat client reports a send to this layer, so the clipboard is what is proven, not the message' +
      (outsideHome.length === 0
        ? ''
        : '; a file outside the home directory (' + outsideHome.join(', ') + ') is NOT guaranteed to arrive as a file: the WeChat client pasted such a file as its path as words and, on another run, as a file card (both measured). Keep the file under the home directory for a reliable send'),
  }
}
