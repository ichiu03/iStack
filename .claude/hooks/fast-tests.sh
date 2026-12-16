#!/usr/bin/env bash
# Fast-test gate: runs this project's fast tests when a subagent finishes, so the proof comes
# from the harness rather than from the agent's report. If the tests fail, exit 2 blocks the
# agent from finishing and shows it the failure.
#
# Set FAST_TEST_CMD to the project's fast suite (unit tests, no e2e), e.g.
#   "npm test --silent"   "pytest -q -m 'not e2e'"   "swift test"
# Left empty, the hook does nothing.
FAST_TEST_CMD="${FAST_TEST_CMD:-pnpm test}"

[ -z "$FAST_TEST_CMD" ] && exit 0
input=$(cat)
field() { printf '%s' "$input" | sed -n "s/.*\"$1\": *\"\\([^\"]*\\)\".*/\\1/p" | head -1; }

# One retry only: if this stop already follows a block, let it through. The orchestrator
# re-checks the proof anyway.
printf '%s' "$input" | grep -q '"stop_hook_active": *true' && exit 0

# Gate only agents that write product code. The tester is exempt: a failing test that exposes a
# product bug is its result. Add this project's code-writing specialists here.
GATED_AGENTS="implementer"
case " $GATED_AGENTS " in
  *" $(field agent_type) "*) ;;
  *) exit 0 ;;
esac

# Test where the agent worked (its own worktree, if it had one).
dir=$(field cwd)
cd "${dir:-${CLAUDE_PROJECT_DIR:-.}}" 2>/dev/null || exit 0

# Nothing uncommitted means nothing new to prove.
[ -z "$(git status --porcelain 2>/dev/null)" ] && exit 0

out=$(bash -c "$FAST_TEST_CMD" 2>&1) && exit 0
{
  echo "Fast tests failed ($FAST_TEST_CMD). Fix the cause, never the tests. If the failure was"
  echo "already there or is outside your scope, don't fix it: say so in your report."
  printf '%s\n' "$out" | tail -40
} >&2
exit 2
