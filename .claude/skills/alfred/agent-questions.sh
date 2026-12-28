#!/usr/bin/env bash
# What coding agents ask the user about the product: a question their ticket doesn't answer, which some of its
# work waits for while the rest goes on. The user's answer goes back into that work as they said it. iStack has
# to be open. A call about another repo than iStack's own (whose.sh) hears of that repo's alone.
# Usage: agent-questions.sh                       prints those that wait, each under its id
#        agent-questions.sh --answer <id>         the user's answer, in their own words, on stdin
#        agent-questions.sh --pick <id> <n>       the user chose answer n of those printed
#        agent-questions.sh --decide <id>         the user said its agent should decide
set -euo pipefail

usage() { sed -nE 's/^# (Usage: |       )//p' "$0" >&2; exit 2; }
# shellcheck source=whose.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)/whose.sh"
. "$(dirname "$0")/engine.sh"

# Whether iStack has anything to do with the repo $1, on or off.
works_on() {
  local all; all="$(about=""; ask /repos < /dev/null)" || exit 1
  ONE="$1" perl -MJSON::PP -0777 -e '
    exit !grep { lc $_->{repo} eq $ENV{ONE} } @{ decode_json(<STDIN>)->{repos} }' <<< "$all"
}
# All that wait, of the repo this call is about, as iStack says it.
waiting() {
  local all
  if [ -n "$about" ] && ! works_on "$about"; then echo '{"questions":[]}'; return; fi
  all="$(ask /conductor/questions < /dev/null)" || return 1
  OF="$about" perl -MJSON::PP -0777 -e '
    my @all = @{ decode_json(<STDIN>)->{questions} };
    print encode_json({ questions => [grep { !$ENV{OF} || lc $_->{repo} eq $ENV{OF} } @all] })' <<< "$all"
}

# One answer as iStack takes it: from all that wait, the id of its question, what kind it is, and the answer.
answer() {
  perl -MJSON::PP -MEncode -0777 -e '
    my ($id, $what, $said) = map { decode("UTF-8", $_) } @ARGV;
    my ($one) = grep { "$_->{number}-$_->{attempt}-$_->{place}" eq $id } @{ decode_json(<STDIN>)->{questions} };
    exit 3 if !$one;
    my $value = $what eq "choice" ? $said - 1 : $what eq "decide" ? JSON::PP::true : $said;
    print encode_json({ (map { $_ => $one->{$_} } qw(repo number attempt place)), $what => $value });
  ' "${@:2}" <<< "$1"
}
send() {
  local all body
  all="$(waiting)"
  body="$(answer "$all" "$@")" || {
    echo "Not done: no question with that id waits any more. Run this again without arguments." >&2; exit 1; }
  ask /conductor/answer <<< "$body" > /dev/null
}

about="$(whose)"; about="${about:-$(own_repo)}"  # always by name, as in autopilot.sh
[ $# -eq 0 ] || [[ "${2:-}" =~ ^[0-9]+-[0-9]+-[0-9]+$ ]] || usage
case "${1:-}" in
  "") all="$(waiting)"; perl -MJSON::PP -0777 -e '
    binmode STDOUT, ":utf8";
    my @all = @{ decode_json(<STDIN>)->{questions} };
    print "no questions from agents waiting\n" if !@all;
    sub said { my $words = shift; $words =~ s/["\x{201c}\x{201d}]/\x27/g; $words =~ s/\s+/ /g; "\"$words\"" }
    for my $one (@all) {
      print "$one->{number}-$one->{attempt}-$one->{place}: ticket #$one->{number}, ", said($one->{title}), "\n";
      print "  Asks, in its agent\x27s own words: ", said($one->{question}), "\n";
      my $n = 0;
      print "  ", ++$n, ". ", said($_), $n == 1 ? " (what its agent recommends)" : "", "\n" for @{ $one->{options} };
      print "  A wrong guess would mean, in its words: ", said($one->{why}), "\n";
      print "  Waits for it: ", said($_), "\n" for @{ $one->{waits} };
    }' <<< "$all" ;;
  --answer) [ $# -eq 2 ] || usage
    said="$(cat)"; [ -n "${said//[[:space:]]/}" ] || usage
    send "$2" text "$said"; echo "Kept as the answer. Its work goes on from it." ;;
  --pick) [ $# -eq 3 ] && [[ "$3" =~ ^[1-9]$ ]] || usage
    send "$2" choice "$3"; echo "Kept as the answer. Its work goes on from it." ;;
  --decide) [ $# -eq 2 ] || usage
    send "$2" decide; echo "Its agent decides. The user sees its answer with the finished work, and can pick another there." ;;
  *) usage ;;
esac
