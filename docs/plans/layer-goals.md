# Layer goals (from voice alignment with the user, 2026-12-16)

The user's own stated goals, layer by layer. Where this file conflicts with the research report, this file wins.

## Layer 1: Alfred

**Goal:** Turn the user's brain dump, spoken or typed, into ready GitHub issues. Alfred decides
whether it needs to ask anything, asks until the readiness checklist passes, flags clashes with the
vision, and files the ticket or tickets. Alfred decides how many tickets a request needs: one task
may become several.

**Why:** The user won't write tickets by hand. Alfred pushes back when the user is wrong. Vague
tickets are where factories break, and agents rarely ask questions unprompted (complete specs merged
89% vs 60% for weak ones). Being grilled keeps the user sharp on what is being built. Interviewing
only pays on vague or multi-file work, so Alfred triages rather than always grilling.

**Done when:** the user talks to Alfred about a real iStack feature and Alfred (1) skips questions
when the request is already clear, (2) pushes back at least once when the user is wrong, (3) files
tickets that pass all 13 readiness checklist items, and (4) an agent can start on those tickets
without asking the user anything.

**Form:** v1 is a Claude Code skill, talked to by voice or text; no app yet. Later the user wants their
own lean UI to see the whole process, watch what each agent is doing, and switch agents on and off.
Existing tools cover parts of this, but the user wants a version fitted to their own tools.

## Layer 2: Tickets

**Goal:** Every piece of work is a GitHub issue in one fixed format. It gives the conductor enough to
route the work to the right agent, and gives the agent enough to work without asking, but no more.
Following "Unhobbling", the ticket states outcomes, not methods.

**Lean format (confirmed by the user):**
- Agent reads: goal, why, done criteria (each with how it's checked), in/out of scope, decisions
  already made, and links to context (not pasted dumps). No step-by-step method.
- Conductor reads (labels/fields): type, risk, size, files likely touched, depends-on.
- Derived, not hand-set: independence (from files touched and dependencies) and uncertainty (from
  type and spread of the change).
- Deferred until measured: budget and agent hints.
- Fields earn their place: the ledger checks which ones predict a clean merge, and the rest get cut.
- Agent capabilities do not live in tickets. They live in the per-project agent registry
  (`agents.yaml`: on/off, strengths by ticket type, cost, limits), which the conductor matches
  against ticket labels. Tickets stay vendor-neutral, so adding or switching off an agent never
  means rewriting tickets.

**Why:** The user won't write tickets by hand. The conductor needs enough to delegate well, but extra
context bogs agents down, so give them the stage.

**Done when:** GitHub has an issue form with these fields and labels, and Alfred files into it. On three
test tickets of different types and risk levels, the conductor picks the right agent from the labels
alone, and an agent starts each ticket without asking the user anything. Expect the format to change
as iStack grows.
