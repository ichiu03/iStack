#!/usr/bin/env bash
# Autopilot: until the tickets the user has approved by now are finished, their pull requests merge without
# asking the user, but for what always waits for them. iStack has to be open.
# Usage: autopilot.sh                            prints whether it is on, and what to say back before it is, or
#                                                before it covers more or keeps the Mac awake for the night
#        autopilot.sh --on <version> "<words>"   on, only after the user's own yes to that: <words> is
#                                                what they said on this call, as they said it
#        autopilot.sh --off                      off, whenever they say so
# It is about the tickets of the repo this call is about (whose.sh) and no other's. Where that can't be told, it
# only turns iStack's own off.
set -euo pipefail

usage() { sed -nE 's/^# (Usage: |       )//p' "$0" >&2; exit 2; }
# shellcheck source=whose.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)/whose.sh"
. "$(dirname "$0")/engine.sh"
# What iStack's answer says, for the call. What to say back before a yes only when asked for that: while it is
# on, only for what another yes would add, which is a night in bed or tickets it doesn't cover yet.
tell() { ASKED="$1" perl -MJSON::PP -0777 -e 'binmode STDOUT, ":utf8"; my $now = decode_json(<STDIN>); my ($on, $offer) = @$now{"on", "offer"};
  my %has = map { $_->{number} => 1 } grep { !defined $_->{over} } @{ $on ? $on->{tickets} : [] };
  my $more = $offer && (!$on || !$on->{bed} || grep { !$has{$_->{number}} } @{ $offer->{tickets} });
  my @said = $on ? ("Autopilot is on. $on->{says}", $on->{mac}) : ("Autopilot is off.", $now->{still});
  push @said, $on ? "If they are going to bed, or ask it to cover what they approved since:" : (),
    "Say this back, and wait for their yes: $offer->{says}",
    $on && $on->{bed} ? () : "If they are going to bed, also: This Mac stays awake until the work ends, but closing its lid still puts it to sleep.",
    "Version: $offer->{version}" if $ENV{ASKED} && $more;
  push @said, "No ticket is approved, so there is nothing for it to cover." if $ENV{ASKED} && !$on && !$offer;
  print map { "$_\n" } grep { defined } @said, $now->{held}'; }

if about="$(whose)"; then
  about="${about:-$(own_repo)}"  # always by name: iStack takes none for its own, and this may be another repo's copy
  [ -z "$(other_repos)" ] || echo "This is about $about alone, none of your other repos."
elif [ "$*" = --off ]; then echo '{}' | ask /autopilot/off > /dev/null
  echo "Autopilot is off."; echo "That is for iStack's own tickets alone. For another repo's, the window does it with that repo on show."; exit 0
else exit 1; fi
case "${1:-}" in
  "") said="$(ask /autopilot < /dev/null)" ;;
  --on) [ $# -eq 3 ] || usage
    said="$(json version "$2" words "$3" | ask /autopilot/on)" ;;
  --off) [ $# -eq 1 ] || usage
    said="$(echo '{}' | ask /autopilot/off)" ;;
  *) usage ;;
esac
tell "$([ $# -gt 0 ] || echo 1)" <<< "$said"
