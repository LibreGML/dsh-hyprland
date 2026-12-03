/**
 * hypr_act: perform a desktop action natively, with no keybinding involved.
 * @module dsh-hyprland/tools/act
 */
import { ACTIONS, act } from "../desktop/act.js"
import { Code, fail } from "../core/errors.js"
import { OUTPUT_SCHEMA, guard, renderValue, requireString, toolParameters } from "./helpers.js"

const DESCRIPTION =
  "Perform a desktop action directly: volume and microphone on any output or input device (audio-sinks, " +
  "audio-sources, audio-set-default), mute as a tri-state where false unmutes, media playback, screen and keyboard backlight, aeroplane " +
  "mode, touchpad, notifications and do-not-disturb, wallpaper, colour picking, screenshots, the launcher, window " +
  "zoom, lock/suspend/power. Each action is implemented against the system backend that exists (wpctl/pamixer, " +
  "playerctl, brightnessctl, rfkill, swaync, awww, Hyprland itself), so no keybinding is needed or read - a " +
  "keybinding is personal, the action is not. Use action \"capabilities\" to see what this machine supports. " +
  "\"history\" returns one semantic record per UI action this plugin performed (window, control label, role, outcome, " +
  "and the URL / row count / selection that mattered), with a text snapshot taken before a destructive click; " +
  "\"undo\" puts back the newest value this plugin wrote into a field (a textarea's old text, a checkbox state, a " +
  "select option) and reports anything the server already acted on as not undoable. Nothing is written to disk."

export function createActTool(toolkit) {
  const { service } = toolkit
  return {
    name: "hypr_act",
    description: DESCRIPTION,
    parameters: toolParameters({
      action: { type: "string", enum: ACTIONS, required: true, description: "The action to perform." },
      step: { type: "number", description: "Volume step in percent (default 5) or brightness step (default 10)." },
      percent: { type: "number", description: "Absolute level for volume-set, brightness-set and kbd-brightness-set." },
      text: { type: "string", description: "notify: the notification body." },
      title: { type: "string", description: "notify: the notification title." },
      icon: { type: "string", description: "notify: icon name such as info, ok, warning or error." },
      timeout: { type: "integer", description: "notify: how long the notification stays, in ms (default 3000)." },
      path: { type: "string", description: "wallpaper-set: image path; wallpaper-random: directory to pick from." },
      mode: { type: "string", enum: ["full", "region", "window", "active"], description: "screenshot: what to capture (default full)." },
      destination: { type: "string", enum: ["clipboard", "file", "both"], description: "screenshot: where the image goes (default clipboard)." },
      delay: { type: "number", description: "screenshot: seconds to wait first (default 0)." },
      launcher: { type: "string", description: "launcher: the rofi mode, e.g. drun, run, window or filebrowser (default drun)." },
      query: { type: "string", description: "launcher: text to type into the open launcher." },
      pick: { type: "boolean", description: "launcher: confirm the filtered entry with Return. Return only runs the highlighted entry, so the reply reports accepted (Return used and the launcher closed) and launched (a new window actually appeared); with neither, look at the desktop instead of trusting the filter." },
      close: { type: "boolean", description: "launcher: close a running launcher instead of opening one." },
      grace: { type: "integer", description: "screen-lock: seconds before authentication is required." },
      device: { type: "string", description: "keyboard-layout: the keyboard name from keyboard-layout-status (default the first keyboard). audio-set-default / volume-* / mic-*: the audio device id, name or description; omitted uses the default one." },
      kind: { type: "string", enum: ["sink", "source"], description: "audio-set-default: switch the output (sink, default) or the input (source)." },
      layout: { type: "string", description: "keyboard-layout: next, prev, or a layout index such as 0 or 1 (default next)." },
      amount: { type: "integer", description: "dismiss-notification: how many of the newest to dismiss (omit for every one)." },
      sample: { type: "number", description: "color-pick: average over a square of this size (default 1 pixel)." },
      limit: { type: "integer", description: "history: how many records to return (default 50, newest first)." },
      only: { type: "string", description: "history: keep one action name, e.g. click, fill or press." },
      status: { type: "string", description: "history: keep one outcome, e.g. ok, blocked or unverified." },
      seq: { type: "integer", description: "history: read one record by its seq." },
      sinceSeq: { type: "integer", description: "history: only records newer than this seq." },
      snapshot: { type: "boolean", description: "history: include the pre-click text snapshots (default true)." },
      dry: { type: "boolean", description: "undo: report what would be reverted without writing anything." },
    }),
    output: { schema: OUTPUT_SCHEMA, render: renderValue },
    async execute(args, exec) {
      return guard(async () => {
        await service.init()
        const action = requireString(args.action, "action")
        if (!ACTIONS.includes(action)) fail(Code.INVALID_ARGUMENT, "Unknown action " + action + ".")
        const write = !["history", "undo", "capabilities", "volume-status", "mic-status", "media-status", "brightness-status", "kbd-brightness-status", "airplane-status", "touchpad-status", "notification-status", "wallpaper-status", "color-pick", "screenshot", "audio-sinks", "audio-sources"].includes(action)
        if (write && service.config.dryRun) return { dryRun: true, would: { action, ...args } }
        return act(
          service,
          action,
          {
            step: args.step,
            percent: args.percent,
            text: args.text,
            title: args.title,
            icon: args.icon,
            timeout: args.timeout,
            path: args.path,
            // `launcher` is the rofi mode (drun/run/window/...); the helper
            // reads it as `mode`, so it used to be dropped and every launcher
            // opened drun whatever the caller asked for.
            mode: args.launcher ?? args.mode,
            destination: args.destination,
            delay: args.delay,
            query: args.query,
            pick: args.pick === true,
            close: args.close === true,
            grace: args.grace,
            sample: args.sample,
            // The keyboard layout is named by its device, the target layout and
            // (for dismiss-notification) how many to close: the helper reads
            // them from options, so each one is passed through by name.
            device: args.device,
            kind: args.kind,
            layout: args.layout,
            amount: args.amount,
            // The launcher, the screenshot delay and every "wait for the window"
            // loop are cancellable only when they receive the caller's signal;
            // without it an aborted action still ran to its own timeout.
            signal: exec.signal,
            limit: args.limit,
            only: args.only,
            status: args.status,
            seq: args.seq,
            sinceSeq: args.sinceSeq,
            snapshot: args.snapshot,
            dry: args.dry,
          },
          exec,
        )
      })
    },
  }
}
