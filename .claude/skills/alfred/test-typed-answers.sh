#!/usr/bin/env bash
# Tests typed-answers.sh in a temp repo, with a temp ISTACK_SETTINGS; never the real ones.
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
t="$(mktemp -d "${TMPDIR:-/tmp}/alfred.XXXXXX")"; trap 'rm -rf "$t"' EXIT
t="$(cd "$t" && pwd -P)"
export ISTACK_SETTINGS="$t/home/settings"
repo="$t/my repo"; note="$t/home/call-checkout"
git init -q "$repo"; cd "$repo" || exit 1
ta() { "$here/typed-answers.sh" "$@" 2>&1; }
fail=0
check() { if eval "$2"; then echo "PASS $1"; else echo "FAIL $1"; fail=1; fi; }
# As the app writes one: a blank line, the id and time, the job, the question, the quoted answer, the end.
answer() { printf '\n## %s 2026-12-24T05:00:00.000Z\nJob: Theme\nQuestion: %s\n> %s\nEnd %s\n' "$1" "$2" "$3" "$1"; }

out="$(ta)"; rc=$?
check "says so when nothing was typed" '[ $rc -eq 0 ] && [ "$out" = "no typed answers waiting" ]'
check "notes the copy of the repo it is in" '[ "$(cat "$note")" = "$repo" ]'
one="$repo/.alfred/drafts/2026-12-24-theme"; two="$repo/.alfred/drafts/2026-12-25-search"
mkdir -p "$one" "$two" "$repo/deep"
answer aaaaaaaa "Which screens?" "All of them" > "$one/answers.md"
answer bbbbbbbb "What is slow?" "Typing" > "$two/answers.md"
out="$(cd deep && ta)"
check "prints each answer under its folder, from anywhere in the repo" \
  '[[ "$out" == *"In .alfred/drafts/2026-12-24-theme:"*"## aaaaaaaa"*"Question: Which screens?"*"> All of them"*"2026-12-25-search:"*"> Typing"* ]]'
check "an answer stays until it is taken" '[ "$(ta)" = "$out" ]'
before="$(cat "$one/answers.md")"
ta --taken aaaaaaaa; rc=$?; out="$(ta)"
check "a taken one isn't printed again, and the others are" \
  '[ $rc -eq 0 ] && [[ "$out" != *aaaaaaaa* ]] && [[ "$out" == *"> Typing"* ]]'
check "it writes only taken.txt, in that answer's folder" \
  '[ "$(cat "$one/taken.txt")" = aaaaaaaa ] && [ "$(cat "$one/answers.md")" = "$before" ] && [ ! -e "$two/taken.txt" ]'
ta --taken aaaaaaaa bbbbbbbb >/dev/null
check "taking one twice notes it once" '[ "$(cat "$one/taken.txt")" = aaaaaaaa ] && [ "$(ta)" = "no typed answers waiting" ]'
answer cccccccc "And print?" "Yes" | head -4 >> "$one/answers.md"
check "one still being written waits" '[ "$(ta)" = "no typed answers waiting" ]'
answer dddddddd "And print?" "Yes, print too" >> "$one/answers.md"; out="$(ta)"
check "one after a half-written one is printed, without that" '[[ "$out" == *"> Yes, print too"* ]] && [[ "$out" != *cccccccc* ]]'
out="$(ta --taken cccccccc)"; rc=$?
check "an answer that isn't there can't be taken" '[ $rc -eq 1 ] && [ "$out" = "no typed answer cccccccc" ]'
out="$(ta --taken "../x")"; rc=$?
check "an id that isn't one is refused" '[ $rc -eq 2 ] && [ ! -e "$repo/.alfred/drafts/x" ]'
ta --taken >/dev/null; rc=$?
check "--taken needs an id" '[ $rc -eq 2 ]'
git -c user.name=a -c user.email=a@b commit -q --allow-empty -m a; git worktree add -q "$t/tree"
(cd "$t/tree" && ta >/dev/null)
check "from a worktree it notes the copy that belongs to" '[ "$(cat "$note")" = "$repo" ]'
theirs="$t/tree/.alfred/drafts/2026-12-26-tree"; mkdir -p "$theirs"
answer eeeeeeee "Which tree?" "This one" > "$theirs/answers.md"
out="$(cd "$t/tree" && ta)"
check "a call in a worktree gets what was typed for the main copy, and says where that is" \
  '[[ "$out" == *"In $one:"*"> Yes, print too"* ]] && [[ "$out" == *"In .alfred/drafts/2026-12-26-tree:"*"> This one"* ]]'
check "a call in the main copy gets what was typed for a worktree" '[[ "$(ta)" == *"In $theirs:"*"> This one"* ]]'
check "it lists the drafts folders of all of them, to look for unfinished work in" \
  '[ "$(cd "$t/tree" && ta --folders)" = "$(printf "%s\n" .alfred/drafts/2026-12-26-tree "$one" "$two")" ]'
git worktree add -q "$t/linked"; ln -s "$repo/.alfred" "$t/linked/.alfred"
check "a worktree that shares the drafts by a link has them once" \
  '[ "$(cd "$t/linked" && ta | grep -c "Yes, print too")" = 1 ]'
ta --taken eeeeeeee; rc=$?
check "one typed for a worktree is taken there" \
  '[ $rc -eq 0 ] && [ "$(cat "$theirs/taken.txt")" = eeeeeeee ] && [[ "$(ta)" != *eeeeeeee* ]]'
inside="$repo/.worktrees/in"; git worktree add -q "$inside"; mkdir -p "$inside/.alfred/drafts/2026-12-27-in"
check "one of a worktree inside the main copy is named in full, as another copy's" \
  '[[ "$(ta --folders)" == *$'"'"'\n'"'"'"$inside/.alfred/drafts/2026-12-27-in"* ]]'
git worktree add -q "$t/before"; mv "$t/before" "$t/moved"; lost="$t/moved/.alfred/drafts/2026-12-28-moved"
mkdir -p "$lost"; answer 11111111 "Moved?" "Still here" > "$lost/answers.md"
out="$(cd "$t/moved" && ta)"
check "a call in a worktree git has lost track of gets its own" \
  '[[ "$out" == *"In .alfred/drafts/2026-12-28-moved:"*"> Still here"* ]] && [[ "$(cd "$t/moved" && ta --folders)" == *2026-12-28-moved* ]]'
(cd "$t/moved" && ta --taken 11111111) >/dev/null; rc=$?
check "and can take it" '[ $rc -eq 0 ] && [ "$(cat "$lost/taken.txt")" = 11111111 ]'
git init -q "$t/apart"; mkdir -p "$t/elsewhere/drafts/2026-12-29-far"; ln -s "$t/elsewhere" "$t/apart/.alfred"
answer 22222222 "Far?" "Yes, far" > "$t/elsewhere/drafts/2026-12-29-far/answers.md"
check "a call whose own drafts are elsewhere by a link gets them" '[[ "$(cd "$t/apart" && ta)" == *"> Yes, far"* ]]'
(cd "$repo" && ta >/dev/null)
# A full disk can cut an entry inside a letter. In a UTF-8 locale macOS's awk stops there.
cut="$repo/.alfred/drafts/2026-12-22-cut"; mkdir "$cut"
{ answer ffffffff "Which place?" "caf" | head -4; printf '> caf\303'; answer abababab "And then?" "Go on"; } > "$cut/answers.md"
out="$(LC_ALL=en_US.UTF-8 ta)"; rc=$?
check "an entry cut inside a letter keeps no other from the call" \
  '[ $rc -eq 0 ] && [[ "$out" == *"> Go on"*"> Yes, print too"* ]] && [[ "$out" != *ffffffff* ]]'
(export LC_ALL=en_US.UTF-8; ta --taken abababab) >/dev/null; rc=$?
check "and one after it can be taken" '[ $rc -eq 0 ] && [ "$(cat "$cut/taken.txt")" = abababab ]'
chmod 000 "$cut/answers.md"; out="$(ta)"; rc=$?; chmod 600 "$cut/answers.md"
check "a file it may not read is named, and keeps no other from the call" \
  '[ $rc -eq 0 ] && [[ "$out" == *"couldn'"'"'t read .alfred/drafts/2026-12-22-cut/answers.md"*"> Yes, print too"* ]]'
rm "$note"; mkdir "$note"; out="$(ta)"; rc=$?
check "a note it can't write doesn't stop the call, and says so" \
  '[ $rc -eq 0 ] && [[ "$out" == *"iStack can'"'"'t show this call"* ]] && [[ "$out" == *"> Yes, print too"* ]] && [ -z "$(ls "$note")" ]'
exit $fail
