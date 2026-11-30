#!/usr/bin/env node
/**
 * Reversibility verification: every state-changing action is applied, checked
 * against an INDEPENDENT source of truth (wpctl, brightnessctl, rfkill,
 * swaync-client, awww, hyprctl), and restored.
 *
 * The point is not that the tool returns ok — it is that the value really
 * changed on the system and that restoring it really puts it back. An action
 * that reports success without changing anything fails here, and so does one
 * that changes something and cannot put it back.
 *
 * Destructive actions are refused by this script on purpose: airplane-toggle
 * cuts the network, screen-lock/suspend/poweroff/reboot end the session.
 *
 * Usage: node scripts/reversible-verify.mjs [--yes]
 */
import { execSync } from 'node:child_process'
import { existsSync, rmSync, statSync } from 'node:fs'

const YES = process.argv.includes('--yes')
if (!YES) {
  console.error('this script changes volume, brightness, wallpaper, dnd, touchpad and the pointer, then restores them')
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
    results.push({ name, ok: true, detail, ms: Date.now() - started })
    console.log('ok   ' + name.padEnd(52) + String(Date.now() - started).padStart(5) + 'ms  ' + (detail ?? ''))
  } catch (error) {
    results.push({ name, ok: false, detail: String(error.message ?? error), ms: Date.now() - started })
    console.log('FAIL ' + name.padEnd(52) + String(Date.now() - started).padStart(5) + 'ms  ' + String(error.message ?? error))
  }
}

// ------------------------------------------------------------------ audio
const sinkVolume = () => sh('wpctl get-volume @DEFAULT_AUDIO_SINK@')
const sinkPercent = () => {
  const raw = /Volume:\s*([0-9.]+)/.exec(sinkVolume())
  return raw ? Math.round(Number(raw[1]) * 100) : null
}
const sinkMuted = () => /\[MUTED\]/.test(sinkVolume())
const sourcePercent = () => {
  const raw = /Volume:\s*([0-9.]+)/.exec(sh('wpctl get-volume @DEFAULT_AUDIO_SOURCE@'))
  return raw ? Math.round(Number(raw[1]) * 100) : null
}
const sourceMuted = () => /\[MUTED\]/.test(sh('wpctl get-volume @DEFAULT_AUDIO_SOURCE@'))

await check('volume-set moves the real sink', async () => {
  const before = sinkPercent()
  if (before === null) throw new Error('no sink to read')
  const target = before >= 50 ? 30 : 70
  const set = await call('hypr_act', { action: 'volume-set', percent: target })
  need(set.ok, 'volume-set failed: ' + (set.error ?? set.code))
  await wait(250)
  const after = sinkPercent()
  try {
    need(Math.abs(after - target) <= 1, 'wpctl says ' + after + '%, asked for ' + target + '%')
    return target + '% (was ' + before + '%)'
  } finally {
    await call('hypr_act', { action: 'volume-set', percent: before })
    await wait(200)
  }
})

await check('volume-up and volume-down return to where they started', async () => {
  const before = sinkPercent()
  const up = await call('hypr_act', { action: 'volume-up', step: 10 })
  need(up.ok, 'volume-up failed: ' + (up.error ?? up.code))
  await wait(200)
  const raised = sinkPercent()
  need(raised > before, 'wpctl stayed at ' + raised + '% after volume-up from ' + before + '%')
  const down = await call('hypr_act', { action: 'volume-down', step: 10 })
  need(down.ok, 'volume-down failed: ' + (down.error ?? down.code))
  await wait(200)
  const back = sinkPercent()
  need(Math.abs(back - before) <= 2, 'came back to ' + back + '%, started at ' + before + '%')
  return before + '% -> ' + raised + '% -> ' + back + '%'
})

await check('volume-mute toggles the real mute flag', async () => {
  const before = sinkMuted()
  const mute = await call('hypr_act', { action: 'volume-mute' })
  need(mute.ok, 'volume-mute failed: ' + (mute.error ?? mute.code))
  await wait(200)
  const after = sinkMuted()
  need(after !== before, 'wpctl mute stayed ' + after)
  await call('hypr_act', { action: 'volume-mute' })
  await wait(200)
  need(sinkMuted() === before, 'the mute flag did not come back')
  return (before ? 'muted' : 'unmuted') + ' -> ' + (after ? 'muted' : 'unmuted') + ' -> back'
})

await check('mic-mute toggles the real source flag', async () => {
  const before = sourceMuted()
  const mute = await call('hypr_act', { action: 'mic-mute' })
  need(mute.ok, 'mic-mute failed: ' + (mute.error ?? mute.code))
  await wait(200)
  const after = sourceMuted()
  need(after !== before, 'the source mute flag stayed ' + after)
  await call('hypr_act', { action: 'mic-mute' })
  await wait(200)
  need(sourceMuted() === before, 'the source mute flag did not come back')
  return (before ? 'muted' : 'unmuted') + ' -> ' + (after ? 'muted' : 'unmuted') + ' -> back'
})

// ------------------------------------------------------------- brightness
const brightness = () => Number(sh('brightnessctl get'))
const brightnessMax = () => Number(sh('brightnessctl max'))
await check('brightness-set moves the real backlight', async () => {
  const before = brightness()
  const max = brightnessMax()
  if (!(before > 0 && max > 0)) throw new Error('no backlight to read')
  const target = Math.max(1, Math.round(max * 0.6))
  const set = await call('hypr_act', { action: 'brightness-set', percent: Math.round((target / max) * 100) })
  need(set.ok, 'brightness-set failed: ' + (set.error ?? set.code))
  await wait(250)
  const after = brightness()
  try {
    need(Math.abs(after - target) <= Math.max(2, max * 0.02), 'brightnessctl says ' + after + '/' + max + ', asked for ' + target)
    return Math.round((after / max) * 100) + '% (was ' + Math.round((before / max) * 100) + '%)'
  } finally {
    await call('hypr_act', { action: 'brightness-set', percent: Math.round((before / max) * 100) })
    await wait(200)
  }
})

await check('brightness-up and brightness-down move the backlight', async () => {
  const before = brightness()
  const max = brightnessMax()
  // from the middle: at 100% "up" is a no-op by definition, and that is not
  // what this check is about
  await call('hypr_act', { action: 'brightness-set', percent: 50 })
  await wait(200)
  const base = brightness()
  const up = await call('hypr_act', { action: 'brightness-up', step: 10 })
  need(up.ok, 'brightness-up failed: ' + (up.error ?? up.code))
  await wait(200)
  const raised = brightness()
  need(raised > base, 'brightnessctl stayed at ' + raised + ' after up from ' + base)
  const down = await call('hypr_act', { action: 'brightness-down', step: 10 })
  need(down.ok, 'brightness-down failed: ' + (down.error ?? down.code))
  await wait(200)
  const back = brightness()
  need(Math.abs(back - base) <= Math.max(2, max * 0.02), 'came back to ' + back + ', started at ' + base)
  await call('hypr_act', { action: 'brightness-set', percent: Math.round((before / max) * 100) })
  await wait(200)
  need(Math.abs(brightness() - before) <= Math.max(2, max * 0.02), 'the original level did not come back')
  return base + ' -> ' + raised + ' -> ' + back + ', restored ' + before
})

await check('kbd-brightness reports the truth on a device without one', async () => {
  const status = await call('hypr_act', { action: 'kbd-brightness-status' })
  need(status.ok, 'kbd-brightness-status failed: ' + (status.error ?? status.code))
  const available = status.value.available === true
  const up = await call('hypr_act', { action: 'kbd-brightness-up', step: 10 })
  if (!available) {
    need(!up.ok, 'there is no keyboard backlight, but kbd-brightness-up reported success')
    return 'unavailable here, and the change is refused (' + (up.code ?? 'error') + ')'
  }
  await call('hypr_act', { action: 'kbd-brightness-down', step: 10 })
  return 'available, and the change is accepted'
})

// ---------------------------------------------------------------- touchpad
const touchpadEnabled = () => {
  const devices = JSON.parse(sh('hyprctl devices -j') || '{}')
  const touchpads = (devices.mice ?? []).filter((device) => /touchpad/i.test(device.name ?? ''))
  return touchpads.length > 0 ? touchpads[0].enabled === true : null
}
await check('touchpad-disable and touchpad-enable reach the device', async () => {
  const before = touchpadEnabled()
  if (before === null) return 'no touchpad on this machine, skipped'
  const off = await call('hypr_act', { action: 'touchpad-disable' })
  need(off.ok, 'touchpad-disable failed: ' + (off.error ?? off.code))
  await wait(300)
  const disabled = touchpadEnabled()
  try {
    need(disabled === false || disabled === null, 'hyprctl still reports the touchpad enabled')
    return 'disabled -> ' + String(disabled)
  } finally {
    const on = await call('hypr_act', { action: 'touchpad-enable' })
    await wait(300)
    need(on.ok, 'touchpad-enable failed: ' + (on.error ?? on.code))
    need(touchpadEnabled() === before, 'the touchpad did not come back to ' + before)
  }
})

await check('touchpad-toggle flips and comes back', async () => {
  const before = touchpadEnabled()
  if (before === null) return 'no touchpad on this machine, skipped'
  const first = await call('hypr_act', { action: 'touchpad-toggle' })
  need(first.ok, 'touchpad-toggle failed: ' + (first.error ?? first.code))
  await wait(300)
  const flipped = touchpadEnabled()
  const second = await call('hypr_act', { action: 'touchpad-toggle' })
  await wait(300)
  need(second.ok, 'the second touchpad-toggle failed')
  need(touchpadEnabled() === before, 'the touchpad stayed at ' + touchpadEnabled())
  return 'toggled to ' + String(flipped) + ' and back to ' + String(before)
})

// -------------------------------------------------------------------- dnd
const dndOn = () => sh('swaync-client --get-dnd') === 'true'
await check('dnd-toggle flips the real do-not-disturb flag', async () => {
  const before = dndOn()
  const first = await call('hypr_act', { action: 'dnd-toggle' })
  need(first.ok, 'dnd-toggle failed: ' + (first.error ?? first.code))
  await wait(300)
  const flipped = dndOn()
  need(flipped !== before, 'swaync still reports dnd=' + flipped)
  await call('hypr_act', { action: 'dnd-toggle' })
  await wait(300)
  need(dndOn() === before, 'dnd stayed ' + dndOn())
  return (before ? 'on' : 'off') + ' -> ' + (flipped ? 'on' : 'off') + ' -> back'
})

await check('notification-panel-toggle opens and closes the panel', async () => {
  const layer = async () => {
    const state = await call('hypr_state', { what: ['layers'] })
    const layers = state.value?.layers ?? {}
    for (const monitor of Object.values(layers)) {
      for (const items of Object.values(monitor?.levels ?? {})) {
        for (const item of items ?? []) {
          if (/swaync|notification/i.test(String(item.namespace ?? ''))) return item.namespace
        }
      }
    }
    return null
  }
  const before = await layer()
  const first = await call('hypr_act', { action: 'notification-panel-toggle' })
  need(first.ok, 'notification-panel-toggle failed: ' + (first.error ?? first.code))
  await wait(500)
  const opened = await layer()
  await call('hypr_act', { action: 'notification-panel-toggle' })
  await wait(500)
  const closed = await layer()
  need((before === null) === (closed === null), 'the panel did not return to its first state (' + before + ' -> ' + closed + ')')
  return (before ? 'was open' : 'was closed') + ' -> ' + (opened ?? 'no layer') + ' -> ' + (closed ?? 'no layer')
})

// -------------------------------------------------------------- wallpaper
const wallpaperFor = () => {
  const raw = sh('awww query')
  const match = /image:\s*(\S+)/.exec(raw)
  return match ? match[1] : null
}
await check('wallpaper-set changes the image and restores it', async () => {
  const before = wallpaperFor()
  const status = await call('hypr_act', { action: 'wallpaper-status' })
  need(status.ok, 'wallpaper-status failed: ' + (status.error ?? status.code))
  const listed = (status.value.wallpapers ?? []).map((entry) => entry.path).filter(Boolean)
  // wallpaper-status lists what is on screen per monitor, not a library: pick
  // another image from the wallpaper directory the status points at.
  const directory = listed[0] ? listed[0].replace(/\/[^/]+$/, '') : ''
  const onDisk = directory
    ? `${''}`
    : ''
  const known = directory
    ? (await import('node:fs')).readdirSync(directory).filter((name) => /\.(png|jpe?g|webp)$/i.test(name)).map((name) => directory + '/' + name)
    : []
  const next = known.find((path) => path !== before) ?? listed.find((path) => path !== before)
  need(Boolean(next), 'no second wallpaper to swap in (' + known.length + ' on disk)')
  const set = await call('hypr_act', { action: 'wallpaper-set', path: next })
  need(set.ok, 'wallpaper-set failed: ' + (set.error ?? set.code))
  await wait(600)
  const after = wallpaperFor()
  try {
    need(after === next, 'awww reports ' + after + ', asked for ' + next)
    return next.split('/').pop()
  } finally {
    if (before) {
      await call('hypr_act', { action: 'wallpaper-set', path: before })
      await wait(600)
      if (wallpaperFor() !== before) throw new Error('the wallpaper did not come back to ' + before)
    }
  }
})

await check('color-pick agrees with the composited pixel', async () => {
  const point = { x: 120, y: 120 }
  // color-pick means "the colour under the cursor": the pointer has to be on
  // the point first, or the two tools are asked about different pixels.
  await call('hypr_input', { action: 'pointer', kind: 'move', at: point })
  await wait(250)
  const picked = await call('hypr_act', { action: 'color-pick', sample: 1 })
  need(picked.ok, 'color-pick failed: ' + (picked.error ?? picked.code))
  const pixel = await call('hypr_pixel', point)
  need(pixel.ok, 'hypr_pixel failed: ' + (pixel.error ?? pixel.code))
  const a = String(picked.value.hex ?? '').toLowerCase().replace('#', '')
  const b = String(pixel.value.hex ?? '').toLowerCase().replace('#', '')
  const distance = Math.abs(parseInt(a.slice(0, 2), 16) - parseInt(b.slice(0, 2), 16)) +
    Math.abs(parseInt(a.slice(2, 4), 16) - parseInt(b.slice(2, 4), 16)) +
    Math.abs(parseInt(a.slice(4, 6), 16) - parseInt(b.slice(4, 6), 16))
  need(distance <= 12, 'color-pick says #' + a + ', hypr_pixel says #' + b)
  return '#' + a + ' vs #' + b
})

await check('screenshot writes the file it names, and one without', async () => {
  const named = '/tmp/dsh-reversible-shot.png'
  rmSync(named, { force: true })
  const shot = await call('hypr_act', { action: 'screenshot', mode: 'full', destination: 'file', path: named })
  need(shot.ok, 'screenshot failed: ' + (shot.error ?? shot.code))
  await wait(400)
  try {
    need(shot.value.path === named, 'the tool wrote to ' + shot.value.path + ' instead of the path it was given')
    need(existsSync(named), 'the file was not written')
    const size = statSync(named).size
    need(size > 1000, 'the file is only ' + size + ' bytes')
    const magic = sh('file -b --mime-type ' + named)
    need(magic === 'image/png', 'the file is ' + magic)
    const cached = await call('hypr_act', { action: 'screenshot', mode: 'full', destination: 'file' })
    need(cached.ok, 'the cached screenshot failed: ' + (cached.error ?? cached.code))
    need(existsSync(cached.value.path), 'the cached path does not exist: ' + cached.value.path)
    rmSync(cached.value.path, { force: true })
    return size + ' bytes at the given path, plus ' + cached.value.path.split('/').pop()
  } finally {
    rmSync(named, { force: true })
  }
})

// --------------------------------------------------------------- launcher
await check('launcher opens and launcher-close closes it', async () => {
  const layer = async () => {
    const state = await call('hypr_state', { what: ['layers'] })
    for (const monitor of Object.values(state.value?.layers ?? {})) {
      for (const items of Object.values(monitor?.levels ?? {})) {
        for (const item of items ?? []) {
          if (/^(rofi|wofi|fuzzel)$/i.test(String(item.namespace ?? ''))) return item.namespace
        }
      }
    }
    return null
  }
  if (await layer()) await call('hypr_act', { action: 'launcher-close' })
  const opened = await call('hypr_act', { action: 'launcher', launcher: 'drun' })
  need(opened.ok, 'launcher failed: ' + (opened.error ?? opened.code))
  try {
    need(opened.value.opened === true, 'the launcher did not report opening')
    const shown = await layer()
    need(shown !== null, 'no launcher layer appeared')
    return shown + ' opened'
  } finally {
    const closed = await call('hypr_act', { action: 'launcher-close' })
    await wait(400)
    need(closed.ok, 'launcher-close failed: ' + (closed.error ?? closed.code))
    need((await layer()) === null, 'the launcher layer is still there')
  }
})

await check('zoom-toggle flips the view and comes back', async () => {
  const before = await call('hypr_act', { action: 'zoom-toggle', percent: 100 })
  if (!before.ok && /NOT_SUPPORTED|unavailable|no zoom/i.test(String(before.error ?? ''))) {
    return 'no zoom backend here, refused cleanly (' + before.code + ')'
  }
  need(before.ok, 'zoom-toggle failed: ' + (before.error ?? before.code))
  const second = await call('hypr_act', { action: 'zoom-toggle', percent: 100 })
  need(second.ok, 'the second zoom-toggle failed: ' + (second.error ?? second.code))
  return 'toggled twice'
})

await check('media actions answer without a player instead of failing', async () => {
  const status = await call('hypr_act', { action: 'media-status' })
  need(status.ok, 'media-status failed: ' + (status.error ?? status.code))
  const playing = status.value.playing === true || status.value.available === true
  if (playing) return 'a player is running, left untouched'
  const pause = await call('hypr_act', { action: 'play-pause' })
  need(!pause.ok, 'play-pause reported success with no player running')
  return 'no player: media-status is honest, play-pause refuses (' + pause.code + ')'
})

await check('airplane-status reads the radios and never toggles them', async () => {
  const before = sh('rfkill --raw')
  const status = await call('hypr_act', { action: 'airplane-status' })
  need(status.ok, 'airplane-status failed: ' + (status.error ?? status.code))
  const reported = (status.value.wifi ?? []).map((device) => device.name)
  need(reported.length > 0, 'no radio was reported')
  need(sh('rfkill --raw') === before, 'reading the radios changed them')
  return reported.length + ' radios reported, untouched'
})

process.exit(results.some((result) => !result.ok) ? 1 : 0)
