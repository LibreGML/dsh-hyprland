#!/usr/bin/env bash
set -euo pipefail
RUNTIME="${XDG_RUNTIME_DIR:-}"
if [ -z "$RUNTIME" ]; then RUNTIME="/run/user/$(id -u)"; fi
CONFIG=/tmp/dsh-scrollprobe.lua
LOG=/tmp/dsh-scrollprobe.log
cat > "$CONFIG" <<'LUA'
hl.monitor({ output = "", mode = "preferred", position = "auto", scale = 1 })
hl.config({
  general = { gaps_in = 0, gaps_out = 0, border_size = 1, layout = "dwindle" },
  decoration = { rounding = 0, blur = { enabled = false }, shadow = { enabled = false } },
  misc = { disable_hyprland_logo = true, disable_splash_rendering = true },
})
LUA
before_hypr=$(ls "$RUNTIME/hypr" 2>/dev/null || true)
before_wayland=$(ls "$RUNTIME"/wayland-* 2>/dev/null || true)
env XDG_RUNTIME_DIR="$RUNTIME" setsid nohup Hyprland --config "$CONFIG" >"$LOG" 2>&1 &
pid=$!
sleep 4
after_hypr=$(ls "$RUNTIME/hypr" 2>/dev/null || true)
signature=$(comm -13 <(echo "$before_hypr" | sort) <(echo "$after_hypr" | sort) | head -1 || true)
after_wayland=$(ls "$RUNTIME"/wayland-* 2>/dev/null || true)
display=$(comm -13 <(echo "$before_wayland" | sort) <(echo "$after_wayland" | sort) | grep -E 'wayland-[0-9]+$' | head -1 | xargs -r basename)
node "$(dirname "$0")/nested-scroll-probe.mjs" "$signature" "$display"
status=$?
kill "$pid" 2>/dev/null || true
sleep 1
rm -rf "$RUNTIME/hypr/$signature" "$CONFIG"
exit $status
