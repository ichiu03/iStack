#!/usr/bin/env bash
# Rough versions and measurements that settle what words can't. iStack makes them by itself, so they go on
# after a call ends; asking only leaves a file for it in ~/.istack/rough-asked/ (beside ISTACK_SETTINGS),
# which works while iStack is closed too. What came of them is in ~/.istack/rough.md, which this prints.
# Usage: rough.sh                                     prints what is being made and what came of it
#        rough.sh --build "<title>" <drafts folder>   has a page made to look at; what to make is on stdin
#        rough.sh --measure "<title>" <drafts folder> has something measured or tried; the same
#        rough.sh --open <id>                         shows its page, only when the user asks to see it
#        rough.sh --seen <id>                         the user has heard what came of it
#        rough.sh --stop <id>                         ends it, or lets it go, for good
#        rough.sh --again <id>                        tries one again that couldn't go on
set -euo pipefail

usage() { sed -n 's/^# \(Usage: \|       \)//p' "$0" >&2; exit 2; }
home="$(dirname "${ISTACK_SETTINGS:-$HOME/.istack/settings}")"
engine="http://127.0.0.1:${ISTACK_ENGINE_PORT:-47474}"

# Leaves iStack what is asked: the names and values given, and stdin as `ask` when there is any. It is
# written beside its place and renamed into it, so that iStack never reads half of it.
leave() {
  local to="$home/rough-asked" made
  (umask 077; mkdir -p "$to")
  made="$(mktemp "$to/.ask.XXXXXX")"
  perl -MJSON::PP -MEncode -0777 -e 'my %say = map { decode_utf8($_) } @ARGV; my $ask = <STDIN>;
    $say{ask} = decode_utf8($ask) if defined $ask; print encode_json(\%say)' "$@" > "$made"
  # The time first, as iStack takes them in the order of their names.
  mv "$made" "$to/$(perl -MTime::HiRes=time -e 'printf "%.6f", time')-$$.json"
  curl -sS --noproxy '*' --max-time 2 -o /dev/null "$engine/health" 2>/dev/null ||
    echo "iStack isn't open, so this waits until it is."
}
make() {  # kind, title, drafts folder
  local id ask
  [ -n "$2" ] && [ -d "$3" ] || usage
  ask="$(cat)"; [ -n "$ask" ] || { echo "Say on stdin what it is to settle." >&2; exit 2; }
  id="rough-$(od -An -N4 -tx1 /dev/urandom | tr -d ' \n')"
  leave id "$id" does make kind "$1" title "$2" <<< "$ask"
  echo "$id" >> "$3/rough.txt"
  echo "$id: iStack makes it now, in 15 minutes at most, on this call or after it."
}

case "${1:-}" in
  --build|--measure) [ $# -eq 3 ] || usage ;;
  --open|--seen|--stop|--again) [ $# -eq 2 ] && [[ "$2" =~ ^rough-[0-9a-f]{8}$ ]] || usage ;;
esac
case "${1:-}" in
  "") if [ -s "$home/rough.md" ]; then cat "$home/rough.md"; else echo "no rough versions"; fi ;;
  --build) make sketch "$2" "$3" ;;
  --measure) make measure "$2" "$3" ;;
  --open) page="$home/rough/$2/open.html"
    [ -f "$page" ] || { echo "There is no page to open for $2." >&2; exit 1; }
    if command -v open >/dev/null; then open "$page"; else xdg-open "$page"; fi ;;
  --seen|--stop|--again) leave id "$2" does "${1#--}" < /dev/null; echo "Noted." ;;
  *) usage ;;
esac
