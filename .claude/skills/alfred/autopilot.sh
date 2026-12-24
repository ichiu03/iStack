#!/usr/bin/env bash
# Autopilot: until the tickets the user has approved by now are finished, their pull requests merge without
# asking the user, but for what always waits for them. iStack has to be open.
# Usage: autopilot.sh                            prints whether it is on, or what to say back before it is
#        autopilot.sh --on <version> "<words>"   on, only after the user's own yes to that: <words> is
#                                                what they said on this call, as they said it
#        autopilot.sh --off                      off, whenever they say so
set -euo pipefail

usage() { sed -n '/^# Usage: /,/^set /s/^# \(Usage: \|       \)//p' "$0" >&2; exit 2; }
. "$(dirname "$0")/engine.sh"
# What iStack's answer says, for the call; what to say back before it is on only when asked for that.
tell() { ASKED="$1" perl -MJSON::PP -0777 -e 'binmode STDOUT, ":utf8"; my $now = decode_json(<STDIN>); my ($on, $offer) = @$now{"on", "offer"};
  my @said = $on ? ("Autopilot is on. $on->{says}", $on->{mac})
    : ("Autopilot is off.", !$ENV{ASKED} ? () : $offer ? ("Say this back, and wait for their yes: $offer->{says}",
        "If they are going to bed, also: This Mac stays awake until the work ends, but closing its lid still puts it to sleep.",
        "Version: $offer->{version}") : "No ticket is approved, so there is nothing for it to cover.");
  print map { "$_\n" } grep { defined } @said, $now->{held}'; }

case "${1:-}" in
  "") said="$(ask /autopilot < /dev/null)" ;;
  --on) [ $# -eq 3 ] || usage
    said="$(json version "$2" words "$3" | ask /autopilot/on)" ;;
  --off) [ $# -eq 1 ] || usage
    said="$(echo '{}' | ask /autopilot/off)" ;;
  *) usage ;;
esac
tell "$([ $# -gt 0 ] || echo 1)" <<< "$said"
