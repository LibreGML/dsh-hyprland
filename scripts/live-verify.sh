#!/usr/bin/env bash
# Strict verification against the running production Hyprland session.
#
#   scripts/live-verify.sh [--keep]
#
# Every scenario checks the real compositor state (activewindow, j/clients,
# wpctl, the clipboard read back, the launcher output) and the baseline is
# restored afterwards. Exit code is 0 only when every check passed.
set -euo pipefail
cd "$(dirname "$0")/.."
exec node scripts/live-verify.mjs "$@"
