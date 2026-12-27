# Sourced by the skill's scripts: which of the user's repos the call is about, by the folder it is in, and
# whether a text names another of them. iStack's own is in .istack/agents.yaml, the others are the
# `repo.<owner>/<name>=on` lines of ~/.istack/settings (ISTACK_SETTINGS), as engine/src/repos.ts reads them.
settings="${ISTACK_SETTINGS:-$HOME/.istack/settings}"

# The repos on GitHub this copy is of, `owner/name` a line, by its remotes; never their whole address,
# which may hold a login.
repos() {
  { git config --get-regexp '^remote\..*\.url$' 2>/dev/null || true; } |
    perl -ne 's/^\S+ //; s/\s+$//; s{/+$}{}; s/\.git$//; print "$1\n" if m{([^/:\s]+/[^/:\s]+)$}'
}
lower() { tr '[:upper:]' '[:lower:]'; }
# iStack's own repo in lower case, when this skill is in a copy of it.
own_repo() {
  local at; at="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)/../../../.istack/agents.yaml"
  [ ! -f "$at" ] || sed -nE 's/^repo:[[:space:]]*"?([^"[:space:]#]+).*/\1/p' "$at" | lower
}
# The other repos in the settings, on or off, in lower case. Fails for a line that can't be read, and for a
# file that can't: it may be a private repo's.
other_repos() {
  local text
  # Only "no such file" means that there are none: a folder that can't be looked into may hold one, and so may
  # what a link leads to that isn't there now.
  perl -MErrno=ENOENT -e 'exit(!lstat($ARGV[0]) && $! == ENOENT)' "$settings" || return 0
  text="$(cat "$settings")" || { echo "iStack's settings can't be read, so nothing can be kept from another repo." >&2; return 1; }
  OWN="$(own_repo)" perl -C0 -ne 'next unless /^[^a-z0-9#]*repo/i; s/\s+$//;
    m{^repo\.((?i:[a-z0-9][a-z0-9_-]{0,38}/(?!\.{1,2}=)[\w.-]{1,100}))=(?:on|off)$} && $1 !~ /\.git$/i or do {
      print STDERR "line $. of the settings file is not one iStack can read: one for another repo reads repo.<owner>/<name>=on, or =off\n"; exit 1 };
    print lc($1), "\n" if lc($1) ne $ENV{OWN}' <<< "$text"
}
# The one of the other repos that this copy is of; nothing for iStack's own, or for a folder of none of
# them. Fails when it is a copy of two of the user's repos: the call could then be about either.
whose() {
  local mine others own
  others="$(other_repos)" || return 1
  own="$(own_repo)"; mine="$(repos | lower | sort -u)"
  mine="$(grep -xF -f <(printf '%s\n' "$others" "$own" | grep .) <<< "$mine" || true)"
  if [ "$(grep -c . <<< "$mine")" -gt 1 ]; then
    echo "This folder is a copy of two of your repos, so iStack can't tell which this call is about. Run it in a copy with one of them as its remotes." >&2
    return 1
  fi
  [ "$mine" = "$own" ] || printf '%s' "$mine"
}
# Where iStack leaves this call the file $1: beside the settings, or in the folder of the repo it is about.
call_file() {
  local of; of="$(whose)" || return 1
  printf '%s' "$(dirname "$settings")/${of:+calls/$of/}$1"
}
# Says "yes" when what is on stdin names the repo $1, in a text for the repo $2, and "no" when it doesn't: the
# patterns of engine/src/private-names.ts, on bytes, as a draft may hold some that are no UTF-8.
names_it() {
  NAME="$1" TO="$2" perl -C0 -0777 -ne 'my ($o, $n) = split m{/}, $ENV{NAME};
    my $end = "(?![a-z0-9]|[_-][a-z0-9])";
    my $but = index($ENV{TO}, "$ENV{NAME}.") == 0 ? "(?!" . quotemeta(substr $ENV{TO}, length $ENV{NAME}) . "$end)" : "";
    my $start = qr{(?:^|[^a-z0-9-]|%[0-9a-f]{2}|\\(?:[nrt]|u00[0-2][0-9a-f]|x[0-2][0-9a-f])|\[[\d;]{0,16}m)}i;
    my $around = qr{(?:[ \t\x60*"\x27]|</?[a-z]{1,8}>){0,3}}i;
    my $one = qr{(?:\\{0,4}/|%(?:25){0,3}2f|\\{1,4}(?:u00|x)2f|&\x230{0,4}47;|&\x23x0{0,4}2f;|&sol;)}i;
    my $unseen = qr/(?:\x1b|\x9b|\\(?:u001b|x1b|0?33|e))\[[\d;:?]{0,32}[@-~]|\0|\xe2\x80[\x8b-\x8f]|\xe2\x81[\xa0-\xa4]|\xef\xbb\xbf|\xe1\xa0\x8e|\xc2\xad/i;
    my $named = qr/$start\Q$o\E$around(?:$one){1,3}$around\Q$n\E$but$end/i;
    my $shown = $_; $shown =~ s/$unseen//g;
    print $_ =~ $named || $shown =~ $named ? "yes" : "no"'
}
# Fails when what is on stdin, called $1, names another of the user's repos than the one it goes to, unless
# GitHub says that anyone can read that one, and when it can't be looked over. It catches the name, not code.
no_other_repo() {
  local others own to text one
  text="$(cat)"
  others="$(other_repos)" || return 1
  own="$(own_repo)"
  if [ -n "${GH_REPO:-}" ]; then to="$(lower <<< "$GH_REPO")"; else to="$(whose)" || return 1; to="${to:-$own}"; fi
  while IFS= read -r one; do
    [ -n "$one" ] && [ "$one" != "$to" ] || continue
    case "$(names_it "$one" "$to" <<< "$text")" in
      no) continue ;;
      yes) ;;
      *) echo "$1 couldn't be looked over for the names of your other repos. Nothing was filed." >&2; return 1 ;;
    esac
    [ "$(gh api "repos/$one" --jq .visibility 2>/dev/null < /dev/null || true)" != public ] || continue
    echo "$1 names $one, another of your repos, which GitHub doesn't show as public. Nothing was filed: take it out first." >&2
    return 1
  done <<< "$(printf '%s\n' "$own" "$others")"
}
