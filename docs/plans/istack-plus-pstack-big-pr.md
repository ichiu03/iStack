# 10.4: one big PR made of small ones, saved as it goes

The design of piece 10.4 in `istack-plus-pstack-build.md`, with what 8.1, 10.5 and 10.6 need from it. Two designs (A and
B below) were made apart and one agent attacked both and joined them, on 2026-12-24 at af7b7c54, by reading only. The code decides where
it differs. Delete this file when 10.4 ships.

## What the attack found
1. **Both: an engine crash on the Mac loses the run's work.** `save()` answers null for a taken-over run (`claude-adapter.ts:975`); then its clone is deleted.
2. **Both: code could run outside the sandbox.** Only fix runs check that their base is safe to install from (`claude-adapter.ts:475`). Runs from a ticket's branch or a save must too.
3. **Both: once a piece changes `package.json`, later small checks get no packages** (`check-place.ts:445`).
4. **A: mentions break it.** `withoutMentions` rewrites commits, so the next piece no longer descends from the landed one.
5. **A: running the guard only on PRs into `main` unguards `build/pstack`.**
6. **A: `overwrite` deletes by the `name` input, but an unzipped upload is named after its file.** Set both the same.
7. **B: `news.md` sits in the agent's own folder,** where a planted link could redirect the write.

## The flow
1. **Start.** The first building run's branch is the ticket's branch. Later runs start at its last landed commit, with the last save restored, uncommitted files included. A redo after an undo gets a new branch.
2. **Build.** The lead keeps one line of commits, never merged or amended.
3. **Hand in.** It writes `<outbox>/pieces/3.json`: commit, title, body, 1 to 20 pass-or-fail checks. At three unanswered, it ends.
4. **Save, every 5 minutes.**
   - *Mac:* new commits go to `savedRef`. Uncommitted files stay on disk and are saved once the worker stops.
   - *Cloud:* the job's sealed file is uploaded if changed, and at each hand-in.
5. **Scan.** The commit must be on the run's branch, after the last landed one. `checkIncoming` covers everything since, `findSecret` the words. `withoutMentions` always starts from the run's first commit, so ids hold; a save keeps the agent's commits, and is brought onto what landed as the next run starts (`savedOnLanded`).
6. **Open.** For the lowest unlanded piece only, the engine pushes `istack/42/piece/<run>-3` (a run's numbers start at 1 again) and opens a PR into the ticket's branch: "Part of #42".
7. **Check.** After green CI, `tryReview` runs the fresh agent. Its criteria are the piece's checks plus two of the engine's: it does what its title says, and nothing that worked stops. It sees the ticket's locked criteria too.
8. **Answer.**
   - *Yes:* if the PR is still open at that head and base, and the ticket isn't held or stopped, the engine moves the ticket's branch to exactly that commit, with a lease on the old one.
   - *No, or red CI:* the reason goes to `news.md` in the run's read-only playbooks folder. The lead fixes on top and hands in again, with the pieces above folded in, and names the piece it puts right (`"rights"`), a sign that it has heard; its check is asked about every no still open, from any run. In the cloud, until step 4, the next run hears it in its brief.
   - *No answer* (no CI run after 20 minutes, or one that was cancelled or has no end after 90, checker failed twice): the engine closes the small PR, and the rest goes into the big one.
9. **Wait.** A run that ends with pieces unanswered is `waiting`: ticket `approved`, start held, nothing running. A no, or all landed without a final hand-in, resumes the conversation. Ending with nothing pending and no PR fails as today.
10. **Big PR.** Once `pr-title.txt` and `pr-body.md` are in and nothing is pending, the engine pushes the last stretch and opens the PR to `main`. The rest is as built.

**No commit heads both a small and the big PR.** `readCi` and `main`'s required checks both go by commit. Without a last stretch, the engine adds an empty commit.

## How commits leave a running job
**Chosen: a second step uploads the sealed file.** A small local action with `background: true` runs the pinned `upload-artifact` in a loop.
- The agent's step never holds the upload token.
- Two names in turn keep one whole copy; a number inside the seal shows which is newest.
- The job script must end the loop, or GitHub waits for it.
- `fetchResult` refuses unfinished runs and `takeIn` reuses one pack name, so saves need their own way in. The newest one stands in for a missing final file.

**Not chosen:** pushing with the job's token (public before the scan, breaks `push-refused`), or ending the job at each piece (a lost machine loses everything since). The second is the fallback.

## What the engine takes from pstack
| pstack step | Now |
|---|---|
| Open, stack, rebase, retarget | `pieces/N.json` |
| `shipping`: verify, land bottom-up | Engine |
| `babysit`, `/loop` | Read `news.md` before each piece and before ending |
| `autopilot-*` | Not used |

10.12's rules must say so; until then no pieces come.

## What is stored
- **`pieces`:** run, agent's and pushed commits, words, checks, PR, state, reason, owner, cost (in `spentSince`).
- **`ticket_branches`:** branch, start, last landed commit, final hand-in.
- **`saved_work`:** also the last real commit.
- **The start note:** the clone's identity, so a new engine can save.
- **Outcome `waiting`,** and `piece` as a reason to hold a start.

## Crashes
Rows are written before GitHub is asked; then GitHub decides.

| Dies | Then |
|---|---|
| Agent or engine, Mac | Clone saved, next run goes on |
| Engine or machine, cloud | `pickUp`, newest upload |
| Before a PR opens | Found by branch and base, closed ones too, so that one someone closed isn't opened again; else opened |
| During a check | Checked again |
| After landing | Landed if the branch contains it |
| Someone else pushed, or closed a small PR | Ticket goes to the user; sent on again, it goes on from its branch as GitHub has it |
| The big PR can't be opened, twice | A failed try: the next run hears why |

## Each existing part
| Part | Small PR | Big PR |
|---|---|---|
| CI, secret scan, `.github` refusal | Yes | Yes |
| Fresh agent | The piece | The ticket |
| Test guard, new tests, proof comment | No | Yes |
| Hidden checks, dodge hunt, planted passes, group | No | Yes |
| Risk, approval, autopilot, merge queue, clashes | No | Yes |
| Undo | Fix on top | Whole ticket |
| Two failed tries | One per run with a no | As built |

`attempts.pr` holds only the big PR, so other parts never see small ones.

- **8.1** goes by the big PR and the files it really changed. **10.5** skips pstack, not the checks: one PR, no pieces.
- **10.6** uses `news.md` and the held start; **10.2** pauses with the save.

## Files
- **New:** `conductor/pieces.ts` (a `Watch`), `piece-rows.ts`, `.github/actions/send-saves/`.
- **Conductor:** `run`, `worker`, `claude-adapter`, `isolation`, `dispatch`, `store`, `starts`, `waits`, `again`, `brief*`, `cloud-*`; `reviews` only to share its check slot.
- **CI:** `cloud-run.yml`; an `if` on each job of the guard trigger, new-tests and the path-filtered workflows, since `branches-ignore` goes by the base and would unguard any PR into such a branch; `ci/small-pr.ts` has the guard and the proof comment skip small PRs too.
- **`risk.yaml` and the guard's list:** add `piece*.ts`.

## CI in bounds
One small PR in CI per ticket, two in all: 10 jobs. B measured 44 machine-minutes per CI run. This Mac's one check slot is the tighter limit.

## Build it in five steps
**1. Go on from the save**
- After a kill, the next run has the same commits, uncommitted files and conversation.
- A save's changed `package.json` is never installed outside the sandbox.
- A secret is never saved.

**2. Small PRs after the run ends, with waiting** (Mac and cloud; built: "Small pull requests" in `docs/architecture.md`)
- Three land in order, each after green CI and a yes, one with an @mention in its commit.
- A no stops those above; no answer sends the rest on.
- No head is shared; PRs into `build/pstack` stay guarded.
- A kill at each step gives no second PR and no lost piece.
- A held ticket lands nothing; runs without pieces are unchanged.

**3. Landing during a Mac run** (built: "While the run works" in `docs/architecture.md`)
- Piece 1 lands while a pretend lead builds piece 3.
- A no shows in `news.md` within a minute.

**4. The same from a running cloud job** (built: "Sent on the way" in `docs/architecture.md`; the last line waits for the real job)
- A force-killed job loses at most 6 minutes.
- The agent's user can't find the token, and `push-refused` passes.
- The job ends within a minute of the agent.
- One real ticket gives two small PRs and one big one, with one run killed.

**5. New packages** (built: "New packages" in `docs/architecture.md`)
- A piece that adds a package, and those after it, still land as small PRs: the check installs them inside the sandbox,
  and nothing of theirs runs outside it.

All wait for 10.12, #146, #150, #153 and #156.

## Risks
- **New packages** that can't be installed in the sandbox end small landings for that run: the rest goes into the big PR.
- **Weak checks by the lead** are caught only at the big PR.
- **Helpers' copies aren't saved** until the lead has joined them on its branch, with iStack's own command ("Helpers side by side" in `docs/architecture.md`).
- **The upload loop** was tried on GitHub: two names always leave one whole copy (one that failed is followed by a new name), and a cancel, a failed step and a time
  limit all reach it. A forced cancel and a lost machine don't, and leave the copy.
- **Unchecked:** that a small PR shows as merged off `main` (else the engine closes it); whether the upload token can write caches.

## Rejected
- **A's branch name** (a redo after an undo collides) and **two pieces per run** (too many restarts).
- **A's mid-run saving of uncommitted files on the Mac:** one could be swapped mid-read, and the disk has them.
- **A's CI lookup by branch:** GitHub's rule goes by commit.
- **B's news into a cloud job, new ticket state, numbered uploads:** unneeded.

## Settled by the orchestrator, until the user says otherwise
1. The last stretch, or a ticket of one piece, may go straight into the big PR, whose checks are harder.
2. The two failed tries start again once a small PR has landed.
3. New packages are installed inside the sandbox (step 5), before 10.13.

## Only the user can do
1. The `tests-approved` label for this work, with the rest of `build/pstack`.
2. Switch on the real cloud job, for step 4's real run.
