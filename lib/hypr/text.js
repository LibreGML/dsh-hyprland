/**
 * Keyboard input: key combinations, ASCII typing and clipboard paste.
 *
 * Hyprland's send_shortcut()/send_key_state() dispatchers inject real key
 * events through the seat, so they reach whatever window has keyboard focus.
 * Typing is done character by character; anything outside ASCII falls back to
 * a clipboard paste because the platform virtual-keyboard protocol would need
 * a file descriptor this process cannot pass.
 * @module dsh-hyprland/hypr/text
 */
import { spawn } from 'node:child_process'
import { luaValue, runLua } from './lua.js'
import { Code, fail } from '../core/errors.js'
import { dependencyMessage } from '../core/dependency.js'

/** Modifier tokens accepted by Hyprland's bind parser. */
const MODIFIERS = new Set([
  'SHIFT', 'CAPS', 'CTRL', 'CONTROL', 'ALT', 'MOD1', 'MOD2', 'MOD3', 'MOD4', 'MOD5',
  'SUPER', 'WIN', 'LOGO', 'META',
])

/**
 * ASCII character to [key name, needs shift].
 *
 * Hyprland send_shortcut() resolves a *key* name from the keymap, not a
 * keysym: a shifted character is its physical key plus SHIFT. Sending the
 * keysym name of a level-two character (colon) fails with key not found.
 */
const CHARS = new Map([
  [' ', ['space', false]],
  ['!', ['1', true]],
  ['"', ['apostrophe', true]],
  ['#', ['3', true]],
  ['$', ['4', true]],
  ['%', ['5', true]],
  ['&', ['7', true]],
  ["'", ['apostrophe', false]],
  ['(', ['9', true]],
  [')', ['0', true]],
  ['*', ['8', true]],
  ['+', ['equal', true]],
  [',', ['comma', false]],
  ['-', ['minus', false]],
  ['.', ['period', false]],
  ['/', ['slash', false]],
  [':', ['semicolon', true]],
  [';', ['semicolon', false]],
  ['<', ['comma', true]],
  ['=', ['equal', false]],
  ['>', ['period', true]],
  ['?', ['slash', true]],
  ['@', ['2', true]],
  ['[', ['bracketleft', false]],
  [']', ['bracketright', false]],
  ['^', ['6', true]],
  ['_', ['minus', true]],
  ['{', ['bracketleft', true]],
  ['|', ['backslash', true]],
  ['\\', ['backslash', false]],
  ['}', ['bracketright', true]],
  ['~', ['grave', true]],
])

/** Characters that map to a named key instead of a printable keysym. */
const CONTROLS = new Map([
  ['\n', ['Return', false]],
  ['\r', ['Return', false]],
  ['\t', ['Tab', false]],
  ['\b', ['BackSpace', false]],
  ['\u007f', ['Delete', false]],
  ['\u001b', ['Escape', false]],
])

/** Terminals that paste with Ctrl+Shift+V instead of Ctrl+V. */
const TERMINAL_CLASSES = new Set([
  'kitty', 'foot', 'alacritty', 'wezterm', 'ghostty', 'org.wezfurlong.wezterm',
  'com.mitchellh.ghostty', 'xterm', 'Alacritty', 'Kitty', 'konsole', 'org.kde.konsole',
])

/** Parse "SUPER+SHIFT+Q" or ["CTRL", "c"] into a dispatcher payload. */
export function parseKeyCombo(keys) {
  const tokens = Array.isArray(keys)
    ? keys.map((token) => String(token).trim()).filter(Boolean)
    : String(keys)
        .split('+')
        .map((token) => token.trim())
        .filter(Boolean)
  if (tokens.length === 0) fail(Code.INVALID_ARGUMENT, 'keys must name at least one key.')
  const key = tokens[tokens.length - 1]
  const modifiers = tokens.slice(0, -1).map((token) => token.toUpperCase())
  for (const modifier of modifiers) {
    if (!MODIFIERS.has(modifier)) {
      fail(Code.INVALID_ARGUMENT, 'Unknown modifier "' + modifier + '". Use SUPER, SHIFT, CTRL, ALT, MOD1..MOD5.')
    }
  }
  if (MODIFIERS.has(key.toUpperCase())) {
    // A pure modifier is how a window drag holds SUPER while the pointer
    // moves: send_key_state takes it with an empty key, and refusing it here
    // made hypr_input reject the modifiers:["SUPER"] its own help documents.
    return { mods: [...modifiers, key.toUpperCase()].join('+'), key: '' }
  }
  if (key === '') fail(Code.INVALID_ARGUMENT, 'keys must name at least one key or modifier.')
  return { mods: modifiers.join('+'), key }
}

/** Convert one character into one dispatcher payload, or null when unsupported. */
export function characterPayload(ch) {
  if (ch === String.fromCharCode(96)) return { mods: '', key: 'grave' }
  const control = CONTROLS.get(ch)
  if (control) return { mods: '', key: control[0] }
  if (ch >= 'a' && ch <= 'z') return { mods: '', key: ch }
  if (ch >= 'A' && ch <= 'Z') return { mods: 'SHIFT', key: ch.toLowerCase() }
  if (ch >= '0' && ch <= '9') return { mods: '', key: ch }
  const entry = CHARS.get(ch)
  if (!entry) return null
  return { mods: entry[1] ? 'SHIFT' : '', key: entry[0] }
}

/** Encode one string into dispatcher payloads; returns null when non-ASCII. */
export function encodeText(text) {
  const payloads = []
  for (const ch of String(text)) {
    const payload = characterPayload(ch)
    if (!payload) return null
    payloads.push(payload)
  }
  return payloads
}

async function dispatchAndReport(client, expression, options) {
  const wrapper =
    'local __ok, __res = pcall(function() return hl.dispatch(' +
    expression +
    ') end)\n' +
    'if not __ok then return { ok = false, error = tostring(__res) } end\n' +
    'if __res == nil then return { ok = false, error = "dispatch returned nil" } end\n' +
    'return { ok = __res.ok == true, error = __res.error, code = __res.code, level = __res.level }'
  const result = await runLua(client, wrapper, options)
  if (!result.ok) return { ok: false, error: result.error }
  return result.value
}

/** Send one key combination to the focused window (or an explicit selector). */
export async function pressKeys(client, keys, mode = 'tap', window, options = {}) {
  const combo = parseKeyCombo(keys)
  if (mode === 'down' || mode === 'up') {
    const payload = { mods: combo.mods, key: combo.key, state: mode }
    if (window !== undefined) payload.window = window
    return dispatchAndReport(client, 'hl.dsp.send_key_state(' + luaValue(payload) + ')', options)
  }
  const payload = { mods: combo.mods, key: combo.key }
  if (window !== undefined) payload.window = window
  return dispatchAndReport(client, 'hl.dsp.send_shortcut(' + luaValue(payload) + ')', options)
}

/**
 * Type ASCII text through send_shortcut dispatches.
 *
 * A key this keymap cannot resolve stops the batch, so a failure is retried
 * from the character it stopped on (the earlier ones were already typed, and
 * repeating them duplicated them in the field) and the exact character is
 * reported, so the caller can fall back to a clipboard paste.
 */
export async function typeAscii(client, text, { window } = {}, options = {}) {
  const payloads = encodeText(text)
  if (payloads === null) fail(Code.INVALID_ARGUMENT, 'typeAscii received non-ASCII text.')
  const rows = (values) => values.map((payload) => (window !== undefined ? { ...payload, window } : payload))
  const send = (values) => {
    const code =
      'local __seq = ' +
      luaValue(rows(values)) +
      '\n' +
      'local __typed = 0\n' +
      'for __i = 1, #__seq do\n' +
      '  local __r = hl.dispatch(hl.dsp.send_shortcut(__seq[__i]))\n' +
      '  if __r == nil or __r.ok ~= true then return { typed = __typed, error = __r and __r.error or "dispatch failed" } end\n' +
      '  __typed = __typed + 1\n' +
      'end\n' +
      'return { typed = __typed }'
    return runLua(client, code, options)
  }
  const batchSize = 32
  let typed = 0
  for (let offset = 0; offset < payloads.length; offset += batchSize) {
    const batch = payloads.slice(offset, offset + batchSize)
    const result = await send(batch)
    if (!result.ok) return { ok: false, typed, error: result.error }
    typed += Number(result.value?.typed) || 0
    if (result.value?.error) {
      if (batch.length > 1) {
        const already = Number(result.value?.typed) || 0
        for (let index = already; index < batch.length; index += 1) {
          const single = await send([batch[index]])
          if (!single.ok || single.value?.error) {
            return {
              ok: false,
              typed,
              error: single.value?.error ?? single.error ?? 'key not found',
              failedAt: offset + index,
              character: String(text)[offset + index] ?? null,
            }
          }
          typed += 1
        }
        continue
      }
      return { ok: false, typed, error: result.value.error, code: result.value.code }
    }
  }
  return { ok: true, typed }
}

/** Environment used when spawning Wayland clipboard helpers. */
export function waylandEnv(env) {
  const out = { ...env }
  delete out.HYPRLAND_INSTANCE_SIGNATURE
  return out
}

function runProcess(command, args, { input, timeoutMs = 10000, env = process.env } = {}) {
  return new Promise((resolve) => {
    let child
    try {
      child = spawn(command, args, { env, stdio: ['pipe', 'pipe', 'pipe'] })
    } catch (error) {
      resolve({ ok: false, code: null, stdout: '', stderr: String(error?.message ?? error) })
      return
    }
    const stdout = []
    const stderr = []
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      child.kill('SIGKILL')
      resolve({ ok: false, code: null, stdout: '', stderr: 'timeout' })
    }, timeoutMs)
    child.stdout.on('data', (chunk) => stdout.push(chunk))
    child.stderr.on('data', (chunk) => stderr.push(chunk))
    child.on('error', (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ ok: false, code: null, stdout: '', stderr: String(error?.message ?? error) })
    })
    child.on('close', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({
        ok: code === 0,
        code,
        stdout: Buffer.concat(stdout).toString('utf8'),
        stderr: Buffer.concat(stderr).toString('utf8'),
      })
    })
    if (input !== undefined) child.stdin.end(input)
    else child.stdin.end()
  })
}

/** Read the current text clipboard, or null when it holds no text. */
export async function readClipboard(env = process.env, primary = false, timeoutMs = 4000) {
  // No --type: the default text/plain target is what wl-copy publishes and what
  // every other Wayland client expects.
  const args = ['--no-newline']
  if (primary) args.push('--primary')
  const result = await runProcess('wl-paste', args, { env, timeoutMs })
  if (!result.ok) {
    // A missing wl-paste is not an empty clipboard: returning null reported
    // "the clipboard is empty" when nothing could read it at all. The caller
    // gets the actionable message instead, and the tool reports it.
    const missing = /ENOENT|not found|No such file/i.test(result.stderr ?? '')
    if (missing) fail(Code.NOT_SUPPORTED, dependencyMessage('wl-paste'))
    return null
  }
  return result.stdout
}

/** Write text into the clipboard. */
export async function writeClipboard(text, env = process.env, timeoutMs = 4000, primary = false) {
  // A literal --type would publish a non-standard target other clients cannot read.
  const args = primary ? ['--primary'] : []
  const result = await runProcess('wl-copy', args, { input: text, env, timeoutMs })
  if (!result.ok) return result
  // wl-copy forks to keep the selection alive; give the compositor a moment to
  // publish it so an immediate wl-paste sees the new contents.
  await new Promise((resolve) => setTimeout(resolve, 120))
  return result
}

/** Paste the clipboard into the focused window and restore the previous text. */
export async function pasteClipboard(service, text, { window } = {}, options = {}) {
  const env = waylandEnv(service.env)
  // A Wayland paste is a request: the key event makes the client ask for the
  // selection *after* the keystroke, so restoring the previous clipboard right
  // away publishes the old text before the paste reads it and the field silently
  // stays empty. The settle delay is the window the client needs to consume it.
  const settleMs = Math.max(80, Math.min(3000, Number(options.pasteSettleMs) || 400))
  const previous = await readClipboard(env, false, options.clipboardTimeoutMs ?? 600)
  const written = await writeClipboard(text, env)
  if (!written.ok) {
    return { ok: false, error: 'wl-copy failed: ' + (written.stderr.trim() || String(written.code)) }
  }
  const shortcut = options.pasteShortcut ?? { mods: 'CTRL', key: 'v' }
  const payload = { ...shortcut }
  if (window !== undefined) payload.window = window
  const result = await dispatchAndReport(service.client, 'hl.dsp.send_shortcut(' + luaValue(payload) + ')', options)
  if (!result.ok) {
    if (previous !== null && previous !== text) await writeClipboard(previous, env)
    return { ok: false, error: result.error }
  }
  await new Promise((resolve) => setTimeout(resolve, settleMs))
  const restore = previous !== null && previous !== text
  if (restore) await writeClipboard(previous, env)
  return { ok: true, method: 'clipboard', settledMs: settleMs, restored: restore }
}

/** Whether a window class should paste with Ctrl+Shift+V. */
export function isTerminalClass(className) {
  return TERMINAL_CLASSES.has(String(className ?? ''))
}

/** Type text: ASCII through key events, anything else through the clipboard. */
export async function typeText(service, text, { window, method = 'auto' } = {}, options = {}) {
  const value = String(text)
  if (value === '') return { ok: true, typed: 0, method: 'none' }
  const payloads = encodeText(value)
  const useKeys = method === 'keys' || (method === 'auto' && payloads !== null)
  const className = await service.focusedClass(options).catch(() => '')
  const pasteShortcut = isTerminalClass(className)
    ? { mods: 'CTRL+SHIFT', key: 'v' }
    : { mods: 'CTRL', key: 'v' }
  if (useKeys) {
    if (payloads === null) fail(Code.INVALID_ARGUMENT, 'method "keys" only supports ASCII text.')
    const typed = await typeAscii(service.client, value, { window }, options)
    if (typed.ok) return { ...typed, method: 'keys' }
    if (method === 'keys') return typed
    // A character this keymap cannot send stopped the run; select whatever it
    // typed so the paste replaces it, then paste the whole string.
    if (typed.typed > 0) {
      await pressKeys(service.client, 'CTRL+A', 'tap', window, options).catch(() => null)
      await new Promise((resolve) => setTimeout(resolve, 80))
    }
    const pasted = await pasteClipboard(service, value, { window }, { ...options, pasteShortcut })
    return { ...pasted, typed: pasted.ok ? value.length : typed.typed, method: 'clipboard', viaKeyboard: typed }
  }
  const pasted = await pasteClipboard(service, value, { window }, { ...options, pasteShortcut })
  return { ...pasted, typed: pasted.ok ? value.length : 0, method: 'clipboard' }
}

/**
 * Cancel a drag-and-drop stuck inside the compositor.
 *
 * Hyprland drops every synthetic pointer button while a drag is active
 * (CSeatManager::sendPointerButton returns early), so one stuck drag makes
 * every later click a no-op. Escape aborts it, but the key must not reach an
 * application: focus is detached to an empty workspace for that keystroke,
 * then restored.
 */
export async function clearDrag(service, options = {}) {
  const previous = await service.activeWindow({ signal: options.signal }).catch(() => null)
  const cursor = await service.cursorPos({ signal: options.signal }).catch(() => null)
  const workspaces = await service.workspaces({ signal: options.signal }).catch(() => [])
  const windows = await service.windows({ signal: options.signal }).catch(() => [])
  const occupied = new Set(windows.map((window) => String(window.workspace?.id)))
  const empty = workspaces.find((workspace) => !occupied.has(String(workspace.id)))
  // Prefer a free normal workspace: focusing it shows the wallpaper, not an
  // overlay, so the detach is invisible. Elsewhere a scratchpad is used.
  const highest = workspaces.reduce((max, workspace) => (Number.isFinite(Number(workspace.id)) ? Math.max(max, Number(workspace.id)) : max), 0)
  const target = empty ? String(empty.id) : String(Math.max(highest + 1, 1))
  const detached = target
  if (empty) {
    await service.dispatchExpression("hl.dsp.focus(" + luaValue({ workspace: target }) + ")", { signal: options.signal }).catch(() => {})
  } else {
    await service.dispatchExpression("hl.dsp.workspace.toggle_special(\"dsh-clear-drag\")", { signal: options.signal }).catch(() => {})
  }
  await new Promise((resolve) => setTimeout(resolve, 140))
  const pressed = await pressKeys(service.client, "Escape", "tap", undefined, { signal: options.signal })
  await new Promise((resolve) => setTimeout(resolve, 140))
  if (!empty) {
    await service.dispatchExpression("hl.dsp.workspace.toggle_special(\"dsh-clear-drag\")", { signal: options.signal }).catch(() => {})
  }
  if (previous?.address) {
    await service.dispatchExpression("hl.dsp.focus(" + luaValue({ window: "address:" + previous.address }) + ")", { signal: options.signal }).catch(() => {})
  }
  if (cursor) {
    await service.dispatchExpression("hl.dsp.cursor.move(" + luaValue({ x: Math.round(cursor.x), y: Math.round(cursor.y) }) + ")", { signal: options.signal }).catch(() => {})
  }
  return { cleared: true, detached, previous: previous?.class ?? null, escapeDelivered: pressed.ok === true, cursor }
}

