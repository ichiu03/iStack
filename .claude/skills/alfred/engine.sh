# How the skill's scripts ask the open iStack for something; sourced by them (`. engine.sh`), never run.
engine="http://127.0.0.1:${ISTACK_ENGINE_PORT:-47474}"

# The repo that what is asked is about, when it isn't iStack's own: set by the scripts for which that counts.
about=""

no_answer() { echo "iStack didn't answer, so that may be done or not. Look in the window." >&2; exit 3; }
# Sends iStack what is on stdin, or asks it something when that is empty, and prints its answer. Fails with 1 when
# nothing was done, and with 3 when nobody can tell: iStack got it, and its answer never came.
ask() {
  local out body code=0 url="$engine$1${about:+?repo=$about}"; body="$(cat)"; shift
  [ -z "$body" ] || set -- -H 'content-type: application/json' --data-binary @-
  out="$(curl -sS --noproxy '*' --max-time 60 -w '\n%{http_code}' "$@" "$url" 2>/dev/null <<< "$body")" || code=$?
  case $code in
    0) ;;
    7) echo "iStack isn't open, so nothing was done. Open it, then do this again." >&2; exit 1 ;;
    *) no_answer ;;
  esac
  if [ "${out##*$'\n'}" != 200 ]; then
    printf '%s' "${out%$'\n'*}" | perl -MJSON::PP -0777 -ne 'binmode STDERR, ":utf8"; print STDERR "Not done: ", (eval { decode_json($_)->{error} } // "iStack gave no reason"), "\n"'
    exit 1
  fi
  printf '%s' "${out%$'\n'*}"
}
# The names and values given, as JSON: read as UTF-8, or an apostrophe as phones write it arrives as others. The value
# of a name that ends in # is a number, and of one that ends in @ the file with the text, which may be too long to be given.
json() { perl -MJSON::PP -MEncode -e 'my %of;
  while (my ($name, $is) = splice @ARGV, 0, 2) {
    my $kind = $name =~ s/([\@#])$// ? $1 : "";
    if ($kind eq "@") { open my $in, "<", $is or die "$is: $!\n"; local $/; $is = <$in> }
    $of{$name} = $kind eq "#" ? 0 + $is : decode("UTF-8", $is);
  }
  print encode_json(\%of)' "$@"; }
# What is asked about ticket number $1 of the repo this is about, with the names and values after it.
ticket() { local number="$1"; shift; json repo "$about" number# "$number" "$@"; }
# Prints what iStack's answer on stdin has Alfred say.
says() { perl -MJSON::PP -0777 -ne 'binmode STDOUT, ":utf8"; print decode_json($_)->{says}, "\n"' 2>/dev/null || no_answer; }
