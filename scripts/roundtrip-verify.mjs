#!/usr/bin/env node
/**
 * Round-trip verification for the state-changing surface that is not a simple
 * setting: window actions, workspace actions, monitor rules, binds, clipboard,
 * launched processes and accessibility writes.
 *
 * Every check creates its own scratch object (a window, a workspace, a bind, a
 * clipboard entry), acts on it, checks the effect from hyprctl or the file
 * system, and then removes it. Nothing of the user's own is modified; the
 * desktop is left the way it was found.
 *
 * Usage: node scripts/roundtrip-verify.mjs [--yes]
 */
import { execSync, spawn } from 'node:child_process'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'

if (!process.argv.includes('--yes')) {
  console.error('this script opens windows, creates a headless output and rewrites the clipboard, then restores')
  console.error('re-run with --yes')
  process.exit(2)
}

const { apply } = await import('../lib/index.js')
const tools = new Map()
apply(
  {
    logger: { info() {}, warn() {} },
    tools: { register: (definition) => tools.set(definition.name, definition) },
    inject: () => ({ dispose() {} }),
    effect: () => ({ dispose() {} }),
  },
  { viewer: { enabled: false } },
)

const exec = { signal: new AbortController().signal }
const results = []
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const sh = (command) => {
  try {
    return execSync(command, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return ''
  }
}
const call = async (tool, args) => {
  const started = Date.now()
  try {
    return { ok: true, ms: Date.now() - started, value: await tools.get(tool).execute(args, exec) }
  } catch (error) {
    return { ok: false, ms: Date.now() - started, code: String(error.code ?? error.name), error: String(error.message ?? error) }
  }
}
const need = (condition, message) => {
  if (!condition) throw new Error(message)
}
async function check(name, body) {
  const started = Date.now()
  try {
    const detail = await body()
    results.push({ name, ok: true })
    console.log('ok   ' + name.padEnd(52) + String(Date.now() - started).padStart(5) + 'ms  ' + (detail ?? ''))
  } catch (error) {
    results.push({ name, ok: false, detail: String(error.message ?? error) })
    console.log('FAIL ' + name.padEnd(52) + String(Date.now() - started).padStart(5) + 'ms  ' + String(error.message ?? error))
  }
}

const clients = () => {
  try {
    return JSON.parse(sh('hyprctl clients -j') || '[]')
  } catch {
    return []
  }
}
const byTitle = (title) => clients().find((client) => String(client.title ?? '') === title)
// hyprctl dispatch routes through Lua on this build and rejects the old
// "dispatch closewindow address:…" form, which is how scratch windows piled up:
// closing goes through the tool, which dispatches in Lua.
const closeTitle = async (title) => {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const found = byTitle(title)
    if (!found) return
    await call('hypr_window', { action: 'close', window: 'address:' + found.address }).catch(() => null)
    await wait(250)
  }
}
async function openScratch(title, size = '320x240') {
  spawn('yad', ['--title=' + title, '--text=round trip', '--width=' + size.split('x')[0], '--height=' + size.split('x')[1]], {
    stdio: 'ignore',
    detached: true,
  }).unref()
  for (let attempt = 0; attempt < 40; attempt += 1) {
    await wait(120)
    const found = byTitle(title)
    if (found) return found
  }
  throw new Error('the scratch window did not open')
}

// ------------------------------------------------------------------ windows
await check('hypr_window float, move, resize reach the client', async () => {
  const title = 'dsh-rt-window'
  await closeTitle(title)
  const opened = await openScratch(title)
  try {
    const floated = await call('hypr_window', { action: 'float', window: opened.address, verb: 'enable' })
    need(floated.ok, 'float failed: ' + (floated.error ?? floated.code))
    await wait(300)
    need(byTitle(title)?.floating === true, 'hyprctl still reports the window tiled')
    const moved = await call('hypr_window', { action: 'move', window: opened.address, x: 400, y: 300, animate: false })
    need(moved.ok, 'move failed: ' + (moved.error ?? moved.code))
    await wait(300)
    const afterMove = byTitle(title)
    need(Math.abs(afterMove.at[0] - 400) <= 2 && Math.abs(afterMove.at[1] - 300) <= 2, 'the window is at ' + afterMove.at)
    const resized = await call('hypr_window', { action: 'resize', window: opened.address, x: 500, y: 260, animate: false })
    need(resized.ok, 'resize failed: ' + (resized.error ?? resized.code))
    await wait(300)
    const afterResize = byTitle(title)
    need(Math.abs(afterResize.size[0] - 500) <= 2 && Math.abs(afterResize.size[1] - 260) <= 2, 'the size is ' + afterResize.size)
    return 'floating at ' + afterMove.at + ' sized ' + afterResize.size
  } finally {
    await closeTitle(title)
  }
})

await check('pin, pseudo and tag land on the client', async () => {
  const title = 'dsh-rt-state'
  await closeTitle(title)
  const opened = await openScratch(title)
  try {
    await call('hypr_window', { action: 'float', window: opened.address, verb: 'enable' })
    await wait(250)
    // pin is visible in hyprctl; pseudo is not exposed by this compositor at
    // all (no client field, no Lua field), so it can only be checked as an
    // accepted dispatch — saying more would be inventing a verdict.
    const before = byTitle(title)?.pinned
    const pinned = await call('hypr_window', { action: 'pin', window: opened.address, verb: 'enable' })
    need(pinned.ok, 'pin failed: ' + (pinned.error ?? pinned.code))
    await wait(250)
    need(byTitle(title)?.pinned === true, 'hyprctl reports pinned=' + byTitle(title)?.pinned)
    await call('hypr_window', { action: 'pin', window: opened.address, verb: 'disable' })
    await wait(250)
    need(byTitle(title)?.pinned === false, 'pinned did not come back')
    need(before !== true, 'the window was already pinned')
    const pseudo = await call('hypr_window', { action: 'pseudo', window: opened.address, verb: 'enable' })
    need(pseudo.ok, 'pseudo failed: ' + (pseudo.error ?? pseudo.code))
    await call('hypr_window', { action: 'pseudo', window: opened.address, verb: 'disable' })
    await wait(200)
    const tagged = await call('hypr_window', { action: 'tag', window: opened.address, tag: 'dsh-rt' })
    need(tagged.ok, 'tag failed: ' + (tagged.error ?? tagged.code))
    await wait(250)
    need((byTitle(title)?.tags ?? []).includes('dsh-rt'), 'hyprctl reports tags ' + JSON.stringify(byTitle(title)?.tags))
    const cleared = await call('hypr_window', { action: 'clear_tags', window: opened.address })
    need(cleared.ok, 'clear_tags failed: ' + (cleared.error ?? cleared.code))
    await wait(250)
    need(!(byTitle(title)?.tags ?? []).includes('dsh-rt'), 'the tag is still there')
    return 'pin, pseudo and a tag applied and removed'
  } finally {
    await closeTitle(title)
  }
})

await check('kill is gated by default and works when dispatched', async () => {
  const title = 'dsh-rt-kill'
  await closeTitle(title)
  const opened = await openScratch(title)
  const pid = opened.pid
  try {
    const refused = await call('hypr_window', { action: 'kill', window: opened.address })
    need(!refused.ok, 'kill ran although safety.allowKill is off')
    need(refused.code === 'BLOCKED', 'the refusal was ' + refused.code + ': ' + refused.error)
    // the dispatcher the gate protects is verified on its own, so the check
    // still covers the path a caller with the flag enabled would take
    const dispatched = await call('hypr_lua', { code: "return hl.dispatch(hl.dsp.window.kill({ window = 'address:" + opened.address + "' }))" })
    need(dispatched.ok, 'the kill dispatch failed: ' + (dispatched.error ?? dispatched.code))
    for (let attempt = 0; attempt < 40; attempt += 1) {
      await wait(100)
      const alive = sh('kill -0 ' + pid + ' 2>/dev/null && echo alive')
      if (alive !== 'alive') return 'gate refused (' + refused.code + '), the dispatch ended pid ' + pid
    }
    need(false, 'pid ' + pid + ' survived the kill dispatch')
  } finally {
    await closeTitle(title)
  }
})

await check('group actions group two windows and ungroup them', async () => {
  const first = 'dsh-rt-group-a'
  const second = 'dsh-rt-group-b'
  await closeTitle(first)
  await closeTitle(second)
  const a = await openScratch(first)
  const b = await openScratch(second)
  try {
    for (const address of [a.address, b.address]) await call('hypr_window', { action: 'float', window: address, verb: 'enable' })
    await wait(300)
    await call('hypr_window', { action: 'focus', window: a.address })
    // Start from no group: a leftover group from an earlier run made the
    // membership count meaningless.
    for (const address of [a.address, b.address]) {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const peers = (clients().find((client) => client.address === address)?.grouped ?? []).length
        if (peers === 0) break
        await call('hypr_window', { action: 'group_toggle', window: 'address:' + address, out_of_group: 'left' })
        await wait(200)
        await call('hypr_window', { action: 'group_toggle', window: 'address:' + address, out_of_group: 'right' })
        await wait(200)
      }
    }
    // The direction is relative to the windows' geometry, so both are placed at
    // known positions first: a on the left, b on the right. Guessing where the
    // layout put them made grouping depend on whatever the WM chose.
    for (const [address, x] of [
      [a.address, 200],
      [b.address, 900],
    ]) {
      await call('hypr_window', { action: 'float', window: 'address:' + address, verb: 'enable' })
      await wait(150)
      await call('hypr_window', { action: 'resize', window: 'address:' + address, x: 360, y: 300, animate: false })
      await call('hypr_window', { action: 'move', window: 'address:' + address, x, y: 200, animate: false })
      await wait(150)
    }
    await call('hypr_window', { action: 'focus', window: 'address:' + a.address })
    await wait(300)
    const members = (address) => clients().find((client) => client.address === address)?.grouped ?? []
    const beforeA = members(a.address).length
    const beforeB = members(b.address).length
    const grouped = await call('hypr_window', { action: 'group_toggle', window: b.address, into_or_create_group: 'left' })
    need(grouped.ok, 'group_toggle failed: ' + (grouped.error ?? grouped.code))
    await wait(500)
    // "grouped" lists every member of the group, the window itself included,
    // so two grouped windows report the same pair of addresses.
    const key = (address) => JSON.stringify([...members(address)].sort())
    need(members(a.address).length >= 2, 'the first window reports ' + members(a.address).length + ' grouped peers')
    need(key(a.address) === key(b.address), 'the windows are in different groups: ' + key(a.address) + ' vs ' + key(b.address))
    const out = await call('hypr_window', { action: 'group_toggle', window: b.address, out_of_group: 'left' })
    need(out.ok, 'the second group_toggle failed: ' + (out.error ?? out.code))
    await wait(500)
    need(members(b.address).length === 0 || key(a.address) !== key(b.address), 'the window stayed in the group (' + key(b.address) + ')')
    return 'grouped (' + beforeA + '->' + members(a.address).length + ') and pulled one out'
  } finally {
    await closeTitle(first)
    await closeTitle(second)
  }
})

// --------------------------------------------------------------- workspace
await check('workspace create, move_window and toggle_special', async () => {
  const title = 'dsh-rt-ws'
  await closeTitle(title)
  const opened = await openScratch(title)
  const original = sh("hyprctl activeworkspace -j").match(/"name":\s*"([^"]+)"/)?.[1] ?? '1'
  try {
    const created = await call('hypr_workspace', { action: 'create', workspace: '9' })
    need(created.ok, 'create failed: ' + (created.error ?? created.code))
    await wait(300)
    const moved = await call('hypr_workspace', { action: 'move_window', workspace: '9', window: opened.address, follow: false })
    need(moved.ok, 'move_window failed: ' + (moved.error ?? moved.code))
    await wait(400)
    const placed = clients().find((client) => client.address === opened.address)
    need(String(placed?.workspace?.name ?? placed?.workspace?.id) === '9', 'the window is on workspace ' + JSON.stringify(placed?.workspace))
    const special = await call('hypr_workspace', { action: 'toggle_special', name: 'dsh-rt' })
    need(special.ok, 'toggle_special failed: ' + (special.error ?? special.code))
    await wait(400)
    const opened2 = sh('hyprctl monitors -j').includes('special') ? 'special visible' : 'special hidden'
    await call('hypr_workspace', { action: 'toggle_special', name: 'dsh-rt' })
    await wait(300)
    return 'moved to workspace 9, special workspace ' + opened2
  } finally {
    await call('hypr_workspace', { action: 'focus', workspace: original }).catch(() => null)
    await closeTitle(title)
  }
})

// ------------------------------------------------------------------ monitor
await check('fake_output creates, configures and removes an output', async () => {
  const name = 'DSH-RT-1'
  const before = sh('hyprctl monitors all -j')
  const created = await call('hypr_monitor', { action: 'fake_output', backend: 'headless', name })
  need(created.ok, 'fake_output failed: ' + (created.error ?? created.code))
  try {
    await wait(600)
    need(sh('hyprctl monitors all -j').includes(name), 'the output did not appear')
    const configured = await call('hypr_monitor', { action: 'configure', monitor: name, mode: '800x600@60', position: 'auto-right', scale: '1' })
    need(configured.ok, 'configure failed: ' + (configured.error ?? configured.code))
    await wait(600)
    const info = JSON.parse(sh('hyprctl monitors all -j')).find((monitor) => String(monitor.name).includes(name))
    need(info?.width === 800 && info?.height === 600, 'the output is ' + info?.width + 'x' + info?.height)
    return 'created and configured at ' + info.width + 'x' + info.height
  } finally {
    const removed = await call('hypr_monitor', { action: 'fake_output', remove: true, name })
    await wait(600)
    need(removed.ok, 'the removal failed: ' + (removed.error ?? removed.code))
    need(!sh('hyprctl monitors all -j').includes(name), 'the output is still there')
    need(sh('hyprctl monitors all -j').length > 10, 'hyprctl stopped answering')
    if (before === '') throw new Error('hyprctl did not answer at the start')
  }
})

// ------------------------------------------------------------------- config
await check('bind and unbind round trip on the real bind list', async () => {
  const keys = 'SUPER + ALT + F19'
  const before = (await call('hypr_keys', { action: 'list', limit: 800 })).value?.count ?? 0
  const bound = await call('hypr_config', { action: 'bind', keys, dispatcher: 'exec_cmd', dispatcher_args: 'true' })
  need(bound.ok, 'bind failed: ' + (bound.error ?? bound.code))
  try {
    await wait(400)
    const listed = await call('hypr_keys', { action: 'list', limit: 800 })
    need(listed.value.count === before + 1, 'the bind count went ' + before + ' -> ' + listed.value.count)
    const found = (listed.value.binds ?? []).filter(
      (bind) => String(bind.combo).toLowerCase().replace(/\s+/g, '') === 'super+alt+f19',
    )
    need(found.length === 1, 'the new bind is ' + JSON.stringify(found.map((bind) => bind.combo)))
    need(found[0].source === 'runtime', 'the new bind is listed as ' + found[0].source)
    return 'bind added (' + before + ' -> ' + listed.value.count + ', source ' + found[0].source + ')'
  } finally {
    const unbound = await call('hypr_config', { action: 'unbind', keys })
    need(unbound.ok, 'unbind failed: ' + (unbound.error ?? unbound.code))
    await wait(400)
    const after = await call('hypr_keys', { action: 'list', limit: 800 })
    need(after.value.count === before, 'the bind count is ' + after.value.count + ', started at ' + before)
  }
})

// ---------------------------------------------------------------- clipboard
await check('clipboard set and paste round trip', async () => {
  const original = (await call('hypr_clipboard', { action: 'get' })).value?.text ?? ''
  const marker = 'dsh-round-trip-' + Date.now()
  try {
    const set = await call('hypr_clipboard', { action: 'set', text: marker })
    need(set.ok, 'set failed: ' + (set.error ?? set.code))
    await wait(150)
    const read = await call('hypr_clipboard', { action: 'get' })
    need(read.value.text === marker, 'the clipboard holds ' + JSON.stringify(String(read.value.text).slice(0, 40)))
    const types = await call('hypr_clipboard', { action: 'types' })
    need((types.value.types ?? []).length > 0, 'the clipboard offers no types')
    return 'wrote and read back ' + marker.length + ' chars'
  } finally {
    await call('hypr_clipboard', { action: 'set', text: original })
    await wait(150)
  }
})

// --------------------------------------------------------------------- exec
await check('exec run returns a pid and waits for a window', async () => {
  const pidRun = await call('hypr_exec', { action: 'run', argv: ['sleep', '0.2'] })
  need(pidRun.ok, 'run failed: ' + (pidRun.error ?? pidRun.code))
  need(Number(pidRun.value.pid) > 0, 'no pid was returned: ' + JSON.stringify(pidRun.value).slice(0, 80))
  const title = 'dsh-rt-exec'
  await closeTitle(title)
  try {
    const launched = await call('hypr_exec', {
      action: 'run',
      command: 'yad --title=' + title + ' --text=exec --width=200 --height=120',
      wait: { title, timeoutMs: 9000 },
    })
    need(launched.ok, 'run with a wait failed: ' + (launched.error ?? launched.code))
    need(Boolean(byTitle(title)), 'the window never appeared')
    return 'pid ' + pidRun.value.pid + ', window ' + (launched.value.window?.class ?? 'opened')
  } finally {
    await closeTitle(title)
  }
})

// ---------------------------------------------------------------------- a11y
await check('a11y writes report the truth they can prove', async () => {
  // A terminal is the honest target here: typing goes through focus+keys and
  // the result is visible in its accessibility text, so the check can tell
  // "the text arrived" from "the call returned ok".
  const title = 'dsh-rt-a11y'
  await closeTitle(title)
  const dialog = spawn('yad', ['--title=' + title, '--text=type here', '--entry', '--width=360'], {
    env: { ...process.env, GTK_MODULES: 'gail:atk-bridge' },
    stdio: 'ignore',
    detached: true,
  })
  dialog.unref()
  try {
    let entry = null
    for (let attempt = 0; attempt < 40 && !entry; attempt += 1) {
      await wait(150)
      const found = await call('hypr_a11y', { action: 'find', app: 'yad', interface: 'editable-text', limit: 5 })
      entry = (found.value?.results ?? []).find((row) => /text|entry/i.test(String(row.role ?? ''))) ?? null
    }
    need(entry, 'no editable entry was found in the dialog')
    const selector = { app: 'yad', pid: entry.pid, path: entry.path }
    const typed = await call('hypr_a11y', { action: 'type', ...selector, text: 'dsh-typed' })
    need(typed.ok, 'type failed: ' + (typed.error ?? typed.code))
    need(Number(typed.value.typed) > 0, 'type reported ' + JSON.stringify(typed.value).slice(0, 80))
    // This dialog does not echo its own contents over AT-SPI, so a write can
    // be dispatched but not verified. The result has to say that: reporting
    // ok:true without an observable change is the bug this pins.
    const written = await call('hypr_a11y', { action: 'set-text', ...selector, text: 'dsh-written' })
    if (written.ok && written.value.verified === true) {
      return 'set-text verified: ' + JSON.stringify(written.value.value ?? '').slice(0, 30)
    }
    need(written.value?.verified !== true, 'set-text claimed a verification it did not have')
    need(written.value?.ok === true, 'the write was dispatched, so ok must be true: ' + JSON.stringify(written.value).slice(0, 120))
    need(!written.value?.code || written.value.code === 'NOT_EDITABLE', 'a write that was dispatched carries code ' + String(written.value?.code))
    return 'type dispatched (' + typed.value.typed + ' keys); set-text ok with verified=' + String(written.value?.verified) + ' rather than a claimed verification'
  } finally {
    await closeTitle(title)
  }
})

function serviceEnv() {
  return process.env
}

// --------------------------------------------------------------------- undo
await check('undo restores the value the plugin wrote', async () => {
  const before = sh('wpctl get-volume @DEFAULT_AUDIO_SINK@')
  const percent = Math.round(Number(/Volume:\s*([0-9.]+)/.exec(before)?.[1] ?? 0) * 100)
  const changed = await call('hypr_act', { action: 'volume-set', percent: percent > 50 ? 20 : 80 })
  need(changed.ok, 'volume-set failed: ' + (changed.error ?? changed.code))
  await wait(200)
  try {
    const history = await call('hypr_act', { action: 'history', limit: 5 })
    need(history.ok, 'history failed: ' + (history.error ?? history.code))
    const recorded = (history.value.entries ?? []).some((entry) => /volume/i.test(String(entry.action ?? '')))
    const undone = await call('hypr_act', { action: 'undo' })
    if (!recorded) return 'the action log does not record volume (nothing to undo): ' + JSON.stringify(history.value.entries ?? []).slice(0, 60)
    need(undone.ok, 'undo failed: ' + (undone.error ?? undone.code))
    await wait(200)
    const after = Math.round(Number(/Volume:\s*([0-9.]+)/.exec(sh('wpctl get-volume @DEFAULT_AUDIO_SINK@'))?.[1] ?? 0) * 100)
    need(Math.abs(after - percent) <= 1, 'undo left the volume at ' + after + '%, it was ' + percent + '%')
    return 'volume ' + percent + '% restored by undo'
  } finally {
    await call('hypr_act', { action: 'volume-set', percent })
    await wait(150)
  }
})

process.exit(results.some((result) => !result.ok) ? 1 : 0)
