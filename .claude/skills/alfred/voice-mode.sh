#!/usr/bin/env bash
# Read or set Alfred's voice mode. The setting lives outside the repo, in ~/.istack/settings
# (override with ISTACK_SETTINGS), as a `voice=on|off` line among other `key=value` lines; the
# app's toggle (through the engine) writes the same file. Every writer holds the `<file>.lock`
# file while it reads, changes and swaps the file in, so neither drops the other's line. The lock
# is created with noclobber, which bash opens with O_EXCL; not with the `mkdir` command, because
# uutils coreutils' mkdir reports success when the folder appears between its check and its create.
# An older writer's lock folder counts as held too. The timings match engine/src/settings.ts: a
# lock older than 5 s is a crashed writer's and is broken; after 10 s of waiting
# (ISTACK_SETTINGS_LOCK_WAIT, for tests) the write fails rather than go ahead unlocked. Breaking a
# stale lock is best-effort: two writers breaking one at once could both go on.
# Usage: voice-mode.sh            prints on, off, or unset (exit 3 when unset or unreadable)
#        voice-mode.sh on|off     saves the setting
set -euo pipefail
file="${ISTACK_SETTINGS:-$HOME/.istack/settings}"
lock="$file.lock"

mtime() { stat -c %Y "$1" 2>/dev/null || stat -f %m "$1" 2>/dev/null; }  # GNU, then BSD/macOS
remove_lock() { rm -f "$lock" 2>/dev/null || rmdir "$lock" 2>/dev/null; }  # file, or an old folder
take_lock() {
  local deadline=$(( $(date +%s) + ${ISTACK_SETTINGS_LOCK_WAIT:-10} )) m
  until (set -C; : > "$lock") 2>/dev/null; do
    if [ "$(date +%s)" -gt "$deadline" ]; then
      echo "voice-mode.sh: can't take $lock (held by another writer?)" >&2; exit 1
    fi
    m="$(mtime "$lock")" || m=""
    # A stale lock that can't be removed (not empty, say) still ends at the deadline.
    if ! { [ -n "$m" ] && [ $(( $(date +%s) - m )) -gt 5 ] && remove_lock; }; then
      sleep 0.01
    fi
  done
  locked=1
}

case "${1:-}" in
  "")
    val="$( [ -f "$file" ] && sed -n 's/^voice=//p' "$file" | tail -1 || true)"
    case "$val" in on|off) echo "$val" ;; *) echo unset; exit 3 ;; esac ;;
  on|off)
    mkdir -p "$(dirname "$file")"
    tmp=""; locked=""
    trap 'rm -f "$tmp"; [ -z "$locked" ] || rm -f "$lock"' EXIT
    take_lock
    tmp="$(mktemp "$file.XXXXXX")"
    { [ -f "$file" ] && grep -v '^voice=' "$file" || true; echo "voice=$1"; } > "$tmp"
    mv "$tmp" "$file"
    echo "$1" ;;
  *) echo "usage: voice-mode.sh [on|off]" >&2; exit 2 ;;
esac
