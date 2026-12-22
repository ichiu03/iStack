#!/usr/bin/env bash
# File Alfred's ticket drafts as GitHub issues. Dry run unless --file is given.
# Usage: file-drafts.sh <drafts dir> [--file] [--create-labels]
#   --file           create the issues (only after the user has confirmed)
#   --create-labels  create labels the repo doesn't have yet (otherwise missing labels are an error)
# Each draft NN-<slug>.md has front matter with `title:`, then the issue body. Labels are derived
# from body sections, per the "Label sections:" line in ticket-schema.md, plus its "Fixed labels:". `#T<NN>` in a body
# becomes the issue number of draft NN, in any order. Progress is kept in <dir>/filed.txt, so a
# rerun after a failure skips what was already filed instead of filing it twice.
set -euo pipefail

usage() { echo "usage: file-drafts.sh <drafts dir> [--file] [--create-labels]" >&2; exit 2; }
[ $# -ge 1 ] || usage
dir="$1"; shift
do_file=false; create_labels=false
for a in "$@"; do
  case "$a" in
    --file) do_file=true ;;
    --create-labels) create_labels=true ;;
    *) echo "unknown argument: $a" >&2; usage ;;
  esac
done
[ -d "$dir" ] || { echo "no such folder: $dir" >&2; exit 1; }
schema="$(cd "$(dirname "$0")" && pwd)/ticket-schema.md"
sections="$(sed -n 's/^Label sections:[[:space:]]*//p' "$schema" | head -1)"
[ -n "$sections" ] || { echo "no 'Label sections:' line in $schema" >&2; exit 1; }
fixed="$(sed -n 's/^Fixed labels:[[:space:]]*//p' "$schema" | head -1)"   # optional
# Path rules from risk.yaml ("<rank> <glob>" per line), so a draft can't under-rate a risky path.
risk_file="${ISTACK_RISK_FILE:-$(git -C "$(dirname "$schema")" rev-parse --show-toplevel)/.istack/risk.yaml}"
risk_rules=""
[ -f "$risk_file" ] && risk_rules="$(awk '
  /^levels:/ {in_l=1; next} in_l && /^[^ #]/ {in_l=0}
  in_l && /^  [a-z]+:/ {lvl=$1; sub(":", "", lvl); paths=0; next}
  in_l && /^    paths:/ {paths=1; next} in_l && /^    [a-z]/ {paths=0}
  in_l && paths && /^      - / {g=$2; gsub(/"/, "", g); print (lvl=="high"?3:lvl=="medium"?2:1), lvl, g}
' "$risk_file")"
rank_of() { case "$1" in high) echo 3;; medium) echo 2;; *) echo 1;; esac; }
check_risk_paths() {  # check_risk_paths <draft> <body file> <stated risk>
  local stated; stated="$(rank_of "$3")"
  local files; files="$(awk '$0=="### Files likely touched" {on=1; next} on && /^### / {exit} on' "$2" | grep -oE '`[^`]+`' | tr -d '`')" || true
  local file rank lvl glob
  while read -r file; do
    [ -n "$file" ] || continue
    while read -r rank lvl glob; do
      [ -n "$glob" ] || continue
      # shellcheck disable=SC2053  # the glob is meant to match as a pattern
      if [[ "$file" == ${glob//\*\*/*} ]] && [ "$rank" -gt "$stated" ]; then
        echo "$1: '$file' matches '$glob', which .istack/risk.yaml rates $lvl, but Risk says $3. Raise Risk to $lvl and name that rule in Risk reason." >&2
        exit 1
      fi
    done <<< "$risk_rules"
  done <<< "$files"
}

tmp="$(mktemp -d "${TMPDIR:-/tmp}/alfred.XXXXXX")"; trap 'rm -rf "$tmp"' EXIT
state="$dir/filed.txt"; touch "$state"
drafts=("$dir"/[0-9]*.md)
[ -e "${drafts[0]}" ] || { echo "no NN-*.md drafts in $dir" >&2; exit 1; }

num_of() { awk -v k="$1" '$1==k {print $2}' "$state"; }
nn_of() { basename "$1" | sed -E 's/^([0-9]+).*/\1/'; }
subst() {  # body file -> stdout, #T<NN> replaced for every draft filed so far
  MAP="$(tr '\n' ' ' < "$state")" perl -pe 'BEGIN { %m = split " ", $ENV{MAP} }
    s/#T(\d+)(?!\d)/exists $m{$1} ? "#$m{$1}" : "#T$1"/ge' "$1"
}

# Pass 0: check every draft before filing anything.
all_nn=" "; for f in "${drafts[@]}"; do all_nn="$all_nn$(nn_of "$f") "; done
wanted=""
for f in "${drafts[@]}"; do
  nn="$(nn_of "$f")"
  awk 'NR==1 { if ($0 != "---") exit 1; fm=1; next }
       fm && $0 == "---" { closed=1; fm=0; next }
       END { exit closed ? 0 : 1 }' "$f" || { echo "$f: needs front matter opened and closed by ---" >&2; exit 1; }
  awk 'NR==1 {fm=1; next} fm && $0=="---" {exit} fm {print}' "$f" > "$tmp/$nn.front"
  awk 'NR==1 {fm=1; next} fm && $0=="---" {fm=0; next} !fm {print}' "$f" > "$tmp/$nn.body"
  title="$(sed -n 's/^title:[[:space:]]*//p' "$tmp/$nn.front" | head -1 | sed -E 's/^"(.*)"$/\1/; s/^'"'"'(.*)'"'"'$/\1/')"
  [ -n "$title" ] || { echo "$f: no title in front matter" >&2; exit 1; }
  printf '%s' "$title" > "$tmp/$nn.title"
  grep -q '[^[:space:]]' "$tmp/$nn.body" || { echo "$f: empty body" >&2; exit 1; }
  for ref in $(grep -oE '#T[0-9]+' "$tmp/$nn.body" | sort -u | sed 's/#T//'); do
    case "$all_nn" in *" $ref "*) ;; *) echo "$f: refers to #T$ref, but there is no draft $ref" >&2; exit 1;; esac
  done
  : > "$tmp/$nn.labels"
  IFS=',' read -ra pairs <<< "$sections"
  for p in "${pairs[@]}"; do
    sec="$(echo "${p%%=*}" | xargs)"; prefix="$(echo "${p#*=}" | xargs)"
    val="$(awk -v h="### $sec" '$0==h {on=1; next} on && /^### / {exit} on && NF {print $1; exit}' "$tmp/$nn.body" | sed -E 's/[^A-Za-z0-9_-]+$//')"
    [ -n "$val" ] || { echo "$f: section '### $sec' is missing or empty (needed for the $prefix label)" >&2; exit 1; }
    echo "$prefix:$val" >> "$tmp/$nn.labels"; wanted="$wanted$prefix:$val"$'\n'
  done
  check_risk_paths "$f" "$tmp/$nn.body" "$(sed -n 's/^risk://p' "$tmp/$nn.labels" | head -1)"
  IFS=',' read -ra extra <<< "$fixed"
  for l in "${extra[@]:-}"; do
    l="$(echo "$l" | xargs)"; [ -n "$l" ] || continue
    echo "$l" >> "$tmp/$nn.labels"; wanted="$wanted$l"$'\n'
  done
done

existing="$(gh label list --limit 500 --json name -q '.[].name')" || { echo "gh label list failed" >&2; exit 1; }
missing="$(printf '%s' "$wanted" | sort -u | while read -r l; do
  [ -n "$l" ] && ! printf '%s\n' "$existing" | grep -qxF "$l" && echo "$l"; done || true)"
if [ -n "$missing" ]; then
  if ! $create_labels; then
    echo "labels missing from the repo: $(echo $missing). Rerun with --create-labels once the user agrees." >&2; exit 1
  fi
  for l in $missing; do
    if $do_file; then gh label create "$l" >/dev/null && echo "created label $l"; else echo "would create label $l"; fi
  done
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
  echo "$nn ${url##*/}" >> "$state"; made="$made$nn "
  echo "filed #${url##*/}: $title  $url"
done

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
