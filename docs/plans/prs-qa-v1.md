# PRs and QA v1 (Layers 5 and 6, first pieces)

Approved by the user on 2026-12-17 (voice): build the PR stage and QA in parallel with the conductor.
Goals are the confirmed ones in `docs/plans/layer-goals.md`, Layers 5 and 6.

## Decisions
- The AI reviewer is a setting the user chooses: a fresh-context Claude agent by default, or
  CodeRabbit or Greptile once the user has one (the user, 2026-12-17). The Claude reviewer runs
  locally through the conductor on the user's subscription, so it waits for conductor phase 4.
- Workflow pieces each get their own workflow file, so parallel work doesn't collide in `ci.yml`.

## Pieces
- [x] **A. PR template** (risk low, review light). `.github/pull_request_template.md` with the
  seven Layer 5 sections in order: What and why; Done criteria and proof; Proof table; Screenshots
  or video; Test changes; Risk and rollback; Out of scope. The proof table and screenshots
  sections say CI fills them in and the agent must not. Proof: `grep '^## '` shows the seven in
  order; a real PR opened from the branch shows the pre-filled body.
- [ ] **B. Test-change guard** (risk high, review strong). A PR that edits or deletes an existing
  test (any `*.test.ts`, `e2e/**`, or Alfred `test-*.sh` on the base branch) fails a required
  check until the user adds a `tests-approved` label; added tests pass freely. Proof: three real
  PR runs: a weakened test is blocked, the same PR passes after the label, a PR that only adds a
  test passes.
- [x] **C. CI attaches the proof** (risk high, review strong). When CI finishes on a PR, a
  separate workflow posts or updates one PR comment with the proof table (each job's result, the
  run link) and links to the e2e screenshots CI captured. It never checks out or runs PR code with
  a write token. Proof: a real PR shows the comment with working links, and it updates in place on
  a new push.
- Later, after conductor phase 4: **D. The reviewer** runs on every PR (Claude by default), then
  Layer 6's done check: planted bugs caught on three test PRs, and a twice-flagged mistake becomes a
  lint rule or hook.

## Out of scope
The reviewer itself (D), CodeRabbit or Greptile setup, branch-protection settings (the user's), and
Layer 6's repeat-mistake loop.

## Slow-down areas
B and C change `.github/workflows/`: actions stay pinned to SHAs, no secrets, least permissions,
and each gets a fresh-eyes reviewer before merge.
