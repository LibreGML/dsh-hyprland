#!/usr/bin/env bash
# Validate pointer injection inside an isolated nested Hyprland session.
#
#   scripts/nested-test.sh
#
# The nested compositor opens as a window in the current session, the script
# waits for its sockets, moves the nested cursor, clicks, then shuts it down.
set -euo pipefail

RUNTIME="$XDG_RUNTIME_DIR"
if [ -z "$RUNTIME" ]; then
  RUNTIME="/run/user/$(id -u)"
fi
CONFIG="/tmp/dsh-hyprland-nested.lua"
LOG="/tmp/dsh-hyprland-nested.log"

cat > "$CONFIG" <<'LUA'
hl.monitor({ output = "", mode = "preferred", position = "auto", scale = 1 })
hl.config({
  general = { gaps_in = 0, gaps_out = 0, border_size = 1, layout = "dwindle" },
  decoration = { rounding = 0, blur = { enabled = false }, shadow = { enabled = false } },
  misc = { disable_hyprland_logo = true, disable_splash_rendering = true },
  input = { kb_layout = "us" },
})
LUA

before_hypr=$(ls "$RUNTIME/hypr" 2>/dev/null || true)
before_wayland=$(ls "$RUNTIME"/wayland-* 2>/dev/null || true)

env XDG_RUNTIME_DIR="$RUNTIME" setsid nohup Hyprland --config "$CONFIG" >"$LOG" 2>&1 &
pid=$!
sleep 4

after_hypr=$(ls "$RUNTIME/hypr" 2>/dev/null || true)
signature=$(comm -13 <(echo "$before_hypr" | sort) <(echo "$after_hypr" | sort) | head -1 || true)
if [ -z "$signature" ]; then
  echo "nested Hyprland did not start; see $LOG" >&2
  kill "$pid" 2>/dev/null || true
  exit 1
fi

after_wayland=$(ls "$RUNTIME"/wayland-* 2>/dev/null || true)
display=$(comm -13 <(echo "$before_wayland" | sort) <(echo "$after_wayland" | sort) | grep -E 'wayland-[0-9]+$' | head -1 | xargs -r basename)
if [ -z "$display" ]; then
  echo "nested Wayland socket not found" >&2
  kill "$pid" 2>/dev/null || true
  exit 1
fi

node "$(dirname "$0")/nested-pointer.mjs" "$signature" "$display"
status=$?
kill "$pid" 2>/dev/null || true
sleep 1
rm -rf "$RUNTIME/hypr/$signature"
exit $status
