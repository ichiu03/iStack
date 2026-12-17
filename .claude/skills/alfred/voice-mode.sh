#!/usr/bin/env bash
# Read or set Alfred's voice mode. The setting lives outside the repo, in ~/.istack/settings
# (override with ISTACK_SETTINGS), as a `voice=on|off` line among other `key=value` lines; the
# app's toggle (through the engine) writes the same file. Every writer holds the `<file>.lock`
# folder while it reads, changes and swaps the file in, so neither drops the other's line. The
# timings match engine/src/settings.ts: a lock older than 5 s is a crashed writer's and is broken;
# after 10 s of waiting the write fails rather than go ahead unlocked.
# Usage: voice-mode.sh            prints on, off, or unset (exit 3 when unset or unreadable)
#        voice-mode.sh on|off     saves the setting
set -euo pipefail
file="${ISTACK_SETTINGS:-$HOME/.istack/settings}"
lock="$file.lock"

mtime() { stat -c %Y "$1" 2>/dev/null || stat -f %m "$1" 2>/dev/null; }  # GNU, then BSD/macOS
take_lock() {
  local deadline=$(( $(date +%s) + 10 )) m
  until mkdir "$lock" 2>/dev/null; do
    m="$(mtime "$lock")" || m=""
    if [ -n "$m" ] && [ $(( $(date +%s) - m )) -gt 5 ]; then
      rmdir "$lock" 2>/dev/null || true  # stale
    elif [ "$(date +%s)" -gt "$deadline" ]; then
      echo "voice-mode.sh: $lock is held by another writer" >&2; exit 1
    else
      sleep 0.01
    fi
  done
}

case "${1:-}" in
  "")
    val="$( [ -f "$file" ] && sed -n 's/^voice=//p' "$file" | tail -1 || true)"
    case "$val" in on|off) echo "$val" ;; *) echo unset; exit 3 ;; esac ;;
  on|off)
    mkdir -p "$(dirname "$file")"
    take_lock
    tmp=""; trap 'rm -f "$tmp"; rmdir "$lock" 2>/dev/null || true' EXIT
    tmp="$(mktemp "$file.XXXXXX")"
    { [ -f "$file" ] && grep -v '^voice=' "$file" || true; echo "voice=$1"; } > "$tmp"
    mv "$tmp" "$file"
    echo "$1" ;;
  *) echo "usage: voice-mode.sh [on|off]" >&2; exit 2 ;;
esac
