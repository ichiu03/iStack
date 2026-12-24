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
rm "$note"; mkdir "$note"; out="$(ta)"; rc=$?
check "a note it can't write doesn't stop the call, and says so" \
  '[ $rc -eq 0 ] && [[ "$out" == *"iStack can'"'"'t show this call"* ]] && [[ "$out" == *"> Yes, print too"* ]] && [ -z "$(ls "$note")" ]'
exit $fail
