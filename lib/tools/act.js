/**
 * hypr_act: perform a desktop action natively, with no keybinding involved.
 * @module dsh-hyprland/tools/act
 */
import { ACTIONS, act } from "../act.js"
import { Code, fail } from "../errors.js"
import { OUTPUT_SCHEMA, guard, renderValue, requireString, toolParameters } from "./helpers.js"

const DESCRIPTION =
  "Perform a desktop action directly: volume, microphone, media playback, screen and keyboard backlight, aeroplane " +
  "mode, touchpad, notifications and do-not-disturb, wallpaper, colour picking, screenshots, the launcher, window " +
  "zoom, lock/suspend/power. Each action is implemented against the system backend that exists (wpctl/pamixer, " +
  "playerctl, brightnessctl, rfkill, swaync, awww, Hyprland itself), so no keybinding is needed or read - a " +
  "keybinding is personal, the action is not. Use action \"capabilities\" to see what this machine supports."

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
      pick: { type: "boolean", description: "launcher: confirm the filtered entry with Return." },
      close: { type: "boolean", description: "launcher: close a running launcher instead of opening one." },
      grace: { type: "integer", description: "screen-lock: seconds before authentication is required." },
      sample: { type: "number", description: "color-pick: average over a square of this size (default 1 pixel)." },
    }),
    output: { schema: OUTPUT_SCHEMA, render: renderValue },
    async execute(args, exec) {
      return guard(async () => {
        await service.init()
        const action = requireString(args.action, "action")
        if (!ACTIONS.includes(action)) fail(Code.INVALID_ARGUMENT, "Unknown action " + action + ".")
        const write = !["capabilities", "volume-status", "mic-status", "media-status", "brightness-status", "kbd-brightness-status", "airplane-status", "touchpad-status", "notification-status", "wallpaper-status", "color-pick", "screenshot"].includes(action)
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
            mode: args.mode,
            destination: args.destination,
            delay: args.delay,
            query: args.query,
            pick: args.pick === true,
            close: args.close === true,
            grace: args.grace,
            sample: args.sample,
          },
          exec,
        )
      })
    },
  }
}
