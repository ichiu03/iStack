#!/usr/bin/env bash
# The answers the user typed in iStack to this repo's open questions. The app only ever adds to
# `answers.md` in a drafts folder; this script only ever adds to `taken.txt` beside it, the ids of the
# answers already put to use. Neither writes the other's file, so both may write at the same moment.
# An answer is printed until it is taken, and only once its last line ("End <id>") is there.
# Usage: typed-answers.sh                   prints the answers not taken yet, each under its id
#        typed-answers.sh --taken <id>...   marks them as used, once each is saved on its draft
# Each run also notes which copy of the repo the call is in, one line in ~/.istack/call-checkout (beside
# ISTACK_SETTINGS), because the app can't know that by itself: it is how it finds these drafts.
set -euo pipefail

top="$(git rev-parse --show-toplevel)"
drafts="$top/.alfred/drafts"
shopt -s nullglob

# The main copy, not this worktree of it, which may be gone tomorrow; the app finds worktrees from it.
main="$(dirname "$(cd "$top" && cd "$(git rev-parse --git-common-dir)" && pwd -P)")"
[ -d "$main/.git" ] || main="$top"
note="$(dirname "${ISTACK_SETTINGS:-$HOME/.istack/settings}")/call-checkout"
if [ "$(cat "$note" 2>/dev/null || true)" != "$main" ]; then
  # A call goes on without it: the app then shows nothing of it, and says so here.
  { [ ! -d "$note" ] && mkdir -p "$(dirname "$note")" && tmp="$(mktemp "$note.XXXXXX")" && printf '%s\n' "$main" > "$tmp" &&
    mv "$tmp" "$note"; } 2>/dev/null || echo "couldn't write $note: iStack can't show this call" >&2
fi

# The whole entries of an answers file that its taken.txt doesn't have, one after another.
waiting() {
  local taken="$1/taken.txt"
  [ -f "$taken" ] || taken=/dev/null
  awk 'FILENAME != ARGV[2] { used[$1] = 1; next }
       /^## [0-9a-f]+ / { id = $2; text = $0; next }
       id != "" { text = text "\n" $0 }
       id != "" && $0 == "End " id { if (!(id in used)) print text; id = "" }' "$taken" "$1/answers.md"
}

case "${1:-}" in
  "")
    found=""
    for file in "$drafts"/*/answers.md; do
      dir="$(dirname "$file")"; new="$(waiting "$dir")"
      [ -z "$new" ] || { found=1; printf '%s\n%s\n\n' "In ${dir#"$top"/}:" "$new"; }
    done
    [ -n "$found" ] || echo "no typed answers waiting" ;;
  --taken)
    shift; [ $# -gt 0 ] || { echo "--taken needs an answer's id" >&2; exit 2; }
    for id in "$@"; do
      [[ "$id" =~ ^[0-9a-f]{8}$ ]] || { echo "not an answer's id: $id" >&2; exit 2; }
      dir=""
      for file in "$drafts"/*/answers.md; do
        if grep -qx "End $id" "$file"; then dir="$(dirname "$file")"; fi
      done
      [ -n "$dir" ] || { echo "no typed answer $id" >&2; exit 1; }
      grep -qx "$id" "$dir/taken.txt" 2>/dev/null || printf '%s\n' "$id" >> "$dir/taken.txt"
    done ;;
  *) echo "usage: typed-answers.sh [--taken <id>...]" >&2; exit 2 ;;
esac
