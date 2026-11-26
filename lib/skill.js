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
  'Control a Hyprland desktop like a computer: look at windows with a labelled grid, read an application accessibility tree, click and type into it, arrange windows and workspaces, capture the screen, wait for events, and change runtime config or rules.'

/** When the model should load this skill. */
export const SKILL_WHEN_TO_USE =
  'Any task that operates the local Hyprland session through the hypr_* tools: reading what is on screen, clicking or typing into an application, arranging windows, switching workspaces or layouts, taking screenshots, or inspecting the desktop before acting.'

/** The playbook body. */
export const SKILL_CONTENT = "# Driving Hyprland like a computer\n\nThe loop is **look -> identify -> act -> verify**. Three readers answer different questions:\n\n| Reader | Answers | Cost |\n| --- | --- | --- |\n| `hypr_state` | what exists: monitors, workspaces, windows, focus, devices, binds, layouts | 1-10 ms |\n| `hypr_a11y` | what an application *says* it contains: roles, labels, editable text, exact rectangles | 100-300 ms |\n| `hypr_look` | what is actually drawn: pixels, so you can read text the tree does not expose | 0.3-2 s |\n\nUse `hypr_a11y` first when the application exposes accessibility (GTK/Qt); it gives you\nclick targets with no guesswork. Fall back to `hypr_look` for terminals, games, Electron\napps without a11y, or when you need to confirm what is visible.\n\n## Reading the screen with hypr_look\n\n`hypr_look` captures one monitor/window/region, magnifies it with a point filter and draws a\nlabelled grid plus a crosshair at the pointer. The labels are logical layout coordinates:\n\n    layout x = frame.x + imageX / zoom\n    layout y = frame.y + imageY / zoom\n\nRules of thumb:\n- Whole monitor for orientation, one window for detail, a small region for fine text.\n- `zoom: 2..4` makes 8-10 px text readable; the plugin caps the long edge so the harness\n  never downscales it.\n- `tiles: {cols, rows}` splits a wide area into up to four independent images, each with its\n  own frame.\n- Read text by looking at pixels; do not OCR.\n\n## Reading an application with hypr_a11y\n\n- `action: \"status\"` lists which applications expose accessibility.\n- `action: \"tree\"` walks them; `find` searches by role/name/text (`query: \"/regex/\"` works).\n- Every element carries `logical` (absolute), `center`, `state` (enabled, visible, showing,\n  focused, editable) and `actions`.\n- `action: \"activate\"` clicks the centre of the first match, the shortest path from \"the\n  button labelled Save\" to a real click.\n- Accessibility must be enabled inside the target application. `hypr_exec` takes `env`, so\n  launch with `{GTK_MODULES: \"gail:atk-bridge\"}` (GTK) or\n  `{QT_LINUX_ACCESSIBILITY_ALWAYS_ON: \"1\"}` (Qt). Firefox needs its own\n  `accessibility.force_disabled=0` pref.\n\n## Acting with hypr_input\n\n- Click: `kind: \"click\"` with `at: {x, y}` or `at: {window, fx, fy}`. Double/right/middle\n  clicks, press/release and drags exist.\n- Type: `action: \"text\"` (ASCII through key events, anything else through the clipboard).\n- Keys: `action: \"key\"` with `\"CTRL+SHIFT+T\"`; `mode: \"down\"/\"up\"` holds a modifier while\n  you click.\n- The pointer moves the shared cursor: one action at a time, and never while a human is using\n  the desktop.\n- A click proves nothing by itself. Verify with `hypr_a11y` (state changed), `hypr_events`\n  (event fired), `hypr_wait` (screen settled) or `hypr_look` (new pixels).\n\n## Waiting instead of guessing\n\n- `hypr_wait action:\"settle\"`: waits until the pixels stop changing (rendering, animation,\n  page load).\n- `hypr_wait action:\"window\"` / `\"gone\"`: waits for a window to appear or disappear.\n- `hypr_events action:\"wait\"`: waits for a specific compositor event.\n- A timeout is a normal `false` answer, never an error.\n\n## Arranging the desktop\n\n- Tiled geometry belongs to the layout: coordinate moves/resizes are refused for tiled\n  windows. Float first, move between workspaces/monitors, or use `hypr_layout`.\n- Scrolling layout: `layout(\"colresize +0.1\")`, `layout(\"move +col\")`, `layout(\"focus r\")`.\n  Dwindle: `splitratio`, `togglesplit`. Master: `mfact`, `orientation*`. Monocle: `cyclenext`.\n- Floating window moves default to 160 ms easeOutCubic and finish exactly on target;\n  `animate: false` places instantly.\n\n## Text and structure shortcuts\n\n- `hypr_clipboard action:\"get\"` reads what the user last copied; `\"paste\"` writes and pastes\n  with Ctrl+V (Ctrl+Shift+V in terminals), restoring the previous clipboard.\n- `hypr_config action:\"describe\"` searches all 400+ options; `\"rules\"` applies a\n  window/workspace rule to existing windows immediately.\n- `hypr_lua` runs anything the typed tools do not cover.\n\n## Failure modes\n\n- `HYPRLAND_NOT_FOUND`: the compositor is not running or its socket is gone.\n- `INPUT_UNAVAILABLE`: no virtual-pointer protocol or input disabled; keyboard, window,\n  layout, config, capture and a11y tools still work.\n- `A11Y_UNAVAILABLE`: PyGObject/Atspi is missing or nothing exposes accessibility; fall back\n  to `hypr_look`.\n- `BLOCKED`: the action is gated by `safety.allowExit` / `allowKill`.\n- A locked session receives injected input on the lock surface only: `hypr_state` reports\n  `locked: true`, so unlock before automating.\n"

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
