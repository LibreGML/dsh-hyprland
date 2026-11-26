/**
 * The plugin playbook, contributed through ctx.skills.register().
 *
 * A skill is loaded on demand, so it can carry the workflow knowledge the
 * model re-derives every session without inflating the tool descriptions.
 * @module dsh-hyprland/skill
 */

/** Kebab-case skill id, addressable as /hyprland-control. */
export const SKILL_NAME = 'hyprland-control'

/** Routing description shown in the skill catalog. */
export const SKILL_DESCRIPTION =
  'Control a Hyprland desktop: observe windows/workspaces/monitors, move and resize windows smoothly, switch layouts, ' +
  'click and type into applications, capture the screen, wait for events, change runtime config and rules.'

/** When the model should load this skill. */
export const SKILL_WHEN_TO_USE =
  'Any task that operates the local Hyprland session through the hypr_* tools: arranging windows, switching or moving ' +
  'workspaces, changing layouts, resizing columns, clicking or typing into an app, taking a screenshot, or inspecting ' +
  'the desktop before acting.'

/** The playbook body. */
export const SKILL_CONTENT = String.raw`# Driving Hyprland with dsh-hyprland

The loop is **observe once -> act with an assertion -> observe again only when the assertion could not settle it**.
Nothing here spawns hyprctl: every read is one JSON request, every write is one Lua dispatch, both sub-millisecond.

## Coordinates (read this first)

Everything is a **logical layout pixel**: window at/size, cursor position, hypr_capture frames and hypr_input
coordinates all share one space.

- hypr_capture defaults to scale 1, so image pixel (px,py) maps to layout (frame.x + px, frame.y + py).
- hypr_input accepts absolute {x,y}, or {window|monitor, fx, fy} with fractions 0..1 (default center 0.5).
- Monitor bounds come from hypr_state what:["monitors"] (logical boxes already account for scale and transform).

## Seeing the screen

hypr_capture returns the image itself to image-capable models. Use it to verify a click target, a layout change or a
window state instead of describing the desktop from JSON. Prefer target:"window" when you care about one application.

## Arranging windows

- Tiled geometry is owned by the layout: coordinate moves/resizes are refused for tiled windows. Float first, or move
  the window between workspaces/monitors, or use hypr_layout.
- Floating coordinate moves are eased by default (160 ms easeOutCubic) and always end at the exact target. Pass
  animate:false for instant placement.
- For the scrolling layout, columns are resized with hypr_layout message "colresize +0.1", moved with "move +col" and
  reordered with "swapcol l|r". For dwindle use "splitratio", for master "mfact" and "orientation*".
- hypr_window action:"fullscreen" defaults to layout_aware:true; on scrolling that lets you scroll away from a
  fullscreen window. Set layout_aware:false for the classic fullscreen behaviour.

## Clicking and typing

- Click: hypr_input action:"pointer" kind:"click" at:{window:"class:firefox", fx:0.5, fy:0.92}. The click goes through
  the same hit testing and focus path as a physical mouse.
- Drag: kind:"drag" with from/to and an optional durationMs (also works for dragging a window by its title bar).
- Type: action:"text". ASCII goes through key events; non-ASCII goes through the clipboard and restores it afterwards.
  Terminals are detected and pasted with Ctrl+Shift+V.
- Keys: action:"key" keys:"SUPER+SHIFT+Q"; use mode:"down"/"up" to hold a modifier while clicking.
- The pointer moves the shared cursor, so do not automate while a human is using the desktop.

## Waiting instead of guessing

hypr_events action:"wait" resolves when an event matches (openwindow, activewindow, workspacev2, windowtitlev2, ...).
Use it to wait for an application to open, then take its window from the returned snapshot. A timeout is a normal
matched:false answer, never an error.

## Configuration and rules

- hypr_config action:"describe" query:"gap" finds options; "get"/"set" read and change them at runtime.
- hypr_config action:"rules" kind:"window" registers a rule and applies it to existing windows immediately.
- hypr_config action:"bind" binds a key combination to a dispatcher, e.g. dispatcher:"exec_cmd", dispatcher_args:"kitty".
- Changes made at runtime are not written to the user config file and disappear after a reload.

## Escape hatch

hypr_lua runs a function body in Hyprland's own Lua state. Use it for anything the typed tools do not cover (custom
layouts, animations, standing event handlers). It returns the value you "return"; window objects come back as plain
tables via _dsh.win().

## Failure modes

- HYPRLAND_NOT_FOUND: the compositor is not running or the IPC socket is gone.
- INPUT_UNAVAILABLE: the compositor has no virtual-pointer protocol or synthetic input is disabled; keyboard, window,
  layout, config and capture tools still work.
- NOT_SUPPORTED: the action does not apply (for example a coordinate move on a tiled window).
- Hyprland action errors keep the compositor's own code (not_found, invalid_argument, ...).
`

/**
 * Register the skill defensively: a profile without the skill service still
 * loads the plugin, it simply does not advertise the playbook.
 */
export function registerSkill(ctx) {
  const fiber = ctx.inject(['skills'], (skillCtx) => {
    const skills = skillCtx.skills
    skillCtx.effect(
      () =>
        skills.register({
          name: SKILL_NAME,
          description: SKILL_DESCRIPTION,
          whenToUse: SKILL_WHEN_TO_USE,
          content: SKILL_CONTENT,
          source: 'bundled',
        }),
      'dsh-hyprland:skill',
    )
  })
  return () => {
    void fiber.dispose()
  }
}
