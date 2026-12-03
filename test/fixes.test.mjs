/**
 * The functional fixes, each pinned by the behaviour it changed.
 */
import test from 'node:test'
import { parseKeyCombo } from '../lib/hypr/text.js'
import { capture } from '../lib/desktop/capture.js'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { actionFailureCode, cleanActionError } from '../lib/hypr/errors.js'
import { regionImpliesTarget } from '../lib/tools/helpers.js'
import { Code } from '../lib/core/errors.js'

test('a missing window is reported as WINDOW_NOT_FOUND, not a Lua path', () => {
  assert.equal(actionFailureCode('=[C]:-1: hl.focus: window not found'), Code.WINDOW_NOT_FOUND)
  assert.equal(actionFailureCode('hl.dsp.window.close: no window matched "title:x"'), Code.WINDOW_NOT_FOUND)
})

test('an unknown dispatcher is reported as HYPRLAND_UNKNOWN_COMMAND', () => {
  assert.equal(actionFailureCode('unknown dispatcher "bogus"'), Code.HYPRLAND_UNKNOWN_COMMAND)
})

test('anything else stays HYPRLAND_ACTION_FAILED', () => {
  assert.equal(actionFailureCode('something odd happened'), Code.HYPRLAND_ACTION_FAILED)
  assert.equal(actionFailureCode(''), Code.HYPRLAND_ACTION_FAILED)
})

test('the chunk location is stripped from the message', () => {
  assert.equal(cleanActionError('=[C]:-1: hl.focus: window not found'), 'window not found')
  assert.equal(cleanActionError('[C]:12: nope'), 'nope')
  assert.equal(cleanActionError('plain message'), 'plain message')
})

test('a region selects the region target on its own', () => {
  assert.equal(regionImpliesTarget({ region: { x: 0, y: 0, w: 10, h: 10 } }), 'region')
  assert.equal(regionImpliesTarget({ target: 'region', region: { x: 0, y: 0, w: 10, h: 10 } }), 'region')
})

test('a target that contradicts the region is refused', () => {
  assert.throws(
    () => regionImpliesTarget({ target: 'monitor', region: { x: 0, y: 0, w: 10, h: 10 } }),
    (error) => error.code === Code.INVALID_ARGUMENT && /target is "monitor"/.test(error.message),
  )
})

test('without a region the target is what was asked for', () => {
  assert.equal(regionImpliesTarget({}), 'monitor')
  assert.equal(regionImpliesTarget({ target: 'window' }), 'window')
  assert.equal(regionImpliesTarget({ target: 'all' }), 'all')
})

test('the capture scale range is enforced before grim is spawned', () => {
  const source = readFileSync(new URL('../lib/tools/capture.js', import.meta.url), 'utf8')
  assert.match(source, /value < 0\.05 \|\| value > 1/)
  assert.match(source, /scale must be between 0\.05 and 1/)
})

test('an unknown state section is refused, not dropped', () => {
  const source = readFileSync(new URL('../lib/tools/state.js', import.meta.url), 'utf8')
  assert.match(source, /if \(!WHAT\.includes\(String\(section\)\)\)/)
  assert.match(source, /Unknown state section/)
})

test('dispose closes the resident accessibility bridge', () => {
  const source = readFileSync(new URL('../lib/service.js', import.meta.url), 'utf8')
  assert.match(source, /closeBridges/)
  assert.match(source, /import\('\.\/a11y\/client\.js'\)/)
})

test('detach ends the session before it closes the socket', () => {
  const transport = readFileSync(new URL('../lib/browser/transport.js', import.meta.url), 'utf8')
  const body = transport.slice(transport.indexOf('async detach()'))
  const end = body.indexOf("send('session.end'")
  const close = body.indexOf('#socket?.close()')
  assert.ok(end >= 0, 'detach must send session.end')
  assert.ok(close > end, 'session.end must be sent before the socket closes')
  assert.match(body.slice(0, close), /await this\.send\('session\.end'/)
})

test('a window address read from hypr_state resolves without a prefix', () => {
  const source = readFileSync(new URL('../lib/service.js', import.meta.url), 'utf8')
  assert.match(source, /\^0x\[0-9a-f\]\+\$/i)
  assert.match(source, /'address:' \+ String\(selector\)\.trim\(\)/)
})

test('a page element is routed to the browser instead of failing', () => {
  const source = readFileSync(new URL('../lib/tools/input.js', import.meta.url), 'utf8')
  assert.match(source, /saved\.source === 'dom'/)
  assert.match(source, /async function actOnPageElement/)
})

test('an accessibility element is routed from the browser tool', () => {
  const source = readFileSync(new URL('../lib/tools/browser.js', import.meta.url), 'utf8')
  assert.match(source, /saved\.source === 'a11y'/)
  assert.match(source, /actOnElement/)
})

test('an unmatched window selector never reaches a dispatcher', () => {
  const windowTool = readFileSync(new URL('../lib/tools/window.js', import.meta.url), 'utf8')
  const workspaceTool = readFileSync(new URL('../lib/tools/workspace.js', import.meta.url), 'utf8')
  const inputTool = readFileSync(new URL('../lib/tools/input.js', import.meta.url), 'utf8')
  // Hyprland acts on the active window when a dispatcher's selector matches
  // nothing, so every caller-supplied selector is resolved to an address first.
  assert.match(windowTool, /await service\.windowSelector\(wanted/)
  assert.match(workspaceTool, /await service\.windowSelector\(args\.window/)
  assert.match(inputTool, /await service\.windowSelector\(args\.window/)
})

test('the selector resolver refuses an unknown window', () => {
  const service = readFileSync(new URL('../lib/service.js', import.meta.url), 'utf8')
  const body = service.slice(service.indexOf('async windowSelector('))
  const end = body.indexOf('async findWindow(')
  const resolver = body.slice(0, end < 0 ? 800 : end)
  assert.match(resolver, /No window matched/)
  assert.match(resolver, /fail\(Code\.WINDOW_NOT_FOUND/)
  assert.match(resolver, /'address:' \+ window\.address/)
})

test('the pointer aims at the centre of the pixel it is given', () => {
  const pointer = readFileSync(new URL('../lib/wayland/virtual-pointer.js', import.meta.url), 'utf8')
  const body = pointer.slice(pointer.indexOf('moveTo(x, y, box, signal)'))
  // Asking for x used to land on x-1 above ~200 because the 1/65535 quantisation
  // floors back below the pixel; the half-pixel bias removes that.
  assert.match(body.slice(0, 400), /Number\(x\) \+ 0\.5/)
  assert.match(body.slice(0, 400), /Number\(y\) \+ 0\.5/)
})

test('a probe never reads the cursor the image also draws', () => {
  const look = readFileSync(new URL('../lib/desktop/look.js', import.meta.url), 'utf8')
  // Two captures: one without the cursor for the probe, one with it for the
  // image. A single cursor-inclusive capture made the sampled colour depend on
  // where the pointer happened to sit.
  assert.match(look, /const raw = await shot\(false\)/)
  assert.match(look, /options\.cursorImage === true \? await shot\(true\)/)
  const samples = look.indexOf('sampleImage(service, raw.data')
  assert.ok(samples > 0, 'the probe must read the cursor-free capture')
})

test('an unknown action is an argument error, not a TypeError', () => {
  const input = readFileSync(new URL('../lib/tools/input.js', import.meta.url), 'utf8')
  const browser = readFileSync(new URL('../lib/tools/browser.js', import.meta.url), 'utf8')
  // Both dispatched unknown actions into the real work first and then reported
  // a crash or a browser failure, blaming the environment for a bad argument.
  assert.match(input, /!ACTIONS\.includes\(action\)/)
  assert.match(browser, /if \(!ACTIONS\.includes\(action\)\)/)
  const inputIndex = input.indexOf('ACTIONS.includes(action)')
  const pointer = input.indexOf('const pointer = await service.pointer(')
  assert.ok(inputIndex > 0 && pointer > inputIndex, 'the check must run before the pointer is connected')
})

test('an unknown config path is refused, not reported as applied', () => {
  const rules = readFileSync(new URL('../lib/hypr/rules.js', import.meta.url), 'utf8')
  const tool = readFileSync(new URL('../lib/tools/config.js', import.meta.url), 'utf8')
  assert.match(rules, /readBack = hl\.get_config/)
  assert.match(tool, /Hyprland has no config option named/)
})

test('reading an app reads that app\'s window', () => {
  const read = readFileSync(new URL('../lib/read.js', import.meta.url), 'utf8')
  assert.match(read, /'class:' \+ options\.app/)
  assert.match(read, /No window has class/)
})

test('a missing grim is NOT_SUPPORTED, not a capture that failed', () => {
  const capture = readFileSync(new URL('../lib/desktop/capture.js', import.meta.url), 'utf8')
  // grim missing used to be reported as CAPTURE_FAILED, which told a caller
  // the screen refused to be captured when nothing had tried.
  assert.match(capture, /if \(!\(await hasProgram\(grimPath/)
  assert.ok(capture.includes('failMissing(' + String.fromCharCode(39) + 'grim' + String.fromCharCode(39) + ')'), 'no failMissing grim')
})

test('a documented action is never rejected as unknown', () => {
  const wait = readFileSync(new URL('../lib/tools/wait.js', import.meta.url), 'utf8')
  // "a11y" was in the enum and in the help text but no branch handled it, so
  // the action always ended in "Unknown wait action".
  assert.match(wait, /action === 'text' \|\| action === 'a11y'/)
  assert.match(wait, /args\.app/)
})

test('no Lua chunk carries an escaped newline', () => {
  // A literal backslash-n makes the chunk a syntax error ("unexpected symbol
  // near '\'"), which is what silently broke hypr_exec notify.
  const files = ['tools/exec.js', 'service.js', 'read.js']
  for (const file of files) {
    const source = readFileSync(new URL('../lib/' + file, import.meta.url), 'utf8')
    for (const line of source.split('\n')) {
      if (!/lua\(|luaValue|hl\./.test(line)) continue
      assert.ok(!/\\[\\]n/.test(line), file + ' has an escaped newline: ' + line.trim().slice(0, 80))
    }
  }
})

test('the scroll target is looked up, not named', () => {
  const bridge = readFileSync(new URL('../lib/a11y/bridge.py', import.meta.url), 'utf8')
  // The ScrollType members differ between atspi builds; naming LEFT directly
  // raised AttributeError and scroll-to failed with INTERNAL.
  assert.match(bridge, /def _scroll_type\(Atspi, \*names\)/)
  assert.match(bridge, /getattr\(Atspi\.ScrollType, name, None\)/)
  assert.ok(!/Atspi\.ScrollType\.LEFT\b/.test(bridge))
})

test('a crashed bridge is retried with a backoff', () => {
  const client = readFileSync(new URL('../lib/a11y/client.js', import.meta.url), 'utf8')
  assert.match(client, /attempt < 3/)
  assert.match(client, /120 \* \(attempt \+ 1\)/)
})

test('the launcher mode reaches the helper', () => {
  const act = readFileSync(new URL('../lib/tools/act.js', import.meta.url), 'utf8')
  // The helper reads `mode`; the tool documented the parameter as `launcher`.
  assert.match(act, /mode: args\.launcher \?\? args\.mode/)
})

test('the full flag decides whether a query filters', () => {
  const browser = readFileSync(new URL('../lib/tools/browser.js', import.meta.url), 'utf8')
  assert.match(browser, /wanted === '' \|\| args\.full === true/)
})

test('an element id implies the action', () => {
  const input = readFileSync(new URL('../lib/tools/input.js', import.meta.url), 'utf8')
  // hypr_input { target:"el:3:7" } is the documented call; demanding an
  // explicit action rejected it with "action" must be a non-empty string.
  assert.match(input, /actingOnElement && args\.action === undefined \? 'activate'/)
  assert.match(input, /!actingOnElement && !ACTIONS\.includes\(action\)/)
})

test('a role filter is a substring, as documented', () => {
  const bridge = readFileSync(new URL('../lib/a11y/bridge.py', import.meta.url), 'utf8')
  assert.match(bridge, /wanted\.find\(role\.lower\(\)\) >= 0/)
  const wait = readFileSync(new URL('../lib/tools/wait.js', import.meta.url), 'utf8')
  assert.match(wait, /roles: typeof args\.role/)
})

test('a node action must name its target', () => {
  const tool = readFileSync(new URL('../lib/tools/a11y.js', import.meta.url), 'utf8')
  // Without a selector the bridge located the first node of any application:
  // set-text on nothing reported ok while it wrote into whatever was first.
  assert.match(tool, /NODE_ACTIONS\.includes\(action\)/)
  assert.match(tool, /needs a target: pass app, path, query, role or interface/)
})

test('interfaces are read before they are filtered on', () => {
  const bridge = readFileSync(new URL('../lib/a11y/bridge.py', import.meta.url), 'utf8')
  const body = bridge.slice(bridge.indexOf('for entry in entries:'), bridge.indexOf('results.append(result)'))
  const filled = body.indexOf('entry["interfaces"]')
  const matched = body.indexOf('if not matches(entry, args)')
  assert.ok(filled > 0 && matched > filled, 'the interface filter ran before interfaces were read')
})

test('a write that cannot be verified does not claim success', () => {
  const actions = readFileSync(new URL('../lib/a11y/actions.js', import.meta.url), 'utf8')
  // ok means "the text was written", verified means "and read back"; a read-back
  // that shows other text is a failure, and a code is only reported when
  // nothing was dispatched at all (ok:true with NOT_EDITABLE was the bug).
  assert.match(actions, /const dispatched = result\.ok === true \|\| typed\.ok === true/)
  assert.match(actions, /ok: verified === false \? false : dispatched/)
  assert.match(actions, /code: dispatched \? undefined/)
})

test('a runtime bind is not replayed from an argument index', () => {
  const keys = readFileSync(new URL('../lib/desktop/keys.js', import.meta.url), 'utf8')
  assert.match(keys, /replayable: false/)
  assert.match(keys, /was added at runtime/)
})

test('a combination is compared as a set of modifiers', () => {
  const keys = readFileSync(new URL('../lib/desktop/keys.js', import.meta.url), 'utf8')
  const tool = readFileSync(new URL('../lib/tools/keys.js', import.meta.url), 'utf8')
  assert.match(keys, /export function comboKey/)
  assert.match(tool, /comboKey\(bind\.combo\) === wanted/)
})

test('group directions reach the dispatcher that honours them', () => {
  const window = readFileSync(new URL('../lib/tools/window.js', import.meta.url), 'utf8')
  // hl.group.toggle takes only a window; into_group/out_of_group belong to
  // hl.window.move, so they were silently dropped.
  assert.match(window, /args\.into_group !== undefined \|\| args\.into_or_create_group !== undefined \|\| args\.out_of_group !== undefined/)
  assert.match(window, /'window\.move', buildMove\(args, selector\)/)
})

test('the window tool imports the failure mapper it calls', () => {
  const window = readFileSync(new URL('../lib/tools/window.js', import.meta.url), 'utf8')
  assert.match(window, /import \{ actionFailureCode, cleanActionError \} from '\.\.\/hypr\/errors\.js'/)
})

test('a screenshot honours the path it was given', () => {
  const act = readFileSync(new URL('../lib/desktop/act.js', import.meta.url), 'utf8')
  assert.match(act, /typeof options\.path === "string"/)
})

test('a destructive user script is refused without confirmation', () => {
  const keys = readFileSync(new URL('../lib/desktop/keys.js', import.meta.url), 'utf8')
  const tool = readFileSync(new URL('../lib/tools/keys.js', import.meta.url), 'utf8')
  // Probing AirplaneMode.sh "to see whether it works" took this machine
  // offline: a user script is arbitrary code, so it is read before it runs.
  assert.match(keys, /export function isDestructiveScript/)
  assert.match(keys, /rfkill\\s\+\(block\|unblock\)/)
  assert.match(tool, /isDestructiveScript\(body\) && args\.confirm !== true/)
})

test('confirming a launcher entry reports what it observed, not that it ran', () => {
  const act = readFileSync(new URL('../lib/desktop/act.js', import.meta.url), 'utf8')
  // Return on a launcher runs the highlighted entry, which is unrelated when the
  // filter matched nothing, and an entry whose program opens no window leaves the
  // desktop unchanged. Both looked like confirmed:true before a new window was
  // waited for.
  assert.match(act, /value.accepted = key.ok === true && stillOpen === null/)
  assert.match(act, /value.launched = appeared !== null/)
  assert.match(act, /waitForNewWindow\(service, before/)
  assert.doesNotMatch(act, /value.confirmed = key.ok === true/)
})

test('a tray menu is read past the revision and its variant wrappers', () => {
  const tray = readFileSync(new URL('../lib/desktop/tray.js', import.meta.url), 'utf8')
  // GetLayout answers (revision, root): reading data[0] as the root made every
  // menu empty, and a dbusmenu child inside "av" keeps its variant wrapper.
  assert.match(tray, /Array\.isArray\(layout\?\.data\) \? layout\.data\[1\]/)
  assert.match(tray, /function unwrapVariant/)
  // Event's data argument is a variant: a bare "0" was rejected as an invalid
  // argument before it ever reached the application.
  assert.match(tray, /"Event", "isvu", String\(entry\.id\), "clicked", "i", "0", "0"/)
})

test('a tray click can name its entry by label, because ids are rebuilt', () => {
  const tray = readFileSync(new URL('../lib/desktop/tray.js', import.meta.url), 'utf8')
  const tool = readFileSync(new URL('../lib/tools/tray.js', import.meta.url), 'utf8')
  assert.ok(tray.includes('const byLabel = typeof wanted.label === "string"'), 'the label branch is missing')
  assert.ok(tray.includes('String(wanted.label)'), 'the label is not used to name the entry')
  assert.ok(tool.includes('args.label'), 'the tool does not accept a label')
})

test('a pure modifier is a key combination', () => {
  // hypr_input documents modifiers:["SUPER"] for a window drag, and
  // parseKeyCombo rejected "SUPER" as "a modifier, not a key", so every drag
  // with a modifier failed before the pointer moved.
  for (const combo of ['SUPER', 'SHIFT', 'CTRL+ALT', 'SUPER+SHIFT+T', 'T']) {
    const parsed = parseKeyCombo(combo)
    assert.ok(typeof parsed.key === 'string', combo + ' did not parse into a key')
    assert.ok(parsed.key === '' || !/^(SUPER|SHIFT|CTRL|ALT|MOD[1-5])$/.test(parsed.key), combo + ' kept a modifier in its key')
  }
  assert.equal(parseKeyCombo('SUPER').key, '', 'a pure modifier must send an empty key')
  assert.equal(parseKeyCombo('SUPER').mods, 'SUPER')
})

test('a capture over capture.maxBytes reports CAPTURE_TOO_LARGE', async () => {
  // The code was declared, documented as "no throw site exists", and the size
  // limit fell through to CAPTURE_FAILED: a caller saw "the screen cannot be
  // read" when the screen had been read and was simply too large.
  const socket = process.env.XDG_RUNTIME_DIR + '/' + process.env.WAYLAND_DISPLAY
  if (!process.env.WAYLAND_DISPLAY) return
  await assert.rejects(
    () => capture({ waylandSocket: socket, env: process.env, format: 'png', maxBytes: 1024 }),
    (error) => {
      assert.equal(error.code, 'CAPTURE_TOO_LARGE')
      assert.match(error.message, /capture\.maxBytes/)
      return true
    },
  )
})
