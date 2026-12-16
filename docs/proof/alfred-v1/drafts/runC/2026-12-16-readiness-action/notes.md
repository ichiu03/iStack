# Notes

- Cold-read subagents (general-purpose, read-only), tokens reported by the harness:
  01 round 1: 47,711 (4 questions). 01 round 2: 45,591 (3 questions).
  02 round 1: 43,282 (1 question). 02 round 2: 43,815 (1 question).
- The dry run passes. `size:S` and `size:M` appeared on GitHub mid-session (another session made
  them), so `--create-labels` isn't needed.
- `file-drafts.sh` derives only type, risk and size, so tier and driver labels are added after
  filing with `gh issue edit --add-label`: 01 gets tier:standard and driver:agent; 02 gets
  tier:light and driver:agent.
- Not done: adding Tier/Driver to `ticket-schema.md`'s label line (and the matching fixtures in
  `test-file-drafts.sh`). The edit was denied permission. It's a follow-up for the user, or for
  whoever owns the form, since the schema follows the form once it lands.
- The build plan (`~/iStack/docs/plans/istack-build.md`) is uncommitted, so the tickets inline what
  they need from it.
