#!/usr/bin/env bash
# The drafts made of what coding agents reported at work, which wait for the user: a ticket its agent says
# can't be done, as it would read, and other problems it came across. iStack writes them to
# ~/.istack/agent-drafts.md (beside ISTACK_SETTINGS), or for another of the user's repos than iStack's own
# to that name in calls/<owner>/<name>/, so this prints them even while iStack is closed: those of the repo
# whose copy the call is in (whose.sh).
# iStack alone files or drops one, so nothing is filed twice: for that it has to be open.
# Usage: agent-drafts.sh                              prints the drafts, each under its id
#        agent-drafts.sh --yes <id> <version>         files it, only on the user's own yes to that draft
#        agent-drafts.sh --drop <id>                  turns it down for good
#        agent-drafts.sh --again <id>                 has iStack's Alfred try again on one with no draft
#        agent-drafts.sh --seen <id>                  the user has heard that a ticket covers it already
set -euo pipefail

usage() { sed -nE 's/^# (Usage: |       )//p' "$0" >&2; exit 2; }
# shellcheck source=whose.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)/whose.sh"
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
  "") file="$(call_file agent-drafts.md)"
    if [ -s "$file" ]; then cat "$file"; else echo "no drafts from agents waiting"; fi ;;
  --yes) [ $# -eq 3 ] || usage
    said="$(json id "$2" version "$3" | ask /drafts/file)"; now="$(came_to "$2" <<< "$said")"
    while [ "${now%% *}" = filing ]; do
      sleep 1; said="$(ask /drafts < /dev/null)"; now="$(came_to "$2" <<< "$said")"
    done
    printf '%s\n' "${now#* }"; [ "${now%% *}" = filed ] ;;
  --drop) [ $# -eq 2 ] || usage
    json id "$2" | ask /drafts/drop > /dev/null; echo "Dropped." ;;
  --again) [ $# -eq 2 ] || usage
    json id "$2" | ask /drafts/retry > /dev/null
    echo "Alfred tries again. Run this again without arguments in a few minutes." ;;
  --seen) [ $# -eq 2 ] || usage
    json id "$2" | ask /drafts/seen > /dev/null; echo "Noted as seen." ;;
  *) usage ;;
esac
