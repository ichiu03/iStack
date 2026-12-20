#!/usr/bin/env bash
# Runs the benchmark in its container (docs/architecture.md, "Benchmark container").
# Usage: bench/container/run.sh run [flags of `cli.ts run`]   a benchmark run; asks for the token
#        bench/container/run.sh validate [flags]              checks the golden set; no token
#        bench/container/run.sh check                         before a first run: whether agents or
#                                                             graded code can reach this machine
#        bench/container/run.sh exec <command...>             anything else in it; no token
# Results land in ~/.istack/bench on this machine (ISTACK_BENCH_RESULTS moves them), the only
# folder of the host the container can write. Needs a running Docker engine and nothing else.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
results="${ISTACK_BENCH_RESULTS:-$HOME/.istack/bench}"
image="istack-bench"
home="/home/bench"

fail() { echo "$1" >&2; exit 1; }

command="${1:-}"
[ $# -gt 0 ] && shift
case "$command" in
  run) inside=(node "$home/iStack/engine/src/bench/cli.ts" run --export "$home/results" "$@") ;;
  validate) inside=(node "$home/iStack/engine/src/bench/cli.ts" validate "$@") ;;
  check) inside=(node "$home/iStack/test-support/bench-host-check.ts") ;;
  exec) inside=("$@") ;;
  *) fail "usage: bench/container/run.sh run|validate|check|exec [args]" ;;
esac

# The container sees only this folder, so a worktree's .git file would point nowhere in it.
[ -d "$repo/.git" ] || fail "Run this from the main checkout: $repo is a git worktree."
command -v docker >/dev/null || fail "No docker command. Install a Docker engine first (OrbStack or Colima on a Mac)."
docker info >/dev/null 2>&1 || fail "Docker isn't running. Start it (OrbStack, or: colima start) and try again."

# The token comes from the environment or a hidden prompt, and goes to the container by name:
# it is never an argument, so it shows in no shell history and no process list.
pass=()
if [ "$command" = run ]; then
  if [ -z "${CLAUDE_CODE_OAUTH_TOKEN:-}" ]; then
    [ -t 0 ] || fail "CLAUDE_CODE_OAUTH_TOKEN isn't set, and there's no terminal to ask for it on."
    read -rs -p "Paste the token from 'claude setup-token' (hidden), then press Return: " CLAUDE_CODE_OAUTH_TOKEN
    echo
    [ -n "$CLAUDE_CODE_OAUTH_TOKEN" ] || fail "No token given."
  fi
  export CLAUDE_CODE_OAUTH_TOKEN
  pass=(--env CLAUDE_CODE_OAUTH_TOKEN)
fi
[ -t 0 ] && [ -t 1 ] && pass+=(--tty --interactive)

mkdir -p "$results"
echo "Building the container (a few minutes the first time)..."
docker build --quiet --tag "$image" --build-arg "BENCH_UID=$(id -u)" "$here" >/dev/null

# A server on this machine's own loopback, where iStack's engine would be, for the check to try.
if [ "$command" = check ]; then
  command -v node >/dev/null || fail "The check needs node on this machine."
  port_file="$(mktemp)"
  node -e 'const s = require("node:http").createServer((_, r) => r.end("check"));
    s.listen(0, "127.0.0.1", () => console.log(s.address().port));' >"$port_file" 2>/dev/null &
  server=$!
  trap 'kill "$server" 2>/dev/null; rm -f "$port_file"' EXIT
  for _ in $(seq 100); do [ -s "$port_file" ] && break; sleep 0.1; done
  [ -s "$port_file" ] || fail "Couldn't serve on 127.0.0.1."
  inside+=("$(cat "$port_file")")
fi

# No capabilities, no new privileges, not root, its own network. bubblewrap, under Claude Code's
# sandbox and grading's, needs three of Docker's defaults changed, none of which adds a privilege:
#   seccomp.json    Docker's own profile plus the calls that build a user namespace's mounts
#   apparmor        Docker's AppArmor profile forbids mount, inside a user namespace too
#   systempaths     /proc unmasked, or the kernel refuses the sandbox a /proc of its own
status=0
docker run --rm --init \
  --cap-drop ALL \
  --security-opt no-new-privileges \
  --security-opt "seccomp=$here/seccomp.json" \
  --security-opt apparmor=unconfined \
  --security-opt systempaths=unconfined \
  --pids-limit 4096 \
  --mount "type=bind,source=$repo,target=$home/iStack,readonly" \
  --mount "type=bind,source=$results,target=$home/results" \
  ${pass[@]+"${pass[@]}"} \
  "$image" "${inside[@]}" || status=$?
[ "$command" = run ] && echo "On this machine, results are in $results"
exit "$status"
