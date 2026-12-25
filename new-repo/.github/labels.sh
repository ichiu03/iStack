#!/usr/bin/env bash
# Makes the labels iStack uses, or updates them: bash .github/labels.sh <owner>/<repo>
set -euo pipefail
repo=${1:?usage: labels.sh <owner>/<repo>}

while IFS='|' read -r name color description; do
  gh label create "$name" --repo "$repo" --color "$color" --description "$description" --force
done <<'LABELS'
type:bugfix|1d76db|Ticket type: bugfix
type:chore|1d76db|Ticket type: chore
type:docs|1d76db|Ticket type: docs
type:feature|1d76db|Ticket type: feature
type:migration|1d76db|Ticket type: migration
type:refactor|1d76db|Ticket type: refactor
type:research|1d76db|Ticket type: research
type:test|1d76db|Ticket type: test
risk:low|c2e0c6|Low risk
risk:medium|fbca04|Medium risk
risk:high|c8371e|High risk: the user approves the plan
complexity:low|d93f0b|Complexity low
complexity:medium|fbca04|Complexity medium
complexity:high|0052cc|Complexity high
size:S|c5def5|Under an hour of human work
size:M|5b9bd5|A few hours of human work
status:triage|d4c5f9|Filed; readiness not yet checked
status:needs-user|d93f0b|iStack needs the user to decide
tests-approved|0e8a16|The user approves the changes to existing tests (only the user adds it)
LABELS
