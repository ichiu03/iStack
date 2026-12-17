#!/usr/bin/env bash
# Tests voice-mode.sh against a temp settings file (ISTACK_SETTINGS), never the real one.
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
t="$(mktemp -d)"; trap 'rm -rf "$t"' EXIT
export ISTACK_SETTINGS="$t/sub/settings"
vm() { "$here/voice-mode.sh" "$@" 2>&1; }
fail=0
check() { if eval "$2"; then echo "PASS $1"; else echo "FAIL $1"; fail=1; fi; }

out="$(vm)"; rc=$?
check "missing file reads as unset (exit 3)" '[ $rc -eq 3 ] && [ "$out" = unset ]'
vm on >/dev/null
check "on creates the folder and file" '[ -f "$ISTACK_SETTINGS" ] && grep -qx "voice=on" "$ISTACK_SETTINGS"'
out="$(vm)"; rc=$?
check "reads on" '[ $rc -eq 0 ] && [ "$out" = on ]'
printf 'budget=200\nvoice=on\n' > "$ISTACK_SETTINGS"
vm off >/dev/null; out="$(vm)"
check "off replaces the value and keeps other settings" '[ "$out" = off ] && grep -qx "budget=200" "$ISTACK_SETTINGS" && [ "$(grep -c "^voice=" "$ISTACK_SETTINGS")" = 1 ]'
before="$(cat "$ISTACK_SETTINGS")"; out="$(vm maybe)"; rc=$?
check "bad argument is rejected and the file is unchanged" '[ $rc -eq 2 ] && [ "$(cat "$ISTACK_SETTINGS")" = "$before" ]'
printf 'voice=loud\n' > "$ISTACK_SETTINGS"; out="$(vm)"; rc=$?
check "bad stored value reads as unset" '[ $rc -eq 3 ] && [ "$out" = unset ]'
printf 'budget=200\n' > "$ISTACK_SETTINGS"; out="$(vm)"; rc=$?
check "file without a voice line reads as unset" '[ $rc -eq 3 ] && [ "$out" = unset ]'
printf 'agent.codex=off\neffort=high\nfuture.key=1\nvoice=off\nagent.devin=on\n' > "$ISTACK_SETTINGS"
vm on >/dev/null; out="$(vm)"
check "on keeps the app's agent and effort lines and unknown lines" '[ "$out" = on ] && [ "$(grep -v "^voice=" "$ISTACK_SETTINGS")" = "$(printf "agent.codex=off\neffort=high\nfuture.key=1\nagent.devin=on")" ]'
printf 'voice=off\neffort=low\nagent.codex=on\n' > "$ISTACK_SETTINGS"; out="$(vm)"
check "agent and effort lines don't change what voice reads" '[ "$out" = off ]'
lock="$ISTACK_SETTINGS.lock"
printf 'effort=high\n' > "$ISTACK_SETTINGS"; mkdir "$lock"
"$here/voice-mode.sh" on >/dev/null 2>&1 & pid=$!
sleep 0.3; waited="$(cat "$ISTACK_SETTINGS")"; rmdir "$lock"; wait $pid; rc=$?
check "on waits while another writer holds the lock" '[ "$waited" = effort=high ] && [ $rc -eq 0 ] && [ "$(cat "$ISTACK_SETTINGS")" = "$(printf "effort=high\nvoice=on")" ]'
check "on releases the lock" '[ ! -e "$lock" ]'
mkdir "$lock"; touch -t 202001010000 "$lock"
vm off >/dev/null; rc=$?; out="$(vm)"
check "on|off breaks a lock left by a crashed writer" '[ $rc -eq 0 ] && [ "$out" = off ] && [ ! -e "$lock" ]'
printf 'voice=off\n' > "$ISTACK_SETTINGS"; mkdir "$lock"; touch "$lock/stray"; touch -t 202001010000 "$lock"
out="$(ISTACK_SETTINGS_LOCK_WAIT=1 vm on)"; rc=$?; after="$(cat "$ISTACK_SETTINGS")"
check "a stale lock it can't remove fails at the deadline and leaves the lock and file alone" '[ $rc -eq 1 ] && [ -e "$lock/stray" ] && [ "$after" = voice=off ]'
rm -rf "$lock"
exit $fail
