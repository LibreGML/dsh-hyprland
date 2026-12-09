/**
 * The external programs this plugin spawns, and what to tell a caller when one
 * is missing.
 *
 * A plugin that shells out depends on programs a machine may not have, and an
 * error that only says "grim is not installed" leaves a reader with no next
 * step. Every message here names the program, what stops working without it,
 * the exact command that installs it, and the alternative when one exists, so
 * the answer is always actionable.
 * @module dsh-hyprland/core/dependency
 */
import { access, constants } from 'node:fs/promises'
import { join } from 'node:path'
import { Code, fail } from './errors.js'

const d = (what, install, alternative, packageName) => ({
  what,
  install,
  alternative,
  ...(packageName === undefined ? {} : { package: packageName }),
})

/** Every program the plugin may spawn. */
export const DEPENDENCIES = {
  // The accessibility bridge is a Python process, so python3 is a hard dependency
  // of every reader that needs a tree: an error that only named the script left a
  // reader with no next step.
  python3: d(
    'reading an application tree through AT-SPI, and the GTK4 clipboard provider',
    'sudo pacman -S python',
    'hypr_state, hypr_capture, hypr_look and hypr_pixel still work without it, and a file list falls back to wl-copy',
  ),
  grim: d(
    'screenshots, magnified looks and pixel sampling',
    'sudo pacman -S grim',
    'nothing else captures a Hyprland screen, so grim is required for hypr_capture, hypr_look and hypr_pixel',
  ),
  slurp: d(
    'selecting a region on screen',
    'sudo pacman -S slurp',
    'pass an explicit region {x,y,w,h} instead and slurp is not needed',
  ),
  'wf-recorder': d(
    'recording the screen to a video',
    'sudo pacman -S wf-recorder',
    'hypr_capture still takes screenshots; only hypr_record needs wf-recorder',
  ),
  ffprobe: d(
    'reading a finished recording back (codec, size, duration)',
    'sudo pacman -S ffmpeg',
    'the recording still works and its bytes are reported; only the probed details are skipped',
  ),
  ffmpeg: d(
    'converting a capture to webp, and checking that a recording decodes',
    'sudo pacman -S ffmpeg',
    'ask for format jpeg or png and grim encodes it itself',
  ),
  'wl-copy': d(
    'writing the clipboard',
    'sudo pacman -S wl-clipboard',
    'hypr_clipboard get and history still work without it',
    'wl-clipboard',
  ),
  'wl-paste': d(
    'reading the clipboard',
    'sudo pacman -S wl-clipboard',
    'hypr_clipboard set still works without it',
    'wl-clipboard',
  ),
  cliphist: d(
    'the clipboard history',
    'sudo pacman -S cliphist',
    'hypr_clipboard get and set still work; only the history needs cliphist',
  ),
  playerctl: d(
    'media playback control and its status',
    'sudo pacman -S playerctl',
    'every other hypr_act action still works',
  ),
  brightnessctl: d(
    'the screen and keyboard backlight',
    'sudo pacman -S brightnessctl',
    'the volume and media actions still work',
  ),
  rfkill: d(
    'aeroplane mode',
    'sudo pacman -S util-linux',
    'every other hypr_act action still works',
    'util-linux',
  ),
  'swaync-client': d(
    'do-not-disturb and the notification panel',
    'sudo pacman -S swaync',
    'hypr_act notify still sends one through Hyprland; only do-not-disturb and the panel need swaync',
    'swaync',
  ),
  awww: d(
    'setting the wallpaper',
    'sudo pacman -S awww',
    'every other hypr_act action still works',
  ),
  wpctl: d(
    'the volume, the microphone and the audio devices',
    'sudo pacman -S wireplumber',
    'pamixer is tried next when wpctl is missing',
    'wireplumber',
  ),
  pamixer: d(
    'the volume when wireplumber is not installed',
    'sudo pacman -S pamixer',
    'wpctl is used when it is installed',
  ),
  pactl: d(
    'audio devices when wireplumber is not installed',
    'sudo pacman -S libpulse',
    'wpctl is used when it is installed',
    'libpulse',
  ),
  rofi: d(
    'the launcher',
    'sudo pacman -S rofi',
    'wofi and fuzzel are tried too',
  ),
  wofi: d(
    'the launcher when rofi is not installed',
    'sudo pacman -S wofi',
    'rofi and fuzzel are tried too',
  ),
  fuzzel: d(
    'the launcher when rofi and wofi are not installed',
    'sudo pacman -S fuzzel',
    'rofi and wofi are tried first',
  ),
  magick: d(
    'converting a capture to webp',
    'sudo pacman -S imagemagick',
    'ask for format jpeg or png, which grim encodes itself',
    'imagemagick',
  ),
  hyprlock: d(
    'locking the session',
    'sudo pacman -S hyprlock',
    'hypr_lock status still reports the lock state',
  ),
  gdbus: d(
    'reading a tray menu over DBus',
    'sudo pacman -S glib2',
    'busctl is tried next when gdbus is missing',
    'glib2',
  ),
  busctl: d(
    'reading a tray menu when gdbus is missing',
    'sudo pacman -S systemd',
    'the tray is unreadable without either gdbus or busctl',
  ),
  'notify-send': d(
    'the desktop notifications that do not go through Hyprland',
    'sudo pacman -S libnotify',
    'hypr_act notify still pushes one through Hyprland',
    'libnotify',
  ),
  kill: d(
    'stopping a process the plugin started',
    'sudo pacman -S coreutils',
    'nothing else stops a spawned process, but coreutils is part of the base system',
    'coreutils',
  ),
}

/**
 * The message for one missing program.
 *
 * It always names the program, what stops working, the install command and the
 * alternative, so a caller never has to guess what to do next.
 */
export function dependencyMessage(name) {
  const entry = DEPENDENCIES[name]
  if (!entry) return name + ' is not installed, so this action cannot run. Install it with: sudo pacman -S ' + name
  return (
    name +
    ' is not installed, so ' +
    entry.what +
    ' is unavailable. Install it with: ' +
    entry.install +
    ' (package ' +
    (entry.package ?? name) +
    '). ' +
    // The alternative starts a sentence, so it is capitalised rather than
    // running into the parenthesis: "… (package grim). nothing else …".
    entry.alternative.charAt(0).toUpperCase() +
    entry.alternative.slice(1) +
    '.'
  )
}

/** Fail with the missing-program message. */
export function failMissing(name) {
  fail(Code.NOT_SUPPORTED, dependencyMessage(name))
}

/** Whether one program is on PATH. */
export async function hasProgram(name, env = process.env) {
  const path = String(env.PATH ?? '/usr/local/bin:/usr/bin:/bin')
  for (const directory of path.split(':')) {
    if (directory === '') continue
    try {
      await access(join(directory, name), constants.X_OK)
      return true
    } catch {
      continue
    }
  }
  return false
}

/**
 * Every program that is missing, with the command that installs it.
 *
 * This is what `hypr_act { action:"capabilities" }` reports, so a caller can
 * check once and know what to install before trying an action that needs it.
 */
export async function missingDependencies(env = process.env) {
  const missing = []
  for (const [name, entry] of Object.entries(DEPENDENCIES)) {
    if (await hasProgram(name, env)) continue
    missing.push({
      name,
      package: entry.package ?? name,
      what: entry.what,
      install: entry.install,
      alternative: entry.alternative,
    })
  }
  return missing
}
