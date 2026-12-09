#!/usr/bin/env bash
# Fetch the newest source of every upstream project this plugin drives.
#
#   scripts/fetch-ecosystem.sh [--proxy URL]
#
# `docs/ecosystem/` holds clones of the projects whose behaviour this plugin has
# to match: GTK, Qt, Electron, Firefox, Wayland, Hyprland and the tools it calls.
# They are .gitignore'd because they are gigabytes of somebody else's source, read
# on demand while implementing — never part of this package.
#
# A clone is updated with `git pull --ff-only`, so a diverged clone STOPS with
# FAILED instead of a merge commit nobody asked for. A clone on a detached HEAD
# (a release tag) has no branch to pull, so its tags are fetched instead.
#
# The default proxy is the local one this machine runs (7897); pass `--proxy ""`
# to go direct. Exit code is 0 only when every clone was updated or was current.
set -euo pipefail
cd "$(dirname "$0")/.."

PROXY="http://127.0.0.1:7897"
while [ $# -gt 0 ]; do
  case "$1" in
    --proxy) PROXY="${2:-}"; shift 2 ;;
    --no-proxy) PROXY=""; shift ;;
    -h|--help) sed -n '2,18p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

if [ -n "$PROXY" ]; then
  export http_proxy="$PROXY" https_proxy="$PROXY" ALL_PROXY="$PROXY"
  echo "proxy: $PROXY"
else
  echo "proxy: none (direct)"
fi
# A credential prompt would hang an unattended run.
export GIT_TERMINAL_PROMPT=0

cd docs/ecosystem
updated=0
current=0
failed=0
for dir in */; do
  name="${dir%/}"
  [ -d "$dir/.git" ] || continue
  branch=$(git -C "$name" rev-parse --abbrev-ref HEAD 2>/dev/null || echo "?")
  if [ "$branch" = "HEAD" ]; then
    # Detached at a tag: there is no branch to pull, so the tags move instead.
    if git -C "$name" fetch --prune --tags 2>/dev/null; then
      echo "TAGS     $name (detached)"
      current=$((current + 1))
    else
      echo "FAILED   $name (detached): fetch failed"
      failed=$((failed + 1))
    fi
    continue
  fi
  before=$(git -C "$name" rev-parse HEAD 2>/dev/null || echo "")
  # --ff-only: a diverged clone is reported, never merged behind the maintainer.
  if output=$(git -C "$name" pull --ff-only --prune 2>&1); then
    after=$(git -C "$name" rev-parse HEAD 2>/dev/null || echo "")
    if [ "$before" = "$after" ]; then
      echo "CURRENT  $name ($branch)"
      current=$((current + 1))
    else
      echo "UPDATED  $name ($branch) ${before:0:8} -> ${after:0:8}"
      updated=$((updated + 1))
    fi
  else
    echo "FAILED   $name ($branch): $(printf '%s' "$output" | tail -2 | tr '\n' ' ' | cut -c1-160)"
    failed=$((failed + 1))
  fi
done

echo "updated=$updated current=$current failed=$failed"
[ "$failed" -eq 0 ]
