#!/usr/bin/env bash
# Takes back the yes that started a ticket on this call (file-drafts.sh --start), when the user says "stop": as Undo
# in the window does before its work begins, and as Stop does after that. iStack has to be open.
# Usage: stop.sh <number>
# It is about the tickets of the repo this call is about (whose.sh) and no other's.
set -euo pipefail

[[ $# -eq 1 && "$1" =~ ^[1-9][0-9]*$ ]] || { sed -nE 's/^# Usage: //p' "$0" >&2; exit 2; }
# shellcheck source=whose.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)/whose.sh"
. "$(dirname "$0")/engine.sh"
about="$(whose)"; about="${about:-$(own_repo)}"  # always by name, as in autopilot.sh
ticket "$1" | ask /conductor/unapprove > /dev/null 2>&1 || ticket "$1" | ask /conductor/stop > /dev/null
echo "#$1 is stopped. It waits for you in the window."
