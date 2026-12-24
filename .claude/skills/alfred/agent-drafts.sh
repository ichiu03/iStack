#!/usr/bin/env bash
# The drafts made of what coding agents reported at work, which wait for the user: a ticket its agent says
# can't be done, as it would read, and other problems it came across. iStack writes them to
# ~/.istack/agent-drafts.md (beside ISTACK_SETTINGS), so this prints them even while iStack is closed.
# iStack alone files, changes or drops one, so nothing is filed twice: for that it has to be open.
# Usage: agent-drafts.sh                              prints the drafts, each under its id
#        agent-drafts.sh --yes <id> <version>         files it, only on the user's own yes to that draft
#        agent-drafts.sh --edit <id> <version> <file> puts the file's text in its place: the title on the
#                                                     first line, then an empty line, then the body
#        agent-drafts.sh --drop <id>                  turns it down for good
set -euo pipefail

usage() { sed -n 's/^# \(Usage: \|       \)//p' "$0" >&2; exit 2; }
file="$(dirname "${ISTACK_SETTINGS:-$HOME/.istack/settings}")/agent-drafts.md"
engine="http://127.0.0.1:${ISTACK_ENGINE_PORT:-47474}"

# Sends iStack what is on stdin, or asks it something when that is empty, and prints its answer.
ask() {
  local out body url="$engine$1"; body="$(cat)"; shift
  [ -z "$body" ] || set -- -H 'content-type: application/json' --data-binary "$body"
  out="$(curl -sS --noproxy '*' --max-time 60 -w '\n%{http_code}' "$@" "$url" 2>/dev/null)" || {
    echo "iStack isn't open, so nothing was done. Open it, then do this again." >&2; exit 1; }
  if [ "${out##*$'\n'}" != 200 ]; then
    printf '%s' "${out%$'\n'*}" | perl -MJSON::PP -0777 -ne 'binmode STDERR, ":utf8"; print STDERR "Not done: ", (eval { decode_json($_)->{error} } // "iStack gave no reason"), "\n"'
    exit 1
  fi
  printf '%s' "${out%$'\n'*}"
}
# The names and values given, as JSON.
json() { perl -MJSON::PP -e 'print encode_json({ @ARGV })' "$@"; }
# What a draft of iStack's answer has come to: its state, and what iStack says of it.
came_to() { perl -MJSON::PP -0777 -e 'binmode STDOUT, ":utf8"; my ($one) = grep { $_->{id} eq $ARGV[0] } @{ decode_json(<STDIN>)->{drafts} };
  print $one->{state} // "gone", " ", $one->{note} // ""' "$1"; }

[ $# -eq 0 ] || [[ "${2:-}" =~ ^[0-9a-f-]{36}$ ]] || usage
case "${1:-}" in
  "") if [ -s "$file" ]; then cat "$file"; else echo "no drafts from agents waiting"; fi ;;
  --yes) [ $# -eq 3 ] || usage
    said="$(json id "$2" version "$3" | ask /drafts/file)"; now="$(came_to "$2" <<< "$said")"
    while [ "${now%% *}" = filing ]; do
      sleep 1; said="$(ask /drafts < /dev/null)"; now="$(came_to "$2" <<< "$said")"
    done
    printf '%s\n' "${now#* }"; [ "${now%% *}" = filed ] ;;
  --edit) [ $# -eq 4 ] && [ -f "$4" ] || usage
    perl -MJSON::PP -0777 -e 'my ($id, $version, $file) = @ARGV; open my $in, "<:encoding(UTF-8)", $file or die; my ($title, $body) = split /\n\s*\n/, scalar <$in>, 2;
      print encode_json({ id => $id, version => $version, title => $title, body => $body // "" })' "$2" "$3" "$4" | ask /drafts/edit > /dev/null
    echo "Changed. Run this again without arguments for its new version." ;;
  --drop) [ $# -eq 2 ] || usage
    json id "$2" | ask /drafts/drop > /dev/null; echo "Dropped." ;;
  *) usage ;;
esac
