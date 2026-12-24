#!/usr/bin/env bash
# The answers the user typed in iStack to this repo's open questions, in the main copy of the repo and
# every worktree of it, which is where the app looks too. The app only ever adds to
# `answers.md` in a drafts folder; this script only ever adds to `taken.txt` beside it, the ids of the
# answers already put to use. Neither writes the other's file, so both may write at the same moment.
# An answer is printed until it is taken, and only once its last line ("End <id>") is there.
# Usage: typed-answers.sh                   prints the answers not taken yet, each under its id
#        typed-answers.sh --taken <id>...   marks them as used, once each is saved on its draft
#        typed-answers.sh --folders         prints every drafts folder, finished or not
# Each run also notes which copy of the repo the call is in, one line in ~/.istack/call-checkout (beside
# ISTACK_SETTINGS), because the app can't know that by itself: it is how it finds these drafts.
set -euo pipefail

top="$(git rev-parse --show-toplevel)"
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

# Every drafts folder of the main copy and its worktrees. A link isn't followed, as in the app: worktrees
# may share one `.alfred` by a link, and an answer in it would be printed for each.
folders() {
  local copy dir
  { printf '%s\n' "$main"; git worktree list --porcelain | sed -n 's/^worktree //p'; } | LC_ALL=C awk '!seen[$0]++' |
    while IFS= read -r copy; do
      [ ! -L "$copy/.alfred" ] && [ ! -L "$copy/.alfred/drafts" ] || continue
      for dir in "$copy/.alfred/drafts"/*/; do
        [ -L "${dir%/}" ] || printf '%s\n' "${dir%/}"
      done
    done
}
# A folder as the call names it: from the top of the copy it is in, or in full when it is another's.
shown() { printf '%s' "${1#"$top"/}"; }

# The whole entries of an answers file that its taken.txt doesn't have, one after another. In the C
# locale, since an entry cut short inside a letter of several bytes stops macOS's awk in any other.
waiting() {
  local taken="$1/taken.txt"
  [ -f "$taken" ] || taken=/dev/null
  LC_ALL=C awk 'FILENAME != ARGV[2] { used[$1] = 1; next }
       /^## [0-9a-f]+ / { id = $2; text = $0; next }
       id != "" { text = text "\n" $0 }
       id != "" && $0 == "End " id { if (!(id in used)) print text; id = "" }' "$taken" "$1/answers.md"
}

case "${1:-}" in
  "")
    found=""
    while IFS= read -r dir; do
      [ -f "$dir/answers.md" ] || continue
      # One that can't be read doesn't keep the others from the call.
      new="$(waiting "$dir")" || { echo "couldn't read $(shown "$dir")/answers.md" >&2; continue; }
      [ -z "$new" ] || { found=1; printf '%s\n%s\n\n' "In $(shown "$dir"):" "$new"; }
    done < <(folders)
    [ -n "$found" ] || echo "no typed answers waiting" ;;
  --folders)
    folders | while IFS= read -r dir; do printf '%s\n' "$(shown "$dir")"; done ;;
  --taken)
    shift; [ $# -gt 0 ] || { echo "--taken needs an answer's id" >&2; exit 2; }
    for id in "$@"; do
      [[ "$id" =~ ^[0-9a-f]{8}$ ]] || { echo "not an answer's id: $id" >&2; exit 2; }
      dir=""
      while IFS= read -r one; do
        if LC_ALL=C grep -qxs "End $id" "$one/answers.md"; then dir="$one"; fi
      done < <(folders)
      [ -n "$dir" ] || { echo "no typed answer $id" >&2; exit 1; }
      LC_ALL=C grep -qxs "$id" "$dir/taken.txt" || printf '%s\n' "$id" >> "$dir/taken.txt"
    done ;;
  *) echo "usage: typed-answers.sh [--taken <id>... | --folders]" >&2; exit 2 ;;
esac
