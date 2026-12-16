# Alfred v1: proof

Alfred is a Claude Code project skill: `.claude/skills/alfred/` (`SKILL.md`, `ticket-schema.md`,
`readiness-checklist.md`, `file-drafts.sh`, `test-file-drafts.sh`). Done criteria are Layer 1 in
`docs/plans/layer-goals.md`.

## How the runs were done
- Four intakes on real iStack requests, each in a fresh headless Claude Code session in the repo,
  started with `/alfred`. **The user turns were typed by the building agent standing in for the
  user**, picking Alfred's recommended option or handing the decision back; nothing here is the
  user's own voice. AskUserQuestion was turned off (headless can't answer it), so questions came as
  numbered text.
- Nothing was filed. A `gh` wrapper passed read-only calls through and blocked issue and label
  writes. The drafts were then dry-run with the real labels (`dry-runs.txt`).
- Criterion 4 was checked independently: a fresh `claude -p` per ticket, in a clean clone, given
  only the ticket text and the checklist (`cold-reads/`).
- `transcripts/` holds the final round (round 3). `drafts/` holds each run's final drafts. Run A's
  draft was rebuilt from its logged edits, because run D reused the same folder name and overwrote
  it (the fix is in `SKILL.md`; the rebuild matches the live files byte for byte for runs B, C and D).

## Proof table
| Criterion | Proof | Kind | Result |
|---|---|---|---|
| 1. Skips questions when the request is clear | Run D: drafted with no question; cold read and dry run clean | real run (stand-in user) | pass |
| 2. Pushes back at least once when the user is wrong | Run A: three-section template vs the confirmed seven (Layer 5). Run B: committing request text to a public repo; the user handed the call back and Alfred decided. Run C: a script can't judge most of the 13 items | real run (stand-in user) | pass |
| 3. Tickets pass all 13 checklist items, scores shown | Alfred scored all 5 drafts 13/13 (Readiness section of each). Independent scores: A 13, D 13, C2 12, B 12, C1 11 | real run + independent score | **fail, 2 of 5** |
| 4. An agent can start without asking anything | Independent cold reads: A yes, none. D yes, none. C2 yes, with 4 minor questions (2 come from the test clone having no GitHub remote). B no: it builds on the unmerged alfred-v1 branch but says "Depends on: none". C1 no: it depends on the issue form, whose real fields (on another branch) differ from the plan Alfred read | independent real run | **fail, 2 of 5** |
| Filing never files without `--file`, never half-files, safe to rerun | `test-file-drafts.sh`: 16/16 PASS (`test-file-drafts.txt`); mutation probes: 5 of 7 mutants caught, 2 were equivalent (the code they removed is backed up by another check) | test | pass |
| Drafts file cleanly with the repo's labels | `dry-runs.txt`: all 5 would file, labels type/risk/size | real run (dry) | pass |
| Review | One read-only reviewer pass on round 2: 10 findings. Fixed: filing safety (1, 3, 4, 5, 10), schema single-source and size rule (7), voice and pushback order (8), public-issue rule (9). Partly: method drift (6). Open: budget clash (7) | review | 8 fixed, 2 open |

## What the three rounds taught
- **Round 1** (draft schema): an Alfred-free cold read failed 2 of 4 tickets. The causes were links
  to files that aren't in git, and checks that need a merge to main. Fix: tighter checklist items 9
  and 11, and Alfred runs its own fresh-agent cold read.
- **Round 2** (Layer 2 schema): 3 of 4 passed. The failure came from fixing cold-read gaps by
  designing the implementation. Fix: re-read after fixes (two rounds at most), and prefer outcomes
  to methods.
- **Round 3** (after review): 2 of 5 fully clean. The remaining failures share a cause: Alfred's cold
  reader runs in the working tree, where unmerged branch work is visible, so it can't catch
  dependencies on that work.

## Decisions for the user
- **Criterion 4 next step (three rounds reached, so stopped):** proposed fix: Alfred's cold reader
  reads from a clean checkout of the default branch, and any ticket that builds on unmerged work
  must name that branch under Depends on. Approve, change, or drop?
- **Criteria 1 and 2 used a stand-in user.** One real `/alfred` intake by voice, with
  AskUserQuestion on, would close that gap.
- **Budget in tickets:** Layer 2 defers budget hints, but checklist item 7 needs limits, and Layer 4
  says each brief states a budget. For now, size defaults go in each ticket's Working setup until
  `AGENTS.md` or the conductor holds them. Keep that?
- **Tier and driver labels:** the repo now has them, but Layer 2 dropped them. Run C wanted to add
  them to Alfred's schema; the harness blocked the edit. Should they be in the schema, and may
  Alfred ever edit its own schema mid-intake?
- **Readiness table in the issue body:** it's collapsed under `<details>`. Keep it there, or only
  in the draft?
- **`/pr` skill vs the repo PR template:** runs A and D both flagged that the global `/pr` skill's
  sections differ from the Layer 5 template.

Changed after the final runs and not re-run with Alfred (the script tests were re-run: filing 17/17, voice mode 7/7):
- one line in `SKILL.md` so each intake gets a new drafts folder;
- voice mode is now a setting the user flips ("voice on" / "voice off"), saved by `voice-mode.sh`
  in `~/.istack/settings` outside the repo (Layer 1): on means plain spoken questions and no
  AskUserQuestion, off means AskUserQuestion with options (`test-voice-mode.sh`, 7/7);
- `ticket-schema.md` now follows the committed issue form (`migration` type, separate Risk and Risk
  reason, the `status:triage` label, defaults pointing to `AGENTS.md` and `.istack/risk.yaml`), and
  `file-drafts.sh` adds the form's fixed labels. The drafts above use the older schema.

## Live trial 1 (2026-12-16, with the user, by voice)
- Request: risk and complexity research (the user's own brain dump, spoken while driving).
- Pushback: once, accepted. Alfred argued research can only give starting defaults and that the
  ledger and benchmarks decide, so the ticket was kept small.
- Questions: one real decision (whether complexity is set at intake or derived), handed to the
  research by the user.
- Result: filed as issue #2, self-scored 13/13. Two fresh cold readers could start without asking;
  the first one's minor assumptions were folded into the done criteria.
- Not exercised: criterion 1 (skipping questions on a clear request). No independent 13-item score.
