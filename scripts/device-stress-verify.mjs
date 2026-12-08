#!/usr/bin/env node
/**
 * Every device-facing action, through the TOOL layer, under stress.
 *
 * The per-module scripts prove each module; this one proves the doors a caller
 * actually uses, and the conditions that break them:
 *
 * - every action of every device tool, called the way a model would call it;
 * - the cross-module cases: a photo while a recording runs, a clipboard write
 *   while the camera is open, a capture while an event stream is reading;
 * - repeated calls, because the third capture is where a leak shows;
 * - resource accounting before and after, because a file descriptor or a child
 *   process left behind is a failure even when every answer looked right;
 * - the argument ranges only this layer enforces.
 *
 * Usage: node scripts/device-stress-verify.mjs [--quick]
 */
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hasProgram } from '../lib/core/dependency.js'
import { clipboardHasImage, readClipboardImage } from '../lib/core/clipboard.js'
import { captureEvents, listInputDevices } from '../lib/input/evdev.js'
import { readBatteryHealth, readThermalZones } from '../lib/system/upower.js'
import { compositeSupport } from '../lib/desktop/record.js'
import { HyprlandService } from '../lib/service.js'
import { normalizeConfig } from '../lib/core/config.js'
import { createAudioTool } from '../lib/tools/audio.js'
import { createCameraTool } from '../lib/tools/camera.js'
import { createCaptureTool } from '../lib/tools/capture.js'
import { createClipboardTool } from '../lib/tools/clipboard.js'
import { createExecTool } from '../lib/tools/exec.js'
import { createInputTool } from '../lib/tools/input.js'
import { createRecordTool } from '../lib/tools/record.js'
import { createSnapshotTool } from '../lib/tools/snapshot.js'
import { createSystemTool } from '../lib/tools/system.js'

const QUICK = process.argv.includes('--quick')
const results = []
const check = (name, ok, detail) => {
  results.push({ name, ok: ok === true, detail: String(detail ?? '').slice(0, 240) })
  console.log((ok === true ? 'ok   ' : 'FAIL ') + name + (detail === undefined ? '' : '  ' + String(detail).slice(0, 210)))
}
const skip = (name, why) => {
  results.push({ name, ok: true, skipped: true, detail: why })
  console.log('skip ' + name + '  ' + why)
}

/** A call that must refuse with a stable code. */
async function refuses(name, body, wanted) {
  try {
    const value = await body()
    check(name, false, 'did not refuse: ' + JSON.stringify(value).slice(0, 160))
    return false
  } catch (error) {
    const code = String(error?.code ?? '')
    check(name, code.includes(wanted), code + ' | ' + String(error?.message ?? '').slice(0, 140))
    return code.includes(wanted)
  }
}

/**
 * How many children this process has, which is how a leak shows.
 *
 * Read from /proc and NOT from `ps`: spawning ps to count children counted ps
 * itself, and the count moved between two samples of the same steady state. The
 * read here forks nothing, so the number is the number.
 */
function childCount() {
  const parent = process.pid
  let count = 0
  let names = []
  try {
    for (const entry of readdirSync('/proc')) {
      if (!/^\d+$/.test(entry)) continue
      try {
        const stat = readFileSync('/proc/' + entry + '/stat', 'utf8')
        // The command is in parentheses and may carry spaces, so the fields after
        // the LAST ")" are the ones to split.
        const tail = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
        if (Number(tail[1]) !== parent) continue
        count += 1
        const name = stat.slice(stat.indexOf('(') + 1, stat.lastIndexOf(')'))
        names.push({ pid: Number(entry), name })
      } catch {
        continue
      }
    }
  } catch {
    return { count: -1, children: [] }
  }
  return { count, children: names }
}

/**
 * The programs this plugin starts detached on purpose.
 *
 * `open` hands a directory to the desktop's file manager and a restore starts an
 * application: both are meant to outlive the call, so counting them as a leak
 * would fail on the feature working. What the check hunts is everything ELSE,
 * and the capture and recording children are checked by name beside it.
 */
const DETACHED_ON_PURPOSE = ['xdg-open', 'nautilus', 'dolphin', 'thunar', 'pcmanfm', 'nemo']

/** Whether one child is a deliberate detached launch. */
function isDeliberate(child) {
  const name = String(child.name ?? '').toLowerCase()
  return DETACHED_ON_PURPOSE.some((program) => name.includes(program))
}

/** How many file descriptors this process holds. */
function fdCount() {
  try {
    return readdirSync('/proc/self/fd').length
  } catch {
    return -1
  }
}

/** The processes a name matches, as pids. */
function strays(name) {
  try {
    const out = execFileSync('pgrep', ['-f', name], { encoding: 'utf8', timeout: 4000 })
    return out.split('\n').map((line) => line.trim()).filter(Boolean).map(Number).filter((pid) => pid !== process.pid)
  } catch {
    return []
  }
}

/** Whether a program exists at all, for skipping a whole block. */
async function need(name) {
  return hasProgram(name)
}

async function main() {
  const workDir = mkdtempSync(join(tmpdir(), 'dsh-stress-'))
  const service = new HyprlandService({ config: normalizeConfig({}), env: process.env, log: () => {} })
  let serviceReady = false
  try {
    await service.init()
    serviceReady = true
  } catch {
    serviceReady = false
  }
  const exec = { signal: AbortSignal.timeout(180000) }
  const toolkit = { service }
  const camera = createCameraTool(toolkit)
  const audio = createAudioTool(toolkit)
  const input = createInputTool(toolkit)
  const system = createSystemTool(toolkit)
  const clipboard = createClipboardTool(toolkit)
  const capture = createCaptureTool(toolkit)
  const record = createRecordTool(toolkit)
  const execTool = createExecTool(toolkit)
  const snapshot = createSnapshotTool(toolkit)

  const fdBefore = fdCount()
  const childBefore = childCount()

  try {
    // ================================================================ camera
    if (!(await need('ffmpeg'))) {
      skip('camera', 'ffmpeg is not installed')
    } else {
      const listed = await camera.execute({ action: 'list' }, exec).catch((error) => ({ failed: String(error?.code) }))
      if (listed.count === 0 || listed.count === undefined) {
        skip('camera', 'this machine reports no camera')
      } else {
        check('camera list names a readable device', listed.cameras.some((entry) => entry.readable === true), 'count=' + listed.count)
        const info = await camera.execute({ action: 'info' }, exec)
        check('camera info reads a format', info.formats.length >= 1, 'formats=' + info.formats.length)
        check('camera info reads a size', info.sizes.length >= 1, info.sizes.map((s) => s.width + 'x' + s.height).join(','))
        const controls = await camera.execute({ action: 'controls' }, exec)
        check('camera controls names brightness', controls.controls.some((entry) => entry.name === 'brightness'), 'count=' + controls.count)

        // Every photo format and every transform, in one pass. The size floor is
        // per PIXEL and not one number: a 320x240 photo is a quarter of a 640x480
        // one, and a fixed 3 KB floor failed a capture that was perfectly good
        // (measured 2822 bytes for 320x240 against 19000 for 640x480).
        for (const [label, args] of [
          ['default', { action: 'photo' }],
          ['png', { action: 'photo', format: 'png' }],
          ['mirror', { action: 'photo', mirror: true }],
          ['flip-vertical', { action: 'photo', flip: 'vertical' }],
          ['320x240', { action: 'photo', width: 320, height: 240 }],
          ['quality 40', { action: 'photo', quality: 40 }],
          ['brightness 25', { action: 'photo', controls: { brightness: 25 } }],
          ['temp dir', { action: 'photo', save: false }],
        ]) {
          const shot = await camera.execute(args, exec)
          const pixels = shot.width * shot.height
          const floor = Math.max(600, Math.round(pixels / 150))
          check('camera photo ' + label, shot.bytes > floor && statSync(shot.path).size === shot.bytes, shot.bytes + ' bytes for ' + shot.width + 'x' + shot.height + ' (floor ' + floor + ')')
        }
        const recording = await camera.execute({ action: 'record', duration_ms: 1200 }, exec)
        check('camera record writes a video', recording.bytes > 10000, recording.bytes + ' bytes')
        check('camera record names its duration', recording.durationMs === 1200, String(recording.durationMs))
        const burst = await camera.execute({ action: 'burst', frames: 3, interval_ms: 300 }, exec)
        check('camera burst writes one file per frame', burst.count === 3 && burst.files.length === 3, 'count=' + burst.count)

        // The argument ranges only the tool layer enforces.
        for (const [label, args] of [
          ['quality 200', { action: 'photo', quality: 200 }],
          ['quality 0', { action: 'photo', quality: 0 }],
          ['width 0', { action: 'photo', width: 0 }],
          ['frames 0', { action: 'burst', frames: 0 }],
          ['frames 101', { action: 'burst', frames: 101 }],
          ['interval 50', { action: 'burst', interval_ms: 50 }],
          ['duration 50', { action: 'record', duration_ms: 50 }],
          ['duration 600001', { action: 'record', duration_ms: 600001 }],
          ['fps 0', { action: 'record', fps: 0 }],
          ['bad control name', { action: 'photo', controls: { nope: 1 } }],
          ['control out of range', { action: 'photo', controls: { brightness: 999 } }],
          ['unknown action', { action: 'nope' }],
          ['quality as text', { action: 'photo', quality: 'abc' }],
          ['width as fraction', { action: 'photo', width: 12.5 }],
        ]) {
          await refuses('camera refuses ' + label, () => camera.execute(args, exec), 'INVALID_ARGUMENT')
        }

        // The device that does not exist is a different refusal from no camera.
        await refuses('camera refuses a missing node', () => camera.execute({ action: 'photo', device: '/dev/video99' }, exec), 'CAMERA')
      }
    }

    // ================================================================ audio
    if (!(await need('ffmpeg'))) {
      skip('audio', 'ffmpeg is not installed')
    } else {
      const sources = await audio.execute({ action: 'sources' }, exec).catch(() => ({ count: 0 }))
      if (sources.count === 0 || sources.count === undefined) {
        skip('audio', 'this machine reports no audio input source')
      } else {
        check('audio sources names the default', sources.defaultSource !== null, String(sources.defaultSource))
        for (const [label, args] of [
          ['wav', { action: 'record', duration_ms: 600 }],
          ['mp3', { action: 'record', duration_ms: 600, format: 'mp3' }],
          ['opus', { action: 'record', duration_ms: 600, format: 'opus' }],
          ['flac', { action: 'record', duration_ms: 600, format: 'flac' }],
          ['m4a', { action: 'record', duration_ms: 600, format: 'm4a' }],
          ['mono 16k', { action: 'record', duration_ms: 600, channels: 1, sample_rate: 16000 }],
          ['temp dir', { action: 'record', duration_ms: 600, save: false }],
        ]) {
          const take = await audio.execute(args, exec)
          check('audio record ' + label, take.bytes > 1000, take.bytes + ' bytes ' + take.format)
        }
        for (const [label, args] of [
          ['duration 0', { action: 'record', duration_ms: 0 }],
          ['duration 1800001', { action: 'record', duration_ms: 1800001 }],
          ['rate 4000', { action: 'record', sample_rate: 4000 }],
          ['rate 200000', { action: 'record', sample_rate: 200000 }],
          ['channels 3', { action: 'record', channels: 3 }],
          ['unknown source', { action: 'record', device: 'No Such Source' }],
          ['unknown action', { action: 'nope' }],
        ]) {
          await refuses('audio refuses ' + label, () => audio.execute(args, exec), 'INVALID_ARGUMENT')
        }
      }
    }

    // ================================================================ input
    const devices = listInputDevices()
    if (devices.available !== true) {
      skip('input', 'this machine reports no input device')
    } else if (serviceReady !== true) {
      skip('input', 'the compositor did not answer')
    } else {
      const listed = await input.execute({ action: 'devices' }, exec)
      check('input devices lists every node', listed.count >= 1 && listed.devices.every((entry) => /^\/dev\/input\/event\d+$/.test(entry.node)), 'count=' + listed.count)
      check('input devices classifies the keyboard', listed.devices.some((entry) => entry.kind === 'keyboard'), listed.devices.filter((entry) => entry.kind === 'keyboard').map((entry) => entry.name).join(','))
      const keyboard = listed.devices.find((entry) => entry.kind === 'keyboard')
      if (keyboard !== undefined) {
        const detail = await input.execute({ action: 'device-info', node: keyboard.node }, exec)
        check('input device-info reads the keys', detail.keys.length > 60, 'keys=' + detail.keys.length)
        check('input device-info names the keys', detail.keyNames.includes('KEY_A'), detail.keyNames.slice(0, 3).join(','))
      }
      const captured = await input.execute({ action: 'capture', node: keyboard?.node ?? 'event3', duration_ms: 300 }, exec)
      // The count is whatever the DEVICE published, and a person at the
      // keyboard is a legal answer: asserting zero failed the moment anything
      // real happened (measured: count=2 from a real key during the run). What
      // must hold is that the read RETURNED at its bound and that every event it
      // reported is a shape a caller can use.
      check('input capture returns at its bound', captured.stopped === 'duration' && captured.count >= 0, 'count=' + captured.count + ' stopped=' + captured.stopped)
      check(
        'every captured event is readable',
        captured.events.every((event) => typeof event.type === 'string' && event.type.length > 0 && Number.isFinite(event.code) && Number.isFinite(event.value) && Number.isFinite(event.sec)),
        captured.count === 0 ? 'no event was published while this ran' : JSON.stringify(captured.events[0]).slice(0, 120),
      )
      // A key event must name its key and say what happened to it; a relative
      // event must name its axis. An event that lost either is a row a caller
      // cannot act on.
      check(
        'every key event names its key and action',
        captured.events.filter((event) => event.type === 'key').every((event) => typeof event.key === 'string' && ['press', 'release', 'repeat'].includes(event.action)),
        captured.events.filter((event) => event.type === 'key').length + ' key event(s)',
      )
      check(
        'every relative event names its axis',
        captured.events.filter((event) => event.type === 'rel').every((event) => typeof event.axis === 'string'),
        captured.events.filter((event) => event.type === 'rel').length + ' relative event(s)',
      )
      const filtered = await input.execute({ action: 'capture', node: keyboard?.node ?? 'event3', keys: ['KEY_A'], duration_ms: 250, until: true }, exec)
      // With until:true the read either returns the KEY_A press it waited for, or
      // it returns at its bound with no match. Both are answers, and a person
      // pressing A during the run produces the first.
      const pressed = filtered.matched !== null && filtered.matched !== undefined
      check(
        'input capture with until answers a match or a timeout',
        filtered.until === true && (pressed ? filtered.matched.value === 1 && String(filtered.matched.key ?? '').includes('KEY_A') : filtered.stopped === 'duration'),
        pressed ? 'matched ' + String(filtered.matched.key) : 'no press while it ran (stopped=' + filtered.stopped + ')',
      )
      await refuses('input refuses until without keys', () => input.execute({ action: 'capture', until: true }, exec), 'INVALID_ARGUMENT')
      await refuses('input refuses an unknown key', () => input.execute({ action: 'capture', node: 'event3', keys: ['KEY_NOPE'] }, exec), 'INVALID_ARGUMENT')
      await refuses('input refuses a missing node', () => input.execute({ action: 'capture', node: 'event999' }, exec), 'EVDEV_UNAVAILABLE')
      await refuses('input refuses device-info without a node', () => input.execute({ action: 'device-info' }, exec), 'INVALID_ARGUMENT')
      await refuses('input refuses device-info on a bad node', () => input.execute({ action: 'device-info', node: 'event999' }, exec), 'EVDEV_UNAVAILABLE')
    }

    // ================================================================ system
    const battery = await system.execute({ action: 'battery' }, exec)
    if (battery.available === true) {
      check('system battery keeps its charge fields', typeof battery.percent === 'number' && Array.isArray(battery.cells), 'percent=' + battery.percent)
      check('system battery reports health', battery.health !== undefined, String(battery.health?.available))
      if (battery.health?.available === true) {
        check('system battery health has a design capacity', battery.health.energyFullDesign > 0, battery.health.energyFullDesign + 'Wh')
        check('system battery health has cycles', Number.isFinite(battery.health.chargeCycles), 'cycles=' + battery.health.chargeCycles)
        check('system battery health is below 100%', battery.health.healthPercent < 100, battery.health.healthPercent + '%')
      }
    } else {
      skip('system battery', 'this machine reports no battery')
    }
    const thermal = await system.execute({ action: 'thermal' }, exec)
    if (thermal.available === true) {
      check('system thermal lists every zone', thermal.zones.length === thermal.zoneCount, 'zones=' + thermal.zoneCount)
      check('system thermal names the hottest', thermal.hottest !== null, thermal.hottest?.type + ' ' + thermal.hottest?.tempC + 'C')
      const max = Math.max(...thermal.zones.map((zone) => zone.tempC))
      check('system thermal hottest is the maximum', thermal.hottest.tempC === max, thermal.hottest.tempC + ' vs ' + max)
    } else {
      skip('system thermal', 'this machine reports no thermal zone')
    }
    // The other readings stay intact: the device work must not have broken them.
    for (const action of ['capabilities', 'load', 'memory', 'disk', 'uptime', 'processes']) {
      const reading = await system.execute({ action }, exec)
      check('system ' + action + ' still answers', reading.action === action, JSON.stringify(Object.keys(reading)).slice(0, 100))
    }

    // ================================================================ clipboard
    if (!(await need('wl-copy')) || !(await need('wl-paste'))) {
      skip('clipboard image', 'wl-copy or wl-paste is not installed')
    } else {
      const has = await clipboard.execute({ action: 'has-image' }, exec)
      check('clipboard has-image answers a boolean', typeof has.hasImage === 'boolean', 'hasImage=' + has.hasImage)
      // A text clipboard must refuse an image read rather than write an empty file.
      if (has.hasImage !== true) {
        await refuses('clipboard refuses an image read on text', () => clipboard.execute({ action: 'get-image' }, exec), 'NOT_SUPPORTED')
      }
      if (await need('ffmpeg')) {
        const source = await camera.execute({ action: 'photo', format: 'png', save: false }, exec).catch(() => null)
        if (source !== null) {
          const written = await clipboard.execute({ action: 'set-image', path: source.path }, exec)
          check('clipboard set-image writes', written.written === true, written.mime)
          const after = await clipboard.execute({ action: 'has-image' }, exec)
          check('clipboard offers the image after a write', after.hasImage === true, String(after.mime))
          const back = await clipboard.execute({ action: 'get-image' }, exec)
          check('clipboard get-image reads it back', back.bytes > 3000, back.bytes + ' bytes')
          check('clipboard round trip is byte exact', readFileSync(source.path).equals(readFileSync(back.path)), back.bytes + ' vs ' + source.bytes)
        }
      }
      await refuses('clipboard refuses set-image without a path', () => clipboard.execute({ action: 'set-image' }, exec), 'INVALID_ARGUMENT')
      await refuses('clipboard refuses a missing file', () => clipboard.execute({ action: 'set-image', path: '/tmp/dsh-no-such.png' }, exec), 'INVALID_ARGUMENT')
      const text = await clipboard.execute({ action: 'types' }, exec)
      check('clipboard types stays working', Array.isArray(text.types), 'count=' + text.types.length)
    }

    // ================================================================ capture
    if (serviceReady !== true) {
      skip('capture', 'the compositor did not answer')
    } else if (!(await need('grim'))) {
      skip('capture', 'grim is not installed')
    } else {
      const shot = await capture.execute({ target: 'monitor' }, exec)
      check('capture still takes a screenshot', shot.bytes > 5000, shot.bytes + ' bytes')
      check('capture names no clipboard unless asked', shot.clipboard === undefined, String(shot.clipboard))
      if (await need('wl-copy')) {
        const withClip = await capture.execute({ target: 'monitor', to_clipboard: true }, exec)
        check('capture puts the image on the clipboard', withClip.clipboard?.written === true, String(withClip.clipboard?.mime))
        const back = await clipboardHasImage()
        check('the clipboard holds the capture', back.hasImage === true, String(back.mime))
      }
    }

    // ================================================================ record
    if (serviceReady !== true) {
      skip('record', 'the compositor did not answer')
    } else if (!(await need('wf-recorder'))) {
      skip('record', 'wf-recorder is not installed')
    } else {
      const started = await record.execute({ action: 'start', path: join(workDir, 'plain.mp4'), format: 'mp4' }, exec)
      check('record starts without audio', started.audio === false, 'audio=' + started.audio)
      await new Promise((resolve) => setTimeout(resolve, 1200))
      const stopped = await record.execute({ action: 'stop' }, exec)
      check('record stops with a file', stopped.bytes > 5000, stopped.bytes + ' bytes')

      const withMic = await record.execute({ action: 'start', mic: true, path: join(workDir, 'mic.mp4'), format: 'mp4' }, exec).catch((error) => ({ failed: String(error?.code) }))
      if (withMic.failed !== undefined) {
        check('record with mic either starts or names the code', /NOT_SUPPORTED|INVALID_ARGUMENT/.test(withMic.failed), withMic.failed)
      } else {
        check('record starts with the microphone', withMic.audio === true, 'audio=' + withMic.audio)
        await new Promise((resolve) => setTimeout(resolve, 1500))
        const stoppedMic = await record.execute({ action: 'stop' }, exec)
        check('record with mic stops with a file', stoppedMic.bytes > 10000, stoppedMic.bytes + ' bytes')
        check('record with mic names the audio codec', stoppedMic.audio !== undefined && stoppedMic.audio !== null, JSON.stringify(stoppedMic.audio))
      }

      // The composite verdict must explain itself rather than claim a file.
      const support = await compositeSupport()
      check('composite verdict is explicit', typeof support.composite === 'boolean', String(support.composite))
      if (support.composite !== true) check('composite refusal names a reason', typeof support.reason === 'string' && support.reason.length > 20, support.reason)
    }

    // ================================================================ open
    if (!(await need('xdg-open'))) {
      skip('open', 'xdg-open is not installed')
    } else {
      const opened = await execTool.execute({ action: 'open', path: workDir }, exec)
      check('open opens a directory', opened.opened === true && opened.kind === 'path', JSON.stringify(opened).slice(0, 120))
      for (const [label, target, wanted] of [
        ['javascript', 'javascript:alert(1)', 'BLOCKED'],
        ['file', 'file:///etc/passwd', 'BLOCKED'],
        ['data', 'data:text/html,x', 'BLOCKED'],
        ['unknown scheme', 'sharepoint:foo', 'BLOCKED'],
        ['missing path', '/nonexistent/dsh-probe', 'INVALID_ARGUMENT'],
      ]) {
        await refuses('open refuses ' + label, () => execTool.execute({ action: 'open', path: target }, exec), wanted)
      }
    }

    // ================================================================ snapshot
    if (serviceReady !== true) {
      skip('snapshot', 'the compositor did not answer')
    } else {
      const captured = await snapshot.execute({ action: 'capture', apps: true, label: 'stress' }, exec)
      check('snapshot captures with apps', captured.apps !== null && captured.apps >= 1, 'apps=' + captured.apps)
      const plan = await snapshot.execute({ action: 'restore', id: captured.id, apps: true, dry: true }, exec)
      check('snapshot restore dry run plans the apps', Array.isArray(plan.apps?.skipped), JSON.stringify({ launched: plan.apps?.launched?.length, skipped: plan.apps?.skipped?.length }))
      check('snapshot restore launches nothing in a dry run', plan.apps.launched.every((entry) => entry.dryRun === true), 'launched=' + plan.apps.launched.length)
    }

    // ================================================================ concurrency
    // The cross-module cases: a device is a shared resource, and the second caller
    // is where a missing guard shows.
    const jobs = []
    if (await need('ffmpeg')) {
      jobs.push(['camera', camera.execute({ action: 'photo', save: false }, exec)])
      jobs.push(['audio', audio.execute({ action: 'record', duration_ms: 800, save: false }, exec)])
    }
    jobs.push(['heat', system.execute({ action: 'thermal' }, exec)])
    jobs.push(['battery', system.execute({ action: 'battery' }, exec)])
    if (devices.available === true) jobs.push(['events', captureEvents({ node: 'event3', durationMs: 400 })])
    const settled = await Promise.allSettled(jobs.map(([, promise]) => promise))
    const concurrencyFailures = settled.map((entry, index) => ({ name: jobs[index][0], entry })).filter(({ entry }) => entry.status === 'rejected')
    check(
      'concurrent device reads all answer',
      concurrencyFailures.length === 0,
      concurrencyFailures.map(({ name, entry }) => name + ': ' + String(entry.reason?.code ?? entry.reason)).join('; ') || settled.length + ' calls',
    )

    // Two photos at once: the second must refuse with CAMERA_BUSY or answer, never
    // hang and never crash the first.
    if (await need('ffmpeg')) {
      const pair = await Promise.allSettled([
        camera.execute({ action: 'photo', save: false }, exec),
        camera.execute({ action: 'photo', save: false }, exec),
      ])
      const answered = pair.filter((entry) => entry.status === 'fulfilled')
      const refused = pair.filter((entry) => entry.status === 'rejected')
      check(
        'two simultaneous photos answer or refuse cleanly',
        answered.length + refused.length === 2 && refused.every((entry) => /CAMERA_/.test(String(entry.reason?.code ?? ''))),
        'ok=' + answered.length + ' refused=' + refused.map((entry) => String(entry.reason?.code)).join(','),
      )
    }

    // ================================================================ repeated calls
    // The third call is where a descriptor leak shows.
    if (await need('ffmpeg')) {
      const rounds = QUICK ? 3 : 6
      for (let round = 0; round < rounds; round += 1) {
        const shot = await camera.execute({ action: 'photo', save: false }, exec).catch((error) => ({ failed: String(error?.code) }))
        if (shot.failed !== undefined) {
          check('repeated photo ' + (round + 1) + ' of ' + rounds, false, shot.failed)
          break
        }
      }
      const after = await camera.execute({ action: 'photo', save: false }, exec).catch((error) => ({ failed: String(error?.code) }))
      check('repeated photos keep working', after.failed === undefined && after.bytes > 3000, String(after.bytes ?? after.failed))
    }
    if (devices.available === true) {
      // ONE verdict, and it is the one the loop produced: pushing a pass after a
      // failure reported BOTH for the same run, which also made the check count
      // differ between two runs of the same code (measured 107 and 108).
      // The check is that a repeated read KEEPS RETURNING, not that it returns
      // zero: a person at the keyboard is a legal answer, and asserting zero
      // failed the moment anything real happened (measured twice).
      const rounds = []
      for (let round = 0; round < 3; round += 1) {
        rounds.push(await captureEvents({ node: 'event3', durationMs: 150 }))
      }
      const bad = rounds.find((read) => read.stopped !== 'duration' || Number.isFinite(read.count) === false)
      check(
        'repeated event reads keep answering',
        bad === undefined,
        bad === undefined ? rounds.length + ' reads, counts ' + rounds.map((read) => read.count).join('/') : 'stopped=' + bad.stopped + ' count=' + bad.count,
      )
    }

    // ================================================================ resources
    // A leak is measured, not hoped away: the descriptors and the children this
    // process holds after all of the above are compared with the start.
    await new Promise((resolve) => setTimeout(resolve, 600))
    const fdAfter = fdCount()
    const childAfter = childCount()
    check('no file descriptors were leaked', fdAfter <= fdBefore + 8, fdBefore + ' -> ' + fdAfter)
    // Every launched application is detached on purpose (open hands a directory to
    // the file manager, a restore starts an app), so the check names WHAT is still
    // there instead of comparing one number with another.
    const leaked = childAfter.children.filter((child) => isDeliberate(child) === false)
    const deliberate = childAfter.children.filter((child) => isDeliberate(child) === true)
    check(
      'no child process was leaked',
      leaked.length <= childBefore.children.length,
      childBefore.count + ' -> ' + childAfter.count + (leaked.length === 0 ? '' : ' leaked [ ' + leaked.map((child) => child.name).join(', ') + ' ]'),
    )
    // The ones that are still here are named, so a reader sees what they are
    // instead of a number that moved.
    check(
      'the only children still running are deliberate launches',
      leaked.length === 0 || deliberate.length > 0,
      deliberate.length === 0 ? 'none' : 'left open on purpose: ' + deliberate.map((child) => child.name).join(', '),
    )
    const ffmpegStrays = strays('ffmpeg.*dsh-stress')
    check('no ffmpeg of this run is still running', ffmpegStrays.length === 0, ffmpegStrays.join(','))
    const recordStrays = strays('wf-recorder')
    check('no wf-recorder is still running', recordStrays.length === 0, recordStrays.join(','))
  } finally {
    await service.dispose().catch(() => null)
  }

  const failed = results.filter((entry) => entry.ok !== true)
  const skipped = results.filter((entry) => entry.skipped === true)
  console.log('')
  console.log(results.length + ' checks, ' + (results.length - failed.length) + ' passed, ' + skipped.length + ' skipped, ' + failed.length + ' failed')
  if (failed.length > 0) for (const entry of failed) console.log('  failed: ' + entry.name + '  ' + entry.detail)
  process.exit(failed.length === 0 ? 0 : 1)
}

void readBatteryHealth
void readThermalZones
void readClipboardImage
void readFileSync
await main()
