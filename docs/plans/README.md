# Plans

One file per feature of big work: `docs/plans/<feature>.md`. Small tasks get no plan file.

- The orchestrator writes it when it plays back the plan, commits it once I approve, and is the
  only one who edits it. Agents work from it.
- A criterion is ticked only when its proof passes.
- When the feature ships, the orchestrator follows the ship step in the global CLAUDE.md: fold
  what lasts into the docs, then delete the plan in the commit that ships the feature.

## Plan file shape

```markdown
# <Feature>

## Ask
<What I asked for, in my own words.>

## Out of scope
- <What we're deliberately not building in this feature>

## Acceptance criteria
- [ ] <Criterion, stated so a test or a real run can prove it>

## Assumptions and slow-down areas
- <Assumption, or a slow-down area this touches and how it's handled>

## Phases
- [ ] Phase 1
  - <piece>: criteria <refs>, review strong | light, proof <e2e test / real run / screenshot>
- [ ] Phase 2

## Log
<Short, append-only: decisions and surprises, dated. Not a status dump.>
```
