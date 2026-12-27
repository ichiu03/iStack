# How the skill's scripts ask the open iStack for something; sourced by them (`. engine.sh`), never run.
engine="http://127.0.0.1:${ISTACK_ENGINE_PORT:-47474}"

# The repo that what is asked is about, when it isn't iStack's own: set by the scripts for which that counts.
about=""

# Sends iStack what is on stdin, or asks it something when that is empty, and prints its answer.
ask() {
  local out body url="$engine$1${about:+?repo=$about}"; body="$(cat)"; shift
  [ -z "$body" ] || set -- -H 'content-type: application/json' --data-binary "$body"
  out="$(curl -sS --noproxy '*' --max-time 60 -w '\n%{http_code}' "$@" "$url" 2>/dev/null)" || {
    echo "iStack isn't open, so nothing was done. Open it, then do this again." >&2; exit 1; }
  if [ "${out##*$'\n'}" != 200 ]; then
    printf '%s' "${out%$'\n'*}" | perl -MJSON::PP -0777 -ne 'binmode STDERR, ":utf8"; print STDERR "Not done: ", (eval { decode_json($_)->{error} } // "iStack gave no reason"), "\n"'
    exit 1
  fi
  printf '%s' "${out%$'\n'*}"
}
# The names and values given, as JSON: read as UTF-8, or an apostrophe as phones write it arrives as others.
json() { perl -MJSON::PP -MEncode -e 'print encode_json({ map { decode("UTF-8", $_) } @ARGV })' "$@"; }
# What is asked about ticket number $1 of the repo this is about, with the names and values after it, as JSON.
ticket() { local number="$1"; shift; json repo "$about" "$@" | sed "s/}\$/,\"number\":$number}/"; }
