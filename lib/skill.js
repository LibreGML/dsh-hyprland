/**
 * The plugin playbook, contributed through ctx.skills.register().
 *
 * A skill is loaded on demand, so it can carry the workflow knowledge a model
 * re-derives every session without inflating the tool descriptions.
 * @module dsh-hyprland/skill
 */

/** Kebab-case skill id, addressable as /hyprland-control. */
export const SKILL_NAME = 'hyprland-control'

/** Routing description shown in the skill catalog. */
export const SKILL_DESCRIPTION =
  'Control a Hyprland desktop like a computer: look at the screen with a labelled grid, read an application accessibility tree, read the bar and clipboard history, run any keybind from the config, click, drag, type or set text directly, arrange windows and workspaces, sample pixel colours and wait for the screen to settle.'

/** When the model should load this skill. */
export const SKILL_WHEN_TO_USE =
  'Any task that operates the local Hyprland session through the hypr_* tools: reading what is on screen, clicking or typing into an application, pressing a keybind the user defined, arranging windows, switching workspaces or layouts, taking screenshots, inspecting the bar or the clipboard, or verifying state by colour.'

/** The playbook body. */
export const SKILL_CONTENT = "# Driving Hyprland like a computer\n\nLoop: **look -> identify -> act -> verify**. Five readers answer different questions:\n\n| Reader | Answers | Cost |\n| --- | --- | --- |\n| `hypr_state` | what exists: monitors, workspaces, windows, focus, devices, binds, layers | 1-10 ms |\n| `hypr_a11y` | what an application says it contains: roles, labels, text, exact rects | 100-300 ms |\n| `hypr_look` | what is actually drawn, magnified, with a labelled grid and crosshair | 0.3-2 s |\n| `hypr_overview` | every window at once as one labelled contact sheet | 0.8-1.5 s |\n| `hypr_pixel` | the exact composited colour at a point or over a rectangle | 30-80 ms |\n\nStart with `hypr_state` for the map, `hypr_overview` for orientation, then\n`hypr_a11y` for precise targets, and `hypr_look` when the tree is silent\n(terminals, games, Electron without accessibility).\n\n## Reading the screen\n\n`hypr_look` captures one monitor/window/region, magnifies with a point filter and\ndraws a labelled grid plus a crosshair:\n\n    layout x = frame.x + imageX / zoom\n    layout y = frame.y + imageY / zoom\n\n- Whole monitor for orientation, one window for detail, a region for fine text.\n- `zoom: 2..4` makes 8-10 px text readable; the long edge is capped so the\n  harness never downscales what you receive.\n- `tiles: {cols, rows}` splits a wide area into up to four images with their own frames.\n- `cursorImage: true` burns the real compositor cursor into the picture.\n- `clean: true` asks the bar to hide for one shot; if the bar ignores SIGUSR1 the\n  reply says so, and a window capture never includes the bar anyway.\n- Read text by looking at pixels; there is no OCR step.\n\n## Reading an application\n\n- `hypr_a11y action:\"status\"` lists which applications expose accessibility.\n- `action:\"tree\"` walks them; `find` searches role/name/text/description\n  (`query: \"/regex/\"` works).\n- Every element carries `logical` (absolute), `center`, `state` (enabled, visible,\n  showing, focused, editable, checked, selected, expanded) and `actions`.\n- `action:\"activate\"` clicks the centre of the first match.\n- `action:\"set-text\"` writes into a matched editable element without typing:\n  faster and exact for forms, address bars and search fields.\n- Layer surfaces (bars, notification daemons) have no window; their rectangles are\n  joined with the layer geometry instead, so bar modules are clickable too.\n- Accessibility must be enabled inside the application: `hypr_exec` takes `env`, so\n  launch with `{GTK_MODULES: \"gail:atk-bridge\"}` (GTK) or\n  `{QT_LINUX_ACCESSIBILITY_ALWAYS_ON: \"1\"}` (Qt). Firefox needs its own\n  `accessibility.force_disabled=0` pref.\n\n## Acting\n\n- Click: `hypr_input kind:\"click\"` with `at:{x,y}` or `at:{window, fx, fy}`;\n  double/right/middle clicks, press/release and drags exist.\n- Type: `action:\"text\"` (ASCII by key events, anything else through the clipboard).\n- Keys: `action:\"key\"` with \"CTRL+SHIFT+T\"; `mode:\"down\"/\"up\"` holds a modifier.\n- The pointer moves the shared cursor: one action at a time, never while a human works.\n- A click proves nothing by itself: verify with `hypr_a11y` (state changed),\n  `hypr_pixel` (colour changed), `hypr_events`, `hypr_wait` or a new `hypr_look`.\n\n## Keybinds: the human keyboard\n\n`hypr_keys` reads the user own config (not just `hyprctl binds`, which loses the\narguments of Lua dispatchers):\n\n- `action:\"list\"` returns every bind with its combo, a human description, the source\n  line and the exact expression; filter with `query: \"screenshot\"` or `\"volume\"`.\n- `action:\"press\"` runs that expression with the config variables re-created, which is\n  what the key press does, so custom Lua actions work too.\n\nPrefer a typed tool when one exists (`hypr_window`, `hypr_workspace`, `hypr_layout`,\n`hypr_input`): it reports what happened and works without the config. Reach for\n`hypr_keys press` when the user means *their* shortcut, or when the action is a script\nthe config runs.\n\n## Verifying cheaply\n\n- `hypr_pixel` reads the exact colour: a toggle turning green, a border turning red, a\n  modal dimming the screen. `{x, y}` samples one pixel; `{x, y, w, h}` averages a rectangle.\n- `hypr_wait action:\"settle\"` resolves when the pixels stop changing (rendering,\n  animation, page load); `\"window\"`/`\"gone\"` wait for a window, `\"layer\"`/`\"layer-gone\"` for\n  a launcher surface such as rofi, wofi or fuzzel, and `hypr_events` waits for one\n  compositor event. A timeout is a normal `false`, not an error.\n\n## Shell: bars, lock, clipboard\n\n- `hypr_bar action:\"status\"` lists every bar with its geometry and every module label,\n  description and clickable centre (read through AT-SPI). `toggle`/`reload` send\n  Waybar SIGUSR1/SIGUSR2; a toggle reports whether the bar actually changed, because a\n  bar config can override the signal.\n- `hypr_lock action:\"status\"` reports whether the session is locked and which client\n  holds it; `lock` launches hyprlock (optionally `--grace` seconds); `clear` clears\n  a CRASHED lockscreen only, and needs `safety.allowUnlock`.\n- `hypr_clipboard`: `get`, `set`, `paste`, `types` (MIME types offered),\n  `history` (cliphist entries) and `decode` (one entry in full). `primary` targets the\n  PRIMARY selection.\n\n## Arranging the desktop\n\n- Tiled geometry belongs to the layout: coordinate moves/resizes are refused for tiled\n  windows. Float first, move between workspaces/monitors, or use `hypr_layout`.\n- Scrolling: `layout(\"colresize +0.1\")`, `layout(\"move +col\")`, `layout(\"focus r\")`.\n  Dwindle: `splitratio`, `togglesplit`. Master: `mfact`, `orientation*`.\n  Monocle: `cyclenext`.\n- `hypr_layout action:\"scroll\"` moves through the tape with the focus message, so the\n  focused column survives; at the edge of the tape it answers `moved:0` instead of failing.\n- Floating moves default to 160 ms easeOutCubic and finish exactly on target.\n\n## Failure modes\n\n- `HYPRLAND_NOT_FOUND`: the compositor is not running or its socket is gone.\n- `INPUT_UNAVAILABLE`: no virtual-pointer protocol or input disabled; readers and\n  keyboard/window/layout/config tools still work.\n- `A11Y_UNAVAILABLE`: PyGObject/Atspi is missing or nothing exposes accessibility;\n  fall back to `hypr_look` and `hypr_pixel`.\n- `CAPTURE_FAILED`: grim missing, window hidden or off-screen, or the lockscreen owns\n  the output.\n- `BLOCKED`: gated by `safety.allowExit`, `allowKill` or `allowUnlock`.\n- A locked session receives injected input on the lock surface only; `hypr_state` reports\n  `locked: true`, so unlock before automating.\n"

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
