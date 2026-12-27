#!/usr/bin/env bash
# File Alfred's ticket drafts as GitHub issues. Dry run unless --file is given.
# Usage: file-drafts.sh <drafts dir> [--file] [--only <NN>] [--create-labels] [--to <owner>/<name>] [--start "<words>"]
#   --file           create the issues (only after the user's yes to each)
#   --start          on a call, with --file and --only: the user's yes to that draft starts its work too. <words> is
#                    what they said, as they said it. Says whether it started, or why it waits for Approve. For a
#                    draft filed before, it only does that
#   --to             the repo the user said yes to. With another repo in iStack's settings the dry run says which
#                    one they go to and who can read it, and nothing is filed without this
#   --only <NN>      check and file draft NN alone; the others may still be unfinished
#   --create-labels  create labels the repo doesn't have yet (otherwise missing labels are an error)
# Each draft NN-<slug>.md has front matter with `title:` and `type:`, then the issue body. The type
# becomes a label; the others are derived from body sections, per the "Label sections:" line in ticket-schema.md, plus its "Fixed labels:". `#T<NN>` in a body
# becomes the issue number of draft NN, in any order. Progress is kept in <dir>/filed.txt, so a
# rerun after a failure skips what was already filed instead of filing it twice.
# No draft is filed that names another of the user's repos, unless anyone can read that one (whose.sh).
# iStack's engine checks that itself before it runs this, and says so with ISTACK_NAMES_CHECKED.
set -euo pipefail

usage() { echo "usage: file-drafts.sh <drafts dir> [--file] [--only <NN>] [--create-labels] [--to <owner>/<name>] [--start \"<words>\"]" >&2; exit 2; }
[ $# -ge 1 ] || usage
dir="$1"; shift
do_file=false; create_labels=false; only=""; to=""; words=""
while [ $# -gt 0 ]; do
  case "$1" in
    --file) do_file=true ;;
    --create-labels) create_labels=true ;;
    --only) only="${2:-}"; [[ "$only" =~ ^[0-9]+$ ]] || { echo "--only needs a draft's number" >&2; usage; }; shift ;;
    --to) to="${2:-}"; [[ "$to" == */* ]] || { echo "--to needs a repo, as owner/name" >&2; usage; }; shift ;;
    --start) words="${2:-}"; [[ "$words" == *[![:space:]]* ]] || { echo "--start needs what the user said" >&2; usage; }; shift ;;
    *) echo "unknown argument: $1" >&2; usage ;;
  esac
  shift
done
if [ -n "$words" ] && { ! $do_file || [ -z "$only" ]; }; then echo "--start goes with --file and --only" >&2; usage; fi
if [ -z "${ISTACK_NAMES_CHECKED:-}" ]; then
  # shellcheck source=whose.sh
  source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)/whose.sh"
else no_other_repo() { cat > /dev/null; }; fi
# Which repo these go to: a call goes by its folder, which may not be the repo the user has in mind.
goes=""
name_repo() {
  local others seen
  others="$(other_repos)" || return 1
  [ -n "$others$to" ] || return 0
  whose > /dev/null || return 1
  goes="$(gh api 'repos/{owner}/{repo}' --jq '.full_name + " " + .visibility' < /dev/null)" || {
    echo "gh api failed: GitHub didn't say which repo these go to. Nothing was filed." >&2; return 1; }
  read -r goes seen <<< "$goes"
  case "$seen" in
    public) seen="public: anyone can read it" ;;
    private) seen="private: only those let in can read it" ;;
    internal) seen="internal: everyone in its organisation can read it" ;;
    *) echo "GitHub didn't say who can read $goes. Nothing was filed." >&2; return 1 ;;
  esac
  export GH_REPO="$goes"  # what is said here is where they go
  echo "goes to: $goes, which is $seen"
  if [ -z "$to" ] && ! $do_file; then return 0; fi
  [ "$(lower <<< "$to")" != "$(lower <<< "$goes")" ] || return 0
  if [ -z "$to" ]; then echo "Nothing was filed. Say to the user that these go to $goes; once they say yes to that, add --to $goes" >&2
  elif { own_repo; echo "$others"; } | grep -cxF -- "$(lower <<< "$to")" > /dev/null; then
    echo "These go to $goes, not $to. Nothing was filed. If they are for $to, the user makes them in the window, with that repo on show." >&2
  else echo "These go to $goes, not $to. Nothing was filed, and $to isn't one of the repos in iStack's settings." >&2; fi
  return 1
}
[ -n "${ISTACK_NAMES_CHECKED:-}" ] || name_repo
[ -d "$dir" ] || { echo "no such folder: $dir" >&2; exit 1; }
schema="$(cd "$(dirname "$0")" && pwd)/ticket-schema.md"
# No pipe into a reader that stops early (grep -q, head): what writes to it then dies of the closed pipe,
# and pipefail makes a match a failure.
sections="$(sed -n '/^Label sections:/{s/^Label sections:[[:space:]]*//p;q;}' "$schema")"
[ -n "$sections" ] || { echo "no 'Label sections:' line in $schema" >&2; exit 1; }
fixed="$(sed -n '/^Fixed labels:/{s/^Fixed labels:[[:space:]]*//p;q;}' "$schema")"   # optional
tmp="$(mktemp -d "${TMPDIR:-/tmp}/alfred.XXXXXX")"; trap 'rm -rf "$tmp"' EXIT
state="$dir/filed.txt"; touch "$state"
if [ -n "$goes" ]; then  # a number in filed.txt is an issue of one repo, and no other's
  went="$(cat "$dir/repo.txt" 2>/dev/null || echo "$goes")"
  [ "$went" = "$goes" ] || { echo "The drafts in this folder went to $went, so none can go to $goes: put them in a folder of their own. Nothing was filed." >&2; exit 1; }
fi
drafts=("$dir"/[0-9]*.md)
[ -e "${drafts[0]}" ] || { echo "no NN-*.md drafts in $dir" >&2; exit 1; }

num_of() { awk -v k="$1" '$1==k {print $2}' "$state"; }
nn_of() { basename "$1" | sed -E 's/^([0-9]+).*/\1/'; }
subst() {  # body file -> stdout, #T<NN> replaced for every draft filed so far
  MAP="$(tr '\n' ' ' < "$state")" perl -pe 'BEGIN { %m = split " ", $ENV{MAP} }
    s/#T(\d+)(?!\d)/exists $m{$1} ? "#$m{$1}" : "#T$1"/ge' "$1"
}

named_tests() {  # body file -> the paths its "Changes tests" line names; fails when it can't be read
  # The engine reads the same line (namedTests in engine/src/conductor/named-tests.ts).
  perl -0777 -ne '
    utf8::decode($_);
    s/<!--.*?(?:-->|\z)//gs; s/\r\n?/\n/g;
    my $said = () = /^[^A-Za-z0-9_\n]*changes[^\S\n]+tests[^A-Za-z0-9_\n]*:/gim;
    exit 0 unless $said;
    s/^ {0,3}(`{3,}+|~{3,}+).*?(?:^ {0,3}\1[`~]*[ \t]*$|\z)//gms;
    my $another = qr/`[^`\s]+`[\s*_]*:|(?:^|\s)[^\s`\/]+\/[^\s`]+:(?=\s|\z)/;
    my ($under) = /^### Risk reason[ \t]*\n(.*?)(?=^#{1,3}\s|\z)/ims or exit 1;
    my ($list, $rest) = $under =~ /^\*\*Changes tests:\*\*(.*?)(?=\n\s*(?:\n|\z|\*\*|[-+*] |#)|\z)(.*)\z/ms or exit 1;
    exit 1 if $said > 1 or $rest =~ $another;
    $list =~ s/\s+/ /g; $list =~ s/^ | $//g;
    for (split /;\s+(?=`)/, $list, -1) {
      m{^`(?!/)((?!(?:[^`\s]*/)?\.{0,2}(?:/|`))[^`\s*?{}|<>\\,;:"]*[^`\s*?{}|<>\\,;:"/]\.[A-Za-z0-9_-]+)`: +(\S.*)$} or exit 1;
      my ($path, $why) = ($1, $2);
      exit 1 if $why =~ $another or length $path > 300 or $path =~ /[\p{Cc}\x{202a}-\x{202e}\x{2066}-\x{2069}]/;
      utf8::encode($path);
      push @paths, $path;
    }
    exit 1 unless @paths;
    print "$_\n" for @paths' "$1"
}
check_tests() {  # draft, body file: every test it names is a file on the default branch
  local path at type
  named_tests "$2" > "$tmp/tests" || {
    echo "$1: \"**Changes tests:**\" has to be one line under ### Risk reason, only when there are any, with the path of each test's file in it and \"; \" between them: \`path\`: why; \`path\`: why" >&2; exit 1; }
  while read -r path; do
    at="$(printf '%s' "$path" | perl -pe 's/([^A-Za-z0-9_.\/~-])/sprintf "%%%02X", ord $1/ge')"
    if type="$(gh api "repos/{owner}/{repo}/contents/$at" --jq 'if type == "array" then "dir" else .type end' 2> "$tmp/err" < /dev/null)"; then
      [ "$type" != dir ] || { echo "$1: names a folder, not a test: $path" >&2; exit 1; }
    elif grep -q 'HTTP 404' "$tmp/err"; then echo "$1: names a test that isn't on the default branch: $path" >&2; exit 1
    else cat "$tmp/err" >&2; echo "gh api failed: couldn't look for $path" >&2; exit 1; fi
  done < "$tmp/tests"
}

all_nn=" "; for f in "${drafts[@]}"; do all_nn="$all_nn$(nn_of "$f") "; done
if [ -n "$only" ]; then  # that draft, and those filed before it, whose references may need its number
  case "$all_nn" in *" $only "*) ;; *) echo "no draft $only in $dir" >&2; exit 1 ;; esac
  picked=()
  for f in "${drafts[@]}"; do
    nn="$(nn_of "$f")"
    if [ "$nn" = "$only" ] || [ -n "$(num_of "$nn")" ]; then picked+=("$f"); fi
  done
  drafts=("${picked[@]}")
fi

# Pass 0: check every draft before filing anything.
wanted=""
for f in "${drafts[@]}"; do
  nn="$(nn_of "$f")"
  awk 'NR==1 { if ($0 != "---") exit 1; fm=1; next }
       fm && $0 == "---" { closed=1; fm=0; next }
       END { exit closed ? 0 : 1 }' "$f" || { echo "$f: needs front matter opened and closed by ---" >&2; exit 1; }
  awk 'NR==1 {fm=1; next} fm && $0=="---" {exit} fm {print}' "$f" > "$tmp/$nn.front"
  awk 'NR==1 {fm=1; next} fm && $0=="---" {fm=0; next} !fm {print}' "$f" > "$tmp/$nn.body"
  title="$(sed -n '/^title:/{s/^title:[[:space:]]*//p;q;}' "$tmp/$nn.front" | sed -E 's/^"(.*)"$/\1/; s/^'"'"'(.*)'"'"'$/\1/')"
  [ -n "$title" ] || { echo "$f: no title in front matter" >&2; exit 1; }
  printf '%s' "$title" > "$tmp/$nn.title"
  grep -q '[^[:space:]]' "$tmp/$nn.body" || { echo "$f: empty body" >&2; exit 1; }
  for ref in $(grep -oE '#T[0-9]+' "$tmp/$nn.body" | sort -u | sed 's/#T//'); do
    case "$all_nn" in *" $ref "*) ;; *) echo "$f: refers to #T$ref, but there is no draft $ref" >&2; exit 1;; esac
  done
  cat "$tmp/$nn.front" "$tmp/$nn.body" | no_other_repo "$f"
  [ -n "$(num_of "$nn")" ] || check_tests "$f" "$tmp/$nn.body"   # one filed already passed this
  : > "$tmp/$nn.labels"
  type="$(awk '$1=="type:" {print $2; exit}' "$tmp/$nn.front")"; pairs="$sections"
  if [ -n "$type" ]; then echo "type:$type" >> "$tmp/$nn.labels"; wanted="${wanted}type:$type"$'\n'
  elif grep -qx '### Type' "$tmp/$nn.body"; then pairs="Type=type,$sections"   # the format before this one
  else echo "$f: no type in front matter (needed for the type label)" >&2; exit 1; fi
  for sec in Complexity Size; do   # tickets had these until 2026-12-24
    if grep -qx "### $sec" "$tmp/$nn.body"; then pairs="$pairs,$sec=$(tr 'CS' 'cs' <<< "$sec")"; fi
  done
  IFS=',' read -ra pairs <<< "$pairs"
  for p in "${pairs[@]}"; do
    sec="$(echo "${p%%=*}" | xargs)"; prefix="$(echo "${p#*=}" | xargs)"
    val="$(awk -v h="### $sec" '$0==h {on=1; next} on && /^### / {exit} on && NF {print $1; exit}' "$tmp/$nn.body" | sed -E 's/[^A-Za-z0-9_-]+$//')"
    [ -n "$val" ] || { echo "$f: section '### $sec' is missing or empty (needed for the $prefix label)" >&2; exit 1; }
    echo "$prefix:$val" >> "$tmp/$nn.labels"; wanted="$wanted$prefix:$val"$'\n'
  done
  IFS=',' read -ra extra <<< "$fixed"
  for l in "${extra[@]:-}"; do
    l="$(echo "$l" | xargs)"; [ -n "$l" ] || continue
    echo "$l" >> "$tmp/$nn.labels"; wanted="$wanted$l"$'\n'
  done
done

echo "risk: as each ticket states it, not checked here. It is checked against the files the finished change touches."

existing="$(gh label list --limit 500 --json name -q '.[].name')" || { echo "gh label list failed" >&2; exit 1; }
missing="$(printf '%s' "$wanted" | sort -u | while read -r l; do
  [ -n "$l" ] && ! grep -qxF "$l" <<< "$existing" && echo "$l"; done || true)"
if [ -n "$missing" ]; then
  if ! $create_labels; then
    echo "labels missing from the repo: $(echo $missing). Rerun with --create-labels once the user agrees." >&2; exit 1
  fi
  for l in $missing; do
    if $do_file; then gh label create "$l" >/dev/null && echo "created label $l"; else echo "would create label $l"; fi
  done
fi

# What was made for these drafts (rough.sh) and that none of them names.
if [ -f "$dir/rough.txt" ]; then
  while read -r id; do
    grep -qF -- "$id" "$dir"/[0-9]*.md || echo "note: no draft names $id, which was made for them: put its line in one's Why, unless the user let it go" >&2
  done < "$dir/rough.txt"
fi

# Pass 1: create each issue not yet filed.
made=" "
for f in "${drafts[@]}"; do
  nn="$(nn_of "$f")"; title="$(cat "$tmp/$nn.title")"
  labels=(); while read -r l; do labels+=(--label "$l"); done < "$tmp/$nn.labels"
  if [ -n "$(num_of "$nn")" ]; then echo "already filed #$(num_of "$nn"): $title"; continue; fi
  if ! $do_file; then echo "would file: $title  [$(tr '\n' ' ' < "$tmp/$nn.labels")]"; continue; fi
  subst "$tmp/$nn.body" > "$tmp/$nn.out"
  url="$(gh issue create --title "$title" --body-file "$tmp/$nn.out" "${labels[@]}")"
  at="${url%/issues/*}"; echo "${at#*://*/}" > "$dir/repo.txt"  # with one repo too: another may come later
  echo "$nn ${url##*/}" >> "$state"; made="$made$nn "
  echo "filed #${url##*/}: $title  $url"
done

# Has iStack start draft $only by the user's yes, if it has the ticket as they heard it, and says what came of it.
start() {
  local n went said why code=0
  . "$(dirname "$0")/engine.sh"
  about="$(whose)"; about="${about:-$(own_repo)}"  # always by name, as in autopilot.sh
  n="$(num_of "$only")"
  went="$(cat "$dir/repo.txt" 2>/dev/null || echo "$about")"; went="$(lower <<< "$went")"  # none before 2026-12-25
  subst "$tmp/$only.body" > "$tmp/heard"
  if [ "$went" != "$about" ]; then why="it is in $went, and this call is about $about"
  elif grep -qE '#T[0-9]+' "$tmp/heard"; then why="it names a ticket that isn't filed yet"
  else
    said="$(ticket "$n" title@ "$tmp/$only.title" type "$(sed -n 's/^type://p' "$tmp/$only.labels")" \
      body@ "$tmp/heard" words "$words" asker# "$$" | ask /conductor/heard 2> "$tmp/err")" || code=$?
    [ $code -ne 0 ] || ( says <<< "$said" 2>/dev/null ) || code=3
    case $code in
      0) return ;;
      3) echo "#$n is filed, but iStack didn't answer, so it may have started. Look in the window."; return ;;
    esac
    why="$(perl -ne 's/^Not done: //; s/^(iStack isn\x27t open),.*/$1/; s/^not found$/the iStack that is open is too old for that/;
      s/\.?\s*$//; print; exit' "$tmp/err")"
  fi
  case "$made" in
    *" $only "*) echo "#$n is filed, but not started: $why. It waits for Approve in the window." ;;
    *) echo "#$n was filed before, and nothing was started now: $why. Look at it in the window." ;;
  esac
}
[ -z "$words" ] || start

# Pass 2: fill in references to drafts that were filed after the issue that mentions them. Each
# issue's text is read just before it is written, so what the user changed there meanwhile is kept.
$do_file || exit 0
for f in "${drafts[@]}"; do
  nn="$(nn_of "$f")"
  grep -qE '#T[0-9]+' "$tmp/$nn.body" || continue
  n="$(num_of "$nn")"
  if ! gh issue view "$n" --json body -q .body > "$tmp/$nn.now" 2> "$tmp/$nn.err"; then
    case "$made" in
      *" $nn "*) cp "$tmp/$nn.out" "$tmp/$nn.now" ;;  # made a moment ago: GitHub may not show it yet
      *) if grep -qi 'could not resolve to an issue' "$tmp/$nn.err"; then
           echo "#$n is not on GitHub any more: nothing to link"; continue
         fi
         cat "$tmp/$nn.err" >&2; echo "couldn't read #$n, so its references aren't linked" >&2; exit 1 ;;
    esac
  fi
  subst "$tmp/$nn.now" > "$tmp/$nn.final"
  cmp -s "$tmp/$nn.now" "$tmp/$nn.final" && continue
  gh issue edit "$n" --body-file "$tmp/$nn.final" >/dev/null
  echo "linked references in #$n"
done
