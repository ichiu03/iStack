#!/usr/bin/env bash
# Tests file-drafts.sh against a fake `gh`, so nothing reaches GitHub. Prints PASS or FAIL lines.
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
t="$(mktemp -d "${TMPDIR:-/tmp}/alfred.XXXXXX")"; trap 'rm -rf "$t"' EXIT
mkdir -p "$t/bin"
export ISTACK_SETTINGS="$t/settings"  # never the user's own, which may name another repo
cat > "$t/bin/gh" <<'EOF'
#!/usr/bin/env bash
# Fake gh. An issue reads as it was last written. FAKE_LABELS: labels that exist, then those in the file MORE_LABELS. FAIL_CREATE_AT: fail the Nth issue create. LABEL_FAIL: fail label list. FAKE_FILES: files on the default branch; API_FAIL: fail to look for one.
log="$GHLOG"
case "$1 $2" in
  "api repos/{owner}/{repo}/contents/"*)
    [ -n "${API_FAIL:-}" ] && { echo "error connecting to api.github.com" >&2; exit 1; }
    p="${2#*contents/}"; [ "$p" = e2e/old.d ] && { echo dir; exit 0; }
    case " ${FAKE_FILES:-} " in *" $p "*) echo file; exit 0 ;; esac
    echo "gh: Not Found (HTTP 404)" >&2; exit 1 ;;
  "label list") [ -n "${LABEL_FAIL:-}" ] && exit 1; printf '%s\n' ${FAKE_LABELS:-}; cat "${MORE_LABELS:-/dev/null}"; exit 0 ;;
  "label create") echo "LABEL_CREATE $3" >> "$log"; exit 0 ;;
  "issue create")
    c=$(( $(cat "$log.c" 2>/dev/null || echo 0) + 1 )); echo $c > "$log.c"
    [ "${FAIL_CREATE_AT:-0}" = "$c" ] && { echo "boom" >&2; exit 1; }
    n=$(( 41 + $( [ -f "$log" ] && awk '/^CREATE/ {c++} END {print c+0}' "$log" || echo 0) ))
    shift 2; title=""; body=""; labels=""
    while [ $# -gt 0 ]; do case "$1" in
      --title) title="$2"; shift 2;; --body-file) body="$(cat "$2")"; shift 2;;
      --label) labels="$labels $2"; shift 2;; *) shift;; esac; done
    printf '%s\n' "$body" > "$log.$n"
    { echo "CREATE #$n title=[$title] labels=[$labels]"; echo "$body" | sed 's/^/  | /'; } >> "$log"
    echo "https://github.com/x/y/issues/$n"; exit 0 ;;
  "issue view") cat "$log.$3" 2>/dev/null || { echo "Could not resolve to an Issue" >&2; exit 1; }; exit 0 ;;
  "issue edit") n="$3"; shift 3; [ "$1" = "--body-file" ] && cp "$2" "$log.$n" && { echo "EDIT #$n"; sed 's/^/  | /' "$2"; } >> "$log"; exit 0 ;;
esac
exit 1
EOF
chmod +x "$t/bin/gh"

draft() {  # draft <file> <title line> <body extra>
  printf -- '---\n%s\n---\n### Type\nfeature\n\n### Risk\nlow\n\n### Risk reason\nmedium: any test change\n\n### Complexity\nlow\n\n### Complexity reason\nhigh would need A, B, C, D (5)\n\n### Size\nS\n\n%s\n' "$2" "$3" > "$1"
}
all="type:feature risk:low complexity:low size:S status:triage"
run() { local log="$1"; shift; ( export PATH="$t/bin:$PATH" GHLOG="$log"; "$here/file-drafts.sh" "$@" ) 2>&1; }
fail=0
check() { if eval "$2"; then echo "PASS $1"; else echo "FAIL $1"; fail=1; fi; }
fresh() { rm -rf "$t/d" "$t"/log*; mkdir -p "$t/d"; }

fresh; draft "$t/d/01-a.md" "title: First" "Blocks #T02."; draft "$t/d/02-b.md" "title: \"Second\"" "After #T01#T01 and #T01."
out="$(FAKE_LABELS="$all" run "$t/log" "$t/d" --dryrun)"; rc=$?
check "unknown argument is rejected and files nothing" '[ $rc -ne 0 ] && [ ! -s "$t/log" ] && grep -q "unknown argument" <<< "$out"'
out="$(FAKE_LABELS="$all" run "$t/log" "$t/d")"
check "default is a dry run" '[ ! -s "$t/log" ] && grep -q "would file: First" <<< "$out"'
out="$(FAKE_LABELS="$all" run "$t/log" "$t/d" --file)"
check "files every draft with labels from the body, plus status:triage" 'grep -q "CREATE #41 title=\[First\] labels=\[ type:feature risk:low complexity:low size:S status:triage\]" "$t/log" && grep -q "CREATE #42" "$t/log"'
check "risk label comes from Risk, not Risk reason" '! grep -q "risk:medium" "$t/log"'
check "complexity label comes from Complexity, not Complexity reason" '! grep -q "complexity:high" "$t/log"'
check "quoted title loses its quotes" 'grep -q "title=\[Second\]" "$t/log"'
check "forward reference is filled in after filing" 'grep -q "Blocks #42." <<< "$(grep -A20 "EDIT #41" "$t/log")"'
check "back-to-back references are all replaced" 'grep -q "After #41#41 and #41." <<< "$(grep -A20 "CREATE #42" "$t/log")"'
out="$(FAKE_LABELS="$all" run "$t/log" "$t/d" --file)"
check "rerun after success files nothing twice" '[ "$(grep -c "^CREATE" "$t/log")" = 2 ] && grep -q "already filed #41" <<< "$out"'

fresh; draft "$t/d/01-a.md" "title: First" ""; draft "$t/d/02-b.md" "title: Second" ""
out="$(FAKE_LABELS="$all" FAIL_CREATE_AT=2 run "$t/log" "$t/d" --file)"; rc=$?
check "gh failure partway stops with an error" '[ $rc -ne 0 ] && [ "$(grep -c "^CREATE" "$t/log")" = 1 ]'
out="$(FAKE_LABELS="$all" run "$t/log" "$t/d" --file)"
check "rerun after failure skips the filed draft" '[ "$(grep -c "^CREATE" "$t/log")" = 2 ] && grep -q "already filed #41: First" <<< "$out"'

fresh; draft "$t/d/01-a.md" "title: First" ""
out="$(FAKE_LABELS="type:feature status:triage" run "$t/log" "$t/d" --file)"; rc=$?
check "missing labels are an error and file nothing" '[ $rc -ne 0 ] && ! grep -q "^CREATE" "$t/log" 2>/dev/null && grep -q "risk:low" <<< "$out"'
out="$(FAKE_LABELS="type:feature" run "$t/log" "$t/d" --file --create-labels)"
check "--create-labels creates them, then files" 'grep -q "LABEL_CREATE risk:low" "$t/log" && grep -q "LABEL_CREATE complexity:low" "$t/log" && grep -q "LABEL_CREATE size:S" "$t/log" && grep -q "^CREATE #41" "$t/log"'
out="$(LABEL_FAIL=1 run "$t/log2" "$t/d" --file)"; rc=$?
check "label list failure is an error" '[ $rc -ne 0 ] && [ ! -s "$t/log2" ]'

fresh; draft "$t/d/01-a.md" "title: First" ""; printf -- '---\nnot-a-title: x\n---\ntitle: Hidden\n### Type\nfeature\n### Risk\nlow\n### Size\nS\n' > "$t/d/02-b.md"
out="$(FAKE_LABELS="$all" run "$t/log" "$t/d" --file)"; rc=$?
check "title outside front matter files nothing" '[ $rc -ne 0 ] && [ ! -s "$t/log" ]'
fresh; draft "$t/d/01-a.md" "title: First" ""; printf -- '---\ntitle: Open\n### Type\nfeature\n' > "$t/d/02-b.md"
out="$(FAKE_LABELS="$all" run "$t/log" "$t/d" --file)"; rc=$?
check "unclosed front matter files nothing" '[ $rc -ne 0 ] && [ ! -s "$t/log" ]'
fresh; draft "$t/d/01-a.md" "title: First" "See #T07."
out="$(FAKE_LABELS="$all" run "$t/log" "$t/d" --file)"; rc=$?
check "reference to a missing draft files nothing" '[ $rc -ne 0 ] && [ ! -s "$t/log" ] && grep -q "#T07" <<< "$out"'
fresh; printf -- '---\ntitle: No risk\n---\n### Type\nfeature\n\n### Size\nS\n\n### Complexity\nlow\n' > "$t/d/01-a.md"
out="$(FAKE_LABELS="$all" run "$t/log" "$t/d" --file)"; rc=$?
check "missing label section files nothing" '[ $rc -ne 0 ] && [ ! -s "$t/log" ] && grep -q "### Risk" <<< "$out"'
fresh; printf -- '---\ntitle: No complexity\n---\n### Type\nfeature\n\n### Risk\nlow\n\n### Size\nS\n' > "$t/d/01-a.md"
out="$(FAKE_LABELS="$all" run "$t/log" "$t/d" --file)"; rc=$?
check "draft without Complexity is filed with the labels it has sections for" '[ $rc -eq 0 ] && grep -qF "labels=[ type:feature risk:low size:S status:triage]" "$t/log"'
fresh; printf -- '---\ntitle: Hard\n---\n### Type\nfeature\n\n### Risk\nlow\n\n### Complexity\nhigh\n\n### Complexity reason\nA, B, D, E (5)\n\n### Size\nM\n' > "$t/d/01-a.md"
out="$(FAKE_LABELS="type:feature risk:low complexity:high size:M status:triage" run "$t/log" "$t/d" --file)"
check "draft with Complexity high is labelled complexity:high" 'grep -q "^CREATE #41 title=\[Hard\] labels=\[.* complexity:high .*\]" "$t/log"'
# The short format: its type is in the front matter alone, and there is nothing to check the risk against.
short() {  # short <file> <title> <risk> <depends on>
  printf -- '---\ntitle: %s\ntype: bugfix\n---\n### Goal\nX.\n\n### Why\nY.\n\n### Done criteria\n- [ ] X. Check: `x`\n\n### Proof wanted\nThe real output.\n\n### Risk\n%s\n\n### Risk reason\nDocs. Can be undone.\n\n### Depends on\n%s\n' "$2" "$3" "$4" > "$1"
}
all="type:bugfix risk:low risk:high status:triage"
fresh; short "$t/d/01-a.md" First high none
out="$(FAKE_LABELS="$all" run "$t/log" "$t/d")"; rc=$?
check "a dry run says risk is stated here, and checked against the finished change" '[ $rc -eq 0 ] && grep -q "^risk: .*not checked here.*the finished change" <<< "$out"'
out="$(FAKE_LABELS="$all" run "$t/log" "$t/d" --file)"; rc=$?
check "a short ticket is filed with its labels, its type one of them and not in its text" '[ $rc -eq 0 ] && grep -qF "CREATE #41 title=[First] labels=[ type:bugfix risk:high status:triage]" "$t/log" && ! grep -Eqi "\| .*(type|bugfix)" "$t/log"'
sed -i.bak '/^type:/d' "$t/d/01-a.md"; rm "$t/d/01-a.md.bak"
out="$(FAKE_LABELS="$all" run "$t/log2" "$t/d" --file)"; rc=$?
check "a draft that says no type files nothing" '[ $rc -ne 0 ] && [ ! -s "$t/log2" ] && grep -q "no type in front matter" <<< "$out"'

# A megabyte of labels, far more than a pipe holds, with the ones wanted first: whoever stops reading at
# the first match has left before the rest is written.
awk 'BEGIN { for (i = 0; i < 70000; i++) print "other-label-" i }' > "$t/more"
fresh; short "$t/d/01-a.md" First low none
out="$(FAKE_LABELS="$all" MORE_LABELS="$t/more" run "$t/log" "$t/d")"; rc=$?
check "labels that exist are found however long the list is" '[ $rc -eq 0 ] && grep -q "would file: First" <<< "$out"'
{ echo "---"; echo "title: First"; echo "type: bugfix"; sed 's/^/title: /' "$t/more"; sed 1,3d "$t/d/01-a.md"; } > "$t/d/long"; mv "$t/d/long" "$t/d/01-a.md"
out="$(FAKE_LABELS="$all" run "$t/log" "$t/d")"; rc=$?
check "a title is read however much front matter follows it" '[ $rc -eq 0 ] && grep -q "would file: First " <<< "$out"'

fresh; short "$t/d/01-a.md" First low none; short "$t/d/02-b.md" Second low '#T01'; printf 'Not a draft yet: what about phones?\n' > "$t/d/03-c.md"
out="$(FAKE_LABELS="$all" run "$t/log" "$t/d" --file --only 01)"; rc=$?
check "--only files the one ticket that has its yes, whatever state the others are in" '[ $rc -eq 0 ] && [ "$(grep -c "^CREATE" "$t/log")" = 1 ] && grep -qF "title=[First]" "$t/log"'
out="$(FAKE_LABELS="$all" run "$t/log" "$t/d" --file --only 02)"; rc=$?
check "the next one names the issue of the one before" '[ $rc -eq 0 ] && [ "$(grep -c "^CREATE" "$t/log")" = 2 ] && grep -q "| #41$" <<< "$(tail -20 "$t/log")"'
fresh; short "$t/d/01-a.md" First low '#T02'; short "$t/d/02-b.md" Second low none
FAKE_LABELS="$all" run "$t/log" "$t/d" --file --only 01 > /dev/null
check "one filed first says which draft it means until that is filed" 'grep -qx "#T02" "$t/log.41"'
echo "What the user added." >> "$t/log.41"
out="$(FAKE_LABELS="$all" run "$t/log" "$t/d" --file --only 02)"; rc=$?
check "--only links an earlier ticket to it, and keeps what it says on GitHub" '[ $rc -eq 0 ] && grep -q "linked references in #41" <<< "$out" && grep -qx "#42" "$t/log.41" && grep -q "What the user added." "$t/log.41"'
fresh; short "$t/d/01-a.md" First low none; names() { perl -pi -e 's/^Docs\. Can be undone\.$/Docs. Can be undone.\n$ENV{LINE}/' "$1"; }
LINE='**Changes tests:** `e2e/a.spec.ts`: it waits longer now; `test/[b].test.ts`: it is gone' names "$t/d/01-a.md"
export FAKE_LABELS="$all"
out="$(FAKE_FILES="e2e/a.spec.ts" run "$t/log" "$t/d")"; rc=$?
check "a test that isn't on the default branch is refused in the dry run, by name" '[ $rc -ne 0 ] && grep -qF "01-a.md: names a test that isn'"'"'t on the default branch: test/[b].test.ts" <<< "$out" && ! grep -q "would file" <<< "$out"'
out="$(API_FAIL=1 run "$t/log" "$t/d")"; rc=$?
check "GitHub not answering is no word on the test" '[ $rc -ne 0 ] && grep -q "gh api failed" <<< "$out" && ! grep -q "default branch" <<< "$out"'
out="$(FAKE_FILES="e2e/a.spec.ts test/%5Bb%5D.test.ts" run "$t/log" "$t/d" --file)"; rc=$?
check "tests that are there are filed as the ticket names them" '[ $rc -eq 0 ] && grep -qF "it waits longer now; \`test/[b].test.ts\`: it is gone" "$t/log"'
short "$t/d/02-b.md" Second low none
out="$(run "$t/log" "$t/d" --file --only 02)"; rc=$?
check "a test an earlier ticket has since deleted doesn't hold up the next" '[ $rc -eq 0 ] && [ "$(grep -c "^CREATE" "$t/log")" = 2 ]'
fresh; short "$t/d/01-a.md" First low none; LINE='**Changes tests:** `e2e/old.d`: all of it' names "$t/d/01-a.md"
out="$(run "$t/log" "$t/d")"; rc=$?
check "a folder is no test" '[ $rc -ne 0 ] && grep -q "names a folder, not a test: e2e/old.d" <<< "$out"'
for bad in "--only" "--only x" "--only 09"; do
  out="$(FAKE_LABELS="$all" run "$t/log2" "$t/d" --file $bad)"; rc=$?
  check "'$bad' files nothing" '[ $rc -ne 0 ] && [ ! -s "$t/log2" ] && grep -Eq "needs a draft.s number|no draft 09" <<< "$out"'
done
exit $fail
