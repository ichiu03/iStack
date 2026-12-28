#!/usr/bin/env bash
# Rough versions and measurements that settle what words can't. iStack makes them by itself, so they go on
# after a call ends; asking only leaves a file for it in ~/.istack/rough-asked/ (beside ISTACK_SETTINGS),
# which works while iStack is closed or on another repo too: it waits until iStack is on this one. What came of them is in
# ~/.istack/rough.md, or for another of the user's repos in calls/<owner>/<name>/rough.md, and this prints the
# one of the repo whose copy the call is in (whose.sh).
# Usage: rough.sh                                     prints what is being made and what came of it
#        rough.sh --build "<title>" <drafts folder>   has a page made to look at; what to make is on stdin
#        rough.sh --measure "<title>" <drafts folder> has something measured or tried; the same
#        rough.sh --open <id>                         shows its page, only when the user asks to see it
#        rough.sh --seen <id>                         the user has heard what came of it
#        rough.sh --stop <id>                         ends it, or lets it go, for good
#        rough.sh --again <id>                        tries one again that couldn't go on
set -euo pipefail

usage() { sed -nE 's/^# (Usage: |       )//p' "$0" >&2; exit 2; }
# shellcheck source=whose.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)/whose.sh"
home="$(dirname "$settings")"
engine="http://127.0.0.1:${ISTACK_ENGINE_PORT:-47474}"
to="$home/rough-asked"
most=20   # asks for something to be made that may wait at once

# Fails when what is on stdin is over $2 characters, as iStack counts them; $1 says what it is.
fits() {
  perl -MEncode -0777 -e 'my $n = length(encode("UTF-16LE", decode_utf8(<STDIN>))) / 2; exit 0 if $n <= $ARGV[1];
    print STDERR "$ARGV[0] has $n characters, and $ARGV[1] is the most. Shorten it, then ask again.\n"; exit 2' "$1" "$2"
}
# Leaves iStack what is asked: the names and values given, and stdin as `ask` when there is any. It is
# written beside its place and renamed into it, so that iStack never reads half of it.
leave() {
  local made
  if [ -L "$to" ]; then echo "$to is a link, so iStack doesn't read it. Nothing was asked." >&2; exit 1; fi
  (umask 077; mkdir -p "$to")
  made="$(mktemp "$to/.ask.XXXXXX")"
  perl -MJSON::PP -MEncode -0777 -e 'my %say = map { decode_utf8($_) } @ARGV; my $ask = <STDIN>;
    $say{ask} = decode_utf8($ask) if defined $ask; print encode_json(\%say)' "$@" repo "$(repos)" > "$made"
  # The time first, as iStack takes them in the order of their names.
  mv "$made" "$to/$(perl -MTime::HiRes=time -e 'printf "%.6f", time')-$$.json"
}
# Whether this copy is of the repo $1.
is_of() { repos | tr '[:upper:]' '[:lower:]' | grep -xF -- "$(tr '[:upper:]' '[:lower:]' <<< "$1")" > /dev/null; }
# Prints what came of them; of another repo's only that they are, and what waits for this one.
heard() {
  local on file
  file="$(call_file rough.md)"
  if [ ! -s "$file" ]; then echo "no rough versions"; return; fi
  on="$(sed -nE '1s/^.* for ([^ ]+)\. .*$/\1/p' "$file")"
  if [ -z "$on" ] || is_of "$on"; then cat "$file"; return; fi
  echo "iStack is on $on, so there are none here for this repo yet."
  sed -n -e '/^$/q' -e '2,$p' "$file"
}
# Fails when $1 was made for a call about another repo than this one.
not_theirs() {
  local mine one; mine="$(call_file rough.md)"
  for one in "$home"/rough.md "$home"/calls/*/*/rough.md; do
    [ "$one" != "$mine" ] && [ -f "$one" ] || continue
    if grep -qxF "## $1" "$one"; then echo "$1 is of another repo than this call's." >&2; return 1; fi
  done
}
# When iStack comes to it: nothing when that is at once.
waits() {
  local on of asked
  of="$(whose)" || return 1
  # Of this call's own repo first; one that iStack isn't on gets no answer, and then it says which it is on.
  for asked in ${of:+"?repo=$of"} ""; do
    on="$(curl -sS --noproxy '*' --max-time 2 "$engine/rough$asked" 2>/dev/null)" || {
      echo "iStack isn't open, so this waits until it is."; return; }
    on="$(perl -MJSON::PP -0777 -ne 'print eval { decode_json($_)->{repo} } // ""' <<< "$on")"
    [ -z "$on" ] || break
  done
  [ -z "$on" ] || is_of "$on" ||
    echo "iStack is on $on and this is about another repo, so it waits until iStack is on that one."
}
make() {  # kind, title, drafts folder
  local id ask asks later
  [ -n "$2" ] && [ -d "$3" ] || usage
  ask="$(cat)"; [ -n "$ask" ] || { echo "Say on stdin what it is to settle." >&2; exit 2; }
  printf "%s" "$2" | fits "The title" 120; printf "%s" "$ask" | fits "What it is to settle" 20000
  whose > /dev/null
  [ -n "$(repos)" ] || { echo "This isn't a copy of a repo on GitHub, so iStack can't tell what this is about." >&2; exit 1; }
  shopt -s nullglob; asks=("$to"/*.json); shopt -u nullglob
  if [ "${#asks[@]}" -ge "$most" ]; then
    echo "${#asks[@]} asks wait for iStack already, and $most is the most. Open iStack on their repo first." >&2; exit 1
  fi
  id="rough-$(od -An -N4 -tx1 /dev/urandom | tr -d ' \n')"
  leave id "$id" does make kind "$1" title "$2" <<< "$ask"
  echo "$id" >> "$3/rough.txt"
  later="$(waits)"
  echo "$id: ${later:-iStack makes it now, in 15 minutes at most, on this call or after it.}"
}

case "${1:-}" in
  --build|--measure) [ $# -eq 3 ] || usage ;;
  --open|--seen|--stop|--again) [ $# -eq 2 ] && [[ "$2" =~ ^rough-[0-9a-f]{8}$ ]] || usage ;;
esac
case "${1:-}" in
  "") heard ;;
  --build) make sketch "$2" "$3" ;;
  --measure) make measure "$2" "$3" ;;
  --open) not_theirs "$2"; page="$home/rough/$2/open.html"
    [ -f "$page" ] || { echo "There is no page to open for $2." >&2; exit 1; }
    if command -v open >/dev/null; then open "$page"; else xdg-open "$page"; fi ;;
  --seen|--stop|--again) leave id "$2" does "${1#--}" < /dev/null; waits; echo "Noted." ;;
  *) usage ;;
esac
