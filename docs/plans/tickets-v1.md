# Tickets v1 (Layer 2)

## Ask
Build Layer 2 from `docs/plans/layer-goals.md`: a GitHub issue form in the confirmed lean format,
labels for type, risk, size and review tier, and stub `.istack/agents.yaml` and `.istack/risk.yaml`
reflecting Layers 3-4. Dogfood the format on iStack's own build, and measure which fields predict a
clean merge so the format can shrink. No issues filed until the user is back at the laptop.

## Out of scope
- Filing tickets (held; Alfred should file the first ones, which also proves Layer 1).
- The conductor, a label-sync Action, the ledger and AI review tooling.
- `.claude/skills/alfred/` (built in its own session on `alfred-v1`).

## Done criteria (from layer-goals.md, Layer 2)
- [x] GitHub has an issue form with the lean fields. Proof: `.github/ISSUE_TEMPLATE/ticket.yml`
      parses, and its `###` headings are a superset of Alfred's draft schema (real run, see Log).
      The form goes live on GitHub only when this branch merges to main.
- [x] Labels exist for every form value: `type:*`, `risk:*`, `size:S|M`, plus `tier:*` for review
      tier. Proof: `gh label list`.
- [x] Alfred files into it. Proof: the conductor's real runs filed their tickets with Alfred's
      `file-drafts.sh` (#37, #53, #57, #59; `docs/proof/conductor-dispatch/` and its `sandbox/`).
- [ ] On three test tickets of different types and risk levels, the conductor picks the right agent
      from the labels alone. Partial: a dry run of `.istack/agents.yaml` rules routes four label
      sets as intended, and switching Codex off reroutes to the fallback (see Log). Inconclusive
      until the conductor exists and the user confirms the routing table.
- [ ] An agent starts each test ticket without asking the user anything. Needs filed tickets.

## Decisions and assumptions
- Stack: TypeScript (the user, 2026-12-16), with SQLite for the ledger. The scaffold ticket names
  it; agreed order: file the Phase 1 tickets, then align the measurement layer before the ledger
  ticket starts.
- Form headings match Alfred's `ticket-schema.md` exactly, plus one: `Risk reason` (which rule in
  `.istack/risk.yaml` matched), so Risk stays a clean dropdown. Alfred's schema should add it.
- Independence and uncertainty are derived by the conductor, never asked. Budget and agent hints
  are deferred; size sets the default budget in `.istack/agents.yaml`.
- Review tier is a label derived from risk (`.istack/risk.yaml` `review_tier`), not a form field.
- `.istack/risk.yaml` holds the proposed defaults, marked `status: proposed` until the user
  confirms. Routing rules in `.istack/agents.yaml` are starting guesses for the ledger to replace.
- `AGENTS.md` holds the durable defaults (effort, time and spend by size, subagents, report format,
  two failed attempts then stop), so tickets carry only overrides.
- New issues get `status:triage`; Alfred or a later readiness check flips them to `status:ready`
  or `status:needs-info`.

## Does the format work? (measurement)
iStack's own build is the first dataset.
- **Clean merge:** merged on the first attempt, no changes the user requested, not reopened, and no
  fix to the same files within 14 days. Revert and rework rate is tracked against the 5% target.
- **Per ticket:** the fields as filed (GitHub keeps the body's edit history), Alfred's readiness
  score, attempts, the user's minutes, and the outcome. Until the ledger exists, a one-line retro
  comment on close records attempts, minutes, clean merge yes or no, and which field was wrong.
- **Predicted against actual:** files likely touched against files actually touched; derived
  uncertainty against attempts; size against wall clock; risk at filing against risk from the diff;
  fields edited after filing (the field was wrong); questions the agent asked, by the field they
  concern (the field was missing).
- **Decision rule:** at tens of tickets the numbers are descriptive, so act only on large, repeated
  gaps. A field that never predicts anything is cut; one that keeps causing rework gets a stricter
  prompt or a check. Every format change is a dated line in the Log.

## Log
- 2026-12-16: Built on `tickets-v1`. Proof run (`scratchpad/proof.py`, not committed): three YAML
  files parse; form headings cover all of Alfred's; no form value lacks a label; every routing rule
  has an enabled, different fallback. Dry run: docs/low/S → codex/sol; feature/medium/M →
  claude-code/opus; migration/high/M → claude-code/opus; migration/low/S → codex/astra; with Codex
  off, docs/low/S → claude-code/opus (fallback).
- 2026-12-16: Created earlier under the superseded six-phase plan, still on GitHub: labels
  `driver:agent|human`, `status:triage|ready|needs-info`, and milestones "Phase 1"-"Phase 6".
  Keep, rename to layers, or delete: the user's call.
- 2026-12-16: Gap: `CLAUDE.md` doesn't reference `AGENTS.md`, so Claude Code workers won't load it.
  Fix is one line (`@AGENTS.md` in Context); auto mode blocked this session from editing `CLAUDE.md`,
  so it waits for the user. 2026-12-18: still open for interactive sessions; conductor workers get
  `AGENTS.md` in their brief (`engine/src/conductor/brief.ts`).
