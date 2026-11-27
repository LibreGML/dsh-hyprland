/**
 * Embedded reference returned by hypr_help.
 *
 * The model should not need to browse the wiki between tool calls: the
 * reference is generated from the Hyprland 0.57 Lua API, the dispatcher and
 * event tables, the selector grammar and the four layout pages.
 * @module dsh-hyprland/help
 */

/** Layouts available in Hyprland 0.57. */
export const LAYOUTS = ['dwindle', 'master', 'scrolling', 'monocle']

/** Coordinate model reference. */
export const COORDINATE_HELP = [
  '# Coordinates',
  '',
  'Every coordinate in this plugin is a logical layout pixel: the same space as',
  'window .at/.size, hyprctl cursorpos and Hyprland dispatchers.',
  '',
  '- Monitor logical box = {x, y, width/scale, height/scale} (transform 90/270 swaps w/h).',
  '- hypr_capture returns frame {x,y,w,h} at scale 1, so image pixel (px,py) is layout (frame.x+px, frame.y+py).',
  '- hypr_input accepts absolute {x,y}, or {window|monitor, fx, fy} with fractions 0..1 (default 0.5).',
  '- The virtual pointer normalizes absolute input over the union of all monitor boxes.',
].join('\n')

/** Window/workspace/group/cursor dispatcher reference. */
export const DISPATCHER_HELP = [
  '# Dispatchers (hl.dsp.*)',
  '',
  'window.*: focus({window}), close({window}), kill({window}), float({window, action}),',
  'fullscreen({window, action, mode, layout_aware}), fullscreen_state({window, internal, client, action, layout_aware}),',
  'pseudo({window, action}), pin({window, action}), center({window}), move({window, ...}), resize(...),',
  'swap({window, direction|target|next|prev}), cycle_next({window, next}), tag({window, tag}), clear_tags({window}),',
  'alter_zorder({window, mode:top|bottom}), set_prop({window, prop, value}), signal({window, signal}),',
  'deny_from_group({window, action}), toggle_swallow().',
  '',
  'move variants: {direction, group_aware} | {x,y,relative} | {workspace, follow} | {monitor, follow} |',
  '{into_group} | {into_or_create_group} | {out_of_group}. resize: {x,y,relative} (floating only).',
  '',
  'workspace.*: rename({workspace, name}), change_id({workspace, id}), move({workspace?, monitor}),',
  'swap_monitors({monitor1, monitor2}), toggle_special("name").',
  '',
  'group.*: toggle({window}), next({window}), prev({window}), active({window, index}), move_window({forward}),',
  'lock({window, action} | {all, action}).',
  '',
  'cursor.*: move({x,y}), move_to_corner({corner:0-3, window?}).',
  '',
  'top-level: focus({direction|workspace|monitor|window|urgent_or_last|last, on_current_monitor?}),',
  'exec_cmd("cmd", rules?), exec_raw("cmd"), exit(), reload_config(), submap("name"), pass({window}),',
  'send_shortcut({mods, key, window?}), send_key_state({mods, key, state:down|up|repeat, window?}),',
  'layout("message"), dpms({action, monitor?}), event("data"), global("app:name"),',
  'force_renderer_reload(), force_idle(seconds), release_input_capture(), no_op().',
  '',
  'Every dispatch returns {ok=true, pass_event} or {ok=false, error, level, code}.',
].join('\n')

/** Window/workspace/layer rule reference. */
export const RULES_HELP = [
  '# Rules',
  '',
  'window rule: {name?, enabled?, match={class|title|initialclass|initialtitle|pid|address|tag|',
  'floating|tiled|fullscreen|focus|workspace}, <effects>}',
  'static effects: float, tile, center, pin, pseudo, fullscreen, maximize, monitor, workspace, move, size,',
  'no_initial_focus, no_close_for, suppress_event, scrolling_width, group, content.',
  'dynamic effects: opacity, rounding, border_size, border_color, no_blur, no_shadow, no_dim, no_anim, no_glow,',
  'no_focus, no_follow_mouse, no_max_size, stay_focused, focus_on_activate, idle_inhibit, keep_aspect_ratio,',
  'min_size, max_size, animation, immediate, no_vrr, render_unfocused, xray, tag, persistent_size, tonemap.',
  'Window rules registered at runtime are applied to existing windows immediately.',
  '',
  'workspace rule: {workspace, layout?, layout_opts?, monitor?, default?, persistent?, animation?,',
  'gaps_in?, gaps_out?, float_gaps?, border_size?, decorate?, no_border?, no_rounding?, no_shadow?, default_name?}',
  'layout_opts: scrolling {direction}, master {orientation}.',
  '',
  'layer rule: {name?, match={namespace}, <effects>}  (blur, ignorealpha, ignorezero, ...)',
  'monitor rule: use hypr_monitor configure.',
].join('\n')

/** Event reference. */
export const EVENT_HELP = [
  '# Events (socket2 / hl.on)',
  '',
  'openwindow>>ADDRESS,WORKSPACE,CLASS,TITLE      closewindow>>ADDRESS',
  'activewindow>>CLASS,TITLE                      activewindowv2>>ADDRESS',
  'windowtitlev2>>ADDRESS,TITLE                   movewindowv2>>ADDRESS,WORKSPACE,NAME',
  'workspacev2>>ADDRESS,NAME                      createworkspacev2>>ADDRESS,NAME',
  'destroyworkspacev2>>ADDRESS,NAME               moveworkspacev2>>ADDRESS,NAME,MONITOR',
  'focusedmonv2>>MONITOR,WORKSPACE                activespecialv2>>ADDRESS,NAME,MONITOR',
  'fullscreen>>0|1                                changefloatingmode>>ADDRESS,0|1',
  'pin>>ADDRESS,0|1                               urgent>>ADDRESS',
  'openlayer>>NAMESPACE                           closelayer>>NAMESPACE',
  'submap>>NAME                                   monitoraddedv2>>ID,NAME,DESCRIPTION',
  'monitorremovedv2>>ID,NAME,DESCRIPTION          configreloaded>>',
  'custom>>NAME DATA',
  '',
  'Lua-only events (hl.on): window.open/open_early/close/destroy/kill/active/urgent/title/class/pin/',
  'fullscreen/minimize/floating/update_state/update_rules/move_to_workspace/bell, workspace.active/created/',
  'removed/move_to_monitor/special_active, monitor.added/removed/focused/layout_changed, layer.opened/closed,',
  'config.reloaded/unload/props_refreshed, hyprland.start/shutdown, input.keyboard.key, keybinds.submap,',
  'screenshare.state, gesture.*',
].join('\n')

/** Selector reference. */
export const SELECTOR_HELP = [
  '# Selectors',
  '',
  'Windows: activewindow (default), floating, tiled, address:0x..., pid:N, stableid:N,',
  'class:REGEX, title:REGEX, initialclass:REGEX, initialtitle:REGEX, tag:NAME.',
  'Prefix a regex with negative: to invert it. Hyprland uses RE2.',
  'Workspaces: 1, name, previous, previous_per_monitor, special, special:name, filters (r[2-4], m[DP-1], w[t2-4], ...).',
].join('\n')

/** Layout reference. */
export const LAYOUT_HELP = [
  '# Layouts',
  '',
  'scrolling (config category scrolling: column_width, fullscreen_on_one_column, focus_fit_method, follow_focus,',
  'follow_min_visible, explicit_column_widths, wrap_focus, wrap_swapcol, direction)',
  'messages: center, colresize <rel|abs|+conf|-conf|"all N">, consume, consume_or_expel prev|next, expel,',
  'fit active|visible|all|toend|tobeg|expand, fit_into_view, focus <dir>, inhibit_scroll [bool],',
  'move <±px|±col>, promote, swapcol l|r.',
  'workspace rule layout_opts.direction; window rule scrolling_width.',
  'Layout-handled fullscreen: fullscreen with layout_aware=true (default).',
  '',
  'dwindle (config dwindle: force_split, preserve_split, smart_split, smart_resizing, split_width_multiplier,',
  'use_active_for_splits, default_split_ratio, split_bias, precise_mouse_move, permanent_direction_override)',
  'messages: movetoroot [window] [unstable], preselect l|r|u|d, rotatesplit [±90], splitratio <float|±float> [exact],',
  'swapsplit, togglesplit.',
  '',
  'master (config master: mfact, new_status, new_on_top, new_on_active, orientation, allow_small_split,',
  'smart_resizing, drop_at_cursor, always_keep_position, focus_master_on_close)',
  'messages: addmaster, removemaster, cyclenext|cycleprev [loop|noloop], focusmaster [master|auto|previous],',
  'mfact <float|±float|exact N>, orientationleft|right|top|bottom|center|next|prev|cycle <list>,',
  'rollnext, rollprev, swapnext|swapprev [loop|noloop], swapwithmaster [master|child|auto] [ignoremaster].',
  'workspace rule layout_opts.orientation.',
  '',
  'monocle messages: cyclenext, cycleprev.',
  '',
  'custom layouts: hl.layout.register("name", { recalculate = function(ctx) ... end, layout_msg? }) via hypr_lua,',
  'then select with layout "lua:name".',
].join('\n')

/** Computer-use loop reference. */
export const COMPUTER_HELP = [
  '# Computer use',
  '',
  'Loop: look -> identify -> act -> verify.',
  '',
  'Act first: hypr_act performs the desktop action itself (volume, media, backlight,',
  '  touchpad, notifications, wallpaper, colour pick, screenshot, launcher, zoom,',
  '  lock/suspend/power) against the installed backend, so no keybinding is needed.',
  '',
  'Read:',
  '- hypr_state: what exists (windows, workspaces, monitors, focus, layers).',
  '- hypr_overview: every visible window as one labelled contact sheet.',
  '- hypr_a11y: roles, labels, editable text and exact rectangles from AT-SPI',
  '  (window-relative rects joined with the window or layer origin).',
  '- hypr_look: pixels, magnified with a labelled grid and a pointer crosshair.',
  '- hypr_pixel: the exact composited colour at a point or over a rectangle.',
  '- hypr_bar: bar layers and their module labels, read through AT-SPI.',
  '- hypr_keys: discovery only - what the user config happens to bind (custom scripts).',
  '',
  'Mapping from a look image back to a click:',
  '  layout x = frame.x + imageX / scale',
  '  layout y = frame.y + imageY / scale',
  '  scale = pixelRatio * zoom (reported by every look)',
  '',
  'Act: hypr_input (click/double/right/middle/drag/scroll/key/text),',
  'hypr_a11y action:"activate" to click an accessible element center, or',
  'hypr_a11y action:"set-text" to write into an editable element directly.',
  '',
  'Verify: hypr_a11y state changed, hypr_pixel colour changed, hypr_events',
  'fired, hypr_wait settled, or hypr_look shows new pixels. A click alone',
  'proves nothing.',
  '',
  'Accessibility per application: hypr_exec env {GTK_MODULES:"gail:atk-bridge"}',
  'for GTK, {QT_LINUX_ACCESSIBILITY_ALWAYS_ON:"1"} for Qt, and',
  'accessibility.force_disabled=0 for Firefox.',
].join('\n')

/** Pointer event reference: what can be injected and what cannot. */
export const POINTER_HELP = [
  '# Pointer events',
  '',
  'Wayland pointer events: motion (relative), motion_absolute (warp), button',
  ' (0x110..0x11f), axis (vertical/horizontal), axis_source (wheel/finger/',
  ' continuous/wheel_tilt), axis_stop, axis_discrete, frame. All of them can',
  ' be injected; axis_value120 (hi-res) is not in this protocol, and swipe,',
  ' pinch and hold cannot be injected at all (read them with hypr_events).',
  '',
  'hypr_input: kind:"move" with dx/dy (relative) or at (warp); kind:"scroll"',
  ' with dx/dy, steps, axis, source, value, stop, intervalMs; kind:"click" with',
  ' button/count/modifiers/clearDrag; kind:"down"/"up" to hold; kind:"drag"',
  ' to press, move and release; kind:"clear-drag" to cancel a stuck drag.',
  '',
  'Binds: a mouse: key only receives pointer events with mouse=true (the bind',
  ' tool adds it), mouse_down/up are the vertical wheel, mouse_left/right the',
  ' horizontal one, and a wheel bind fires only for axis_source wheel. The',
  ' binds:scroll_event_delay (300 ms) needs intervalMs 350+ to fire a wheel',
  ' bind.',
  '',
  'Read the live surface with hypr_state what:["pointer"].',
].join('\n')

/** Everything, keyed by topic. */
export const HELP = {
  computer: COMPUTER_HELP,
  pointer: POINTER_HELP,
  coordinates: COORDINATE_HELP,
  dispatchers: DISPATCHER_HELP,
  rules: RULES_HELP,
  events: EVENT_HELP,
  selectors: SELECTOR_HELP,
  layouts: LAYOUT_HELP,
}
