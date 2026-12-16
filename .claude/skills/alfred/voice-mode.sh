#!/usr/bin/env bash
# Read or set Alfred's voice mode. The setting lives outside the repo, in ~/.istack/settings
# (override with ISTACK_SETTINGS), as a `voice=on|off` line among other `key=value` lines; the
# future UI toggle writes the same line.
# Usage: voice-mode.sh            prints on, off, or unset (exit 3 when unset or unreadable)
#        voice-mode.sh on|off     saves the setting
set -euo pipefail
file="${ISTACK_SETTINGS:-$HOME/.istack/settings}"

case "${1:-}" in
  "")
    val="$( [ -f "$file" ] && sed -n 's/^voice=//p' "$file" | tail -1 || true)"
    case "$val" in on|off) echo "$val" ;; *) echo unset; exit 3 ;; esac ;;
  on|off)
    mkdir -p "$(dirname "$file")"
    tmp="$(mktemp "$file.XXXXXX")"
    { [ -f "$file" ] && grep -v '^voice=' "$file" || true; echo "voice=$1"; } > "$tmp"
    mv "$tmp" "$file"
    echo "$1" ;;
  *) echo "usage: voice-mode.sh [on|off]" >&2; exit 2 ;;
esac
