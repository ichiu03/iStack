#!/bin/sh
# A fake `gh` for PR 7, copied in as `gh` beside its state: `labels` (one name a line) and
# `comments.jsonl` (one comment's JSON a line). Logs each call to `calls`. Plain sh and awk, not
# node: the guard's tests call it several times each, and a node start-up costs ten times as much.
dir="${0%/*}"
printf '%s\n' "$*" >> "$dir/calls"
method=GET path="" body=""
while [ $# -gt 0 ]; do
  case "$1" in
    -X) method="$2"; shift ;;
    -f) body="${2#body=}"; shift ;;
    repos/*) path="$1" ;;
  esac
  shift
done
# A JSON list of lists (what `gh api --paginate --slurp` prints) from one JSON value a line.
slurp() { awk 'BEGIN { printf "[[" } { printf "%s%s", (NR > 1 ? "," : ""), $0 } END { print "]]" }'; }
case "$method" in
  POST)
    printf '%s' "$body" | awk 'BEGIN { printf "{\"user\":{\"login\":\"github-actions[bot]\"},\"body\":\"" }
      { gsub(/\\/, "\\\\"); gsub(/"/, "\\\""); printf "%s%s", (NR > 1 ? "\\n" : ""), $0 }
      END { print "\"}" }' >> "$dir/comments.jsonl"
    echo "{}" ;;
  DELETE)
    name="${path##*/}"
    if ! grep -qxF "$name" "$dir/labels"; then
      echo "gh: Label does not exist (HTTP 404)" >&2; exit 1
    fi
    grep -vxF "$name" "$dir/labels" > "$dir/labels.new"; mv "$dir/labels.new" "$dir/labels" ;;
  *)
    case "$path" in
      */labels) awk '{ printf "{\"name\":\"%s\"}\n", $0 }' "$dir/labels" | slurp ;;
      *) slurp < "$dir/comments.jsonl" ;;
    esac ;;
esac
