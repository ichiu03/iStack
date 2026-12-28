# Build plan: iStack on top of pstack

Decisions are in `istack-plus-pstack.md`. Drafted by one agent, checked by another, corrected here
2026-12-23.

## The short version
- Eleven phases, 0 to 10. Each ends in something you can try. Phase 10 holds what you changed on 2026-12-24.
- Phase 0 is short tests of what could sink the rest. Phase 2 is cloud running. The first real ticket is phase 3.
- **This can't all be live by morning.** Three things need you: a Claude token for the cloud, your `tests-approved` label, and your yes to vision edits. Most pieces can still be built overnight and tested against a pretend Claude.
- **One decision can't be built as stated.** The engine can't start claude.ai cloud sessions and also keep your limits and the secret scan. I plan for GitHub's machines instead (conflict 1).

## Conflicts, and decisions that can't be built as stated

| # | Problem | What this plan does |
|---|---|---|
| 1 | **"Its own cloud session."** The docs say `claude -p` rejects `--cloud` with a task. Scout 3 found that a scheduled task can start one, but with no documented time or money limit, and it pushes before iStack's secret scan. | Runs Claude Code on GitHub Actions, on your Claude plan. Each ticket gets its own machine. You won't see it at claude.ai/code. |
| 2 | **"No fixed number in the cloud."** GitHub caps jobs at once: 20 on Free, 40 on Pro, 60 on Team, shared with CI. I couldn't read your GitHub plan. | iStack sets no number. A ticket over GitHub's cap waits and says so. A run in the cloud counts at its whole limit from its start, so about five medium ones fit in a $200 day; one on the Mac counts at what it has spent (10.2). |
| 3 | **"The same agent fixes its own work."** A cloud machine is gone when its job ends. | Saves the agent's conversation and branch, then resumes them on a new machine. Test 0.4 decides if this works. |
| 4 | **"It asks me and keeps working."** I found no confirmed way to talk to a running GitHub job. | The agent finishes the rest, then hands back its question. Your answer resumes it. You see the question when the run ends, not live. |
| 5 | **"Likely clashes wait their turn."** The likely-files list is gone, so nothing shows a clash before work starts. | Known order goes in "waits for". Other clashes are found from the files each branch really changed, and the later one waits at merge. |
| 6 | **"iStack takes a broken change back out."** Undoing a change that added tests deletes those tests, and the test lock blocks that. | iStack prepares the undo and tells you. This is your open item 4. |
| 7 | **"Every new test must fail on the old code."** A test can fail only because a new file is missing, which proves little. | The script reports those separately and the fresh agent judges them. |
| 8 | **"The builder never sees the checks."** The repo is public and builders can read web pages. | Check code is never posted. The PR shows only what was done, what happened and what should have happened. |
| 9 | **"Each project gets a verification skill."** The engine works on one repo today. | iStack's own skill is kept current. pstack's skill for creating one ships, ready for a second project. |
| 10 | **`risk.yaml` disagrees with you.** It wants plans for medium risk and no automatic merging before 2027-01-13. No engine code reads either line. | Your newer decisions win. You approve the edit, because that file is yours. |
| 11 | **"Overnight in the cloud" still needs your Mac.** The engine on it starts, scans, pushes and merges. | iStack keeps the Mac awake overnight. A closed lid or flat battery still stops new work. |
| 12 | **Vision lines the plan doesn't list yet.** "iStack may merge... up to medium risk" clashes with autopilot. "One fresh-context reviewer" clashes with the group. "Runs a readiness checklist" clashes with dropping the self-score. | Added to the vision edits you approve. |

The seven review suggestions are answered in the decisions file. New work from them: the exact-undo
exception (8.3), ticket-approved test changes (add to 8.7: your yes covers exactly the tests the ticket
names), and pstack's Eval after about 20 feature tickets.

## How the work runs
- **One change per piece.** A new test counts only once it has been seen failing without the change.
- **"Lock"** says whether a piece touches files your label protects: existing tests, `package.json`, CI files. "Likely" is my judgement.
- **One label.** Tonight's pieces collect on `build/pstack`, then go to `main` as one PR. The ruleset covers only `main`, so your label still decides what lands.
- **Reviewer:** one fresh reviewer per phase, on the phase's finished branch, plus one on the cloud job's security before the token is stored. A "Reviewer: yes" below marks what that reviewer looks at hardest. Nothing reaches `main` while you sleep.
- Work runs in cloud sessions. Window tests run on GitHub, not your Mac.
- Unless a piece says otherwise, proof is a new automated test plus the existing suite.

**Order:** 0 → 1 → 2 → 3 → 5 → 6 → 7 → 8 (8.7, 8.2, 8.1, 8.3, 8.4, 8.5, 8.6) → 9. Phase 4 can run beside 5 and 6. Code for later phases can start early, but it may need redoing if tests 0.1 to 0.5 fail.

---

## Phase 0: short tests of the unknowns
**You can try:** press one button on GitHub and get back a pull request that fixes a typo.
Results go in the plan's log. If 0.1, 0.2 or 0.3 fails, stop and bring you the choices.

**0.1 Cloud round trip with a pretend Claude**
- Passes when: (a) your Mac gets the commit and result back, and nothing from the ticket is readable in the public log or files; (b) a `git push` from inside the job is refused.
- Proof: a real GitHub run from a draft PR, with no secrets and read-only access.
- Risk: high, it sets the security shape. Waits for: nothing. Reviewer: yes. Lock: yes (new CI file).

**0.2 Live sign-in on your plan**
- Passes when: (a) a typo ticket capped at $1 becomes a PR pushed by the engine's login, with a cost reported; (b) a job on any branch but `main` can't read the token. Try (b) with a dummy value first.
- Proof: links to both runs, and your Claude usage page showing plan use.
- Risk: high, sign-in. Waits for: 0.1, the CI file on `main`, your token. Reviewer: yes. Lock: no.

**0.3 Stop, scan and save**
- Passes when: (a) a planted fake secret is caught and nothing reaches GitHub; (b) a run cancelled midway stops, and the work it had saved comes back.
- Proof: two real runs. The pretend Claude is enough.
- Risk: high, security and lost work. Waits for: 0.1, and its CI file on `main` if it is started by button. Reviewer: yes. Lock: yes.

**0.4 Same agent, new machine**
- Passes when: a second GitHub job, given only the saved file, answers with a fact that is only in the first run's conversation, not in the branch or the brief. (A test on one Mac proves nothing: Claude Code finds old conversations in its own history.) A first look can use an empty `CLAUDE_CONFIG_DIR` holding only that file; the two-job run is the gate for 5.1.
- Proof: command output from both runs. The docs say a saved file can be resumed; these flags are untested.
- Risk: medium, small plan usage. Waits for: nothing. Reviewer: no. Lock: no.

**0.5 The real app inside an agent's run**
- Passes when: (a) an agent on a GitHub machine opens iStack, clicks something and saves a video; (b) the app it opened can't read the Claude token.
- Proof: the video, and the refused read.
- Risk: high, it runs untrusted code beside a login. Waits for: 0.1. Reviewer: yes. Lock: yes.

**0.6 Playbooks an agent can read but not change**
- Passes when: a worker reads a file in the shared playbook folder, and its attempt to write there is refused.
- Proof: a real worker run with output.
- Risk: low. Waits for: nothing. Reviewer: no. Lock: no. Also run on GitHub's Linux machine, since most work happens there.

---

## Phase 1: safe limits before many agents run
**You can try:** turn the daily limit off and on, and see a ticket with an unproven line held back.

**1.1 Unproven blocks a merge**
- Passes when: (a) a PR with an unproven or inconclusive line isn't done and doesn't merge by itself; (b) the ticket names that line; (c) an unproven safety fact holds the merge but doesn't start a fix.
- Proof: tests on the done check and merge rule. At least two existing tests expect the opposite today, probably three.
- Risk: high, it decides what merges. Waits for: nothing. Reviewer: yes. Lock: yes.

**1.2 Lock the files that set limits and risk**
- Passes when: a PR changing `agents.yaml`, `risk.yaml`, the merge rules, the money limit's code (`dispatch.ts`), the checker's rules or `verify-istack` fails until you add the label.
- Proof: a test per file, plus one draft PR on GitHub.
- Risk: high, it judges every change. Waits for: nothing. Reviewer: yes. Lock: yes.

**1.3 Risk from the files really changed**
- Passes when: (a) a PR labelled low that touches a high-risk path is treated as high; (b) the rules are read from `main`, never from the PR; (c) a low-labelled PR touching `merges.ts` or `dispatch.ts` counts as high. Today `risk.yaml` lists only two high-risk paths, so a proposed list (merging, limits, sign-in, secrets, deletion, the checker) goes to you with conflict 10.
- Proof: tests on the merge rule, and one on the packaged app.
- Risk: high, it decides what merges. Waits for: 1.2. Reviewer: yes. Lock: yes.

**1.4 Count a run's full limit before it starts** (built; 10.2 replaces it)
- Passes when: with $0 spent and a $200 limit, ten approved medium tickets start five, not ten. Each can cost up to $37.50.
- Proof: a test that starts ten at once, with the engine's own limit of two raised.
- Risk: high, money and concurrency. Waits for: nothing. Reviewer: yes. Lock: likely.

**1.5 The daily limit switch**
- Passes when: (a) it is on by default, off starts a ticket the limit was holding, on holds the next one, and the choice survives a restart; (b) the amount and "Claude plan" or "real money" show beside it.
- Proof: a window test with pictures.
- Risk: high, it removes a spending limit. Each ticket's own limit stays. Waits for: 1.4. Reviewer: yes. Lock: likely.

**1.6 Give the fixer CI's real error**
- Passes when: after a failed check, the fix brief holds the failing lines, with secrets removed.
- Proof: a test with a saved failing log that contains a fake secret.
- Risk: medium, logs can hold secrets. Waits for: nothing. Reviewer: no. Lock: likely.

---

## Phase 2: running in the cloud
**You can try:** say yes to a sample ticket, watch it run in the cloud, and get its PR with your Mac free.

**2.1 The cloud worker**
- Passes when: (a) an approved ticket runs on GitHub and its PR is opened by the engine's login; (b) work holding a planted secret never reaches GitHub; (c) nothing from the ticket is readable in public and a push from the job is refused, as in 0.1.
- Proof: a test with a pretend GitHub, then one live run.
- Risk: high, sign-in and security. Waits for: 0.1 to 0.3. Reviewer: yes. Lock: yes.

**2.2 Stop and restart**
- Passes when: (a) your stop ends the cloud run; (b) an engine restarted mid-run picks it up again and never starts a second one.
- Proof: tests that kill the engine at each step, plus one live stop.
- Risk: high, concurrency. Waits for: 2.1. Reviewer: yes. Lock: likely.

**2.3 Cloud spending counts**
- Passes when: a finished cloud run's cost is in the ledger and in today's total, and a live one counts at its full limit.
- Proof: a test, plus the ledger row from the live run.
- Risk: high, money. Waits for: 1.4, 2.1. Reviewer: yes. Lock: likely.

**2.4 Cloud by default, Mac when needed**
- Passes when: (a) a ticket goes to the cloud unless its "waits for" line says it needs the Mac; (b) with the Mac full, cloud tickets still start.
- Proof: routing tests.
- Risk: medium. Waits for: 2.1. Reviewer: no. Lock: yes.

**2.5 Show where it's running**
- Passes when: a card shows "cloud" or "Mac", and queued, running or finished, including "waiting for GitHub".
- Proof: a window test with pictures.
- Risk: low. Waits for: 2.1. Reviewer: no. Lock: likely.

**2.6 Claude for every ticket, effort from complexity** (built; 10.1 replaces the effort)
- Passes when: (a) every ticket goes to Claude, with its one-line reason; (b) low, medium and high complexity give low, medium and high effort.
- Proof: routing tests over every label mix.
- Risk: medium. Waits for: nothing. Reviewer: no. Lock: yes.

---

## Phase 3: the first real ticket, worked the pstack way
**You can try:** pick one small, low-risk ticket and take it from yes to merged. You press merge.

**3.1 Ship pstack with iStack** (built; 10.12 replaces it)
- Passes when: (a) an unedited, pinned copy of 0.15.51 and its licence are in the packaged app; (b) a test fails if any copied file changes.
- Proof: a file-by-file comparison and a packaged-app test.
- Risk: medium. Waits for: 0.6. Reviewer: no. Lock: yes (`package.json`).

**3.2 Hand over the fitting playbook** (built; 10.12 replaces it)
- Passes when: (a) a bug ticket's brief holds the bug-fix playbook word for word and only lists the others, and a ticket with no match gets `figure-it-out`; (b) the "in iStack" note on top says the owner does the fix, several versions are optional, and iStack's PR headings win.
- Proof: a test per ticket type.
- Risk: medium, it changes every run. Waits for: 3.1. Reviewer: no. Lock: yes.

**3.3 The working rules**
- Passes when: (a) every brief holds your six rules (since 2026-12-27 only as pstack says them, by your word), "test what a user would notice", and "decide and write down why" for choices that can be undone; (b) the PR names the rules it followed.
- Proof: brief tests, plus the PR from 3.7.
- Risk: low. Waits for: 3.2. Reviewer: no. Lock: yes.

**3.4 The comment-deleting step**
- Passes when: `no-comments` runs before hand-in, and a comment it may not delete is reported, not left waiting for an answer.
- Proof: a real run on a sample change.
- Risk: medium, many engine comments explain safety. Waits for: 3.1. Reviewer: no. Lock: no.

**3.5 "This ticket is wrong" and "I couldn't do this"**
- Passes when: (a) the agent's reason reaches you in its own words; (b) it doesn't count as a failed try and offers no retry; (c) "I couldn't prove this line" holds the merge, reaches you with the reason, and doesn't count as a failed try.
- Proof: a test with a pretend worker that gives each answer.
- Risk: medium. Waits for: nothing. Reviewer: no. Lock: likely.

**3.6 Save work as it goes**
- Passes when: (a) a run that hits its time or money limit, or is stopped, leaves its commits where the next run can start; (b) an agent that goes quiet is shown as stuck.
- Proof: tests for each ending, on the Mac and in the cloud.
- Risk: high, lost work. Waits for: 0.3, 2.1. Reviewer: yes. Lock: likely.

**3.7 Run it** (not built; 10.13 replaces it)
- Passes when: the ticket goes from your yes to merged, with its run, cost and PR on record.
- Proof: the issue, the run, the PR and the ledger row.
- Risk: medium, first live use. Waits for: phase 2, 3.1 to 3.6, your ticket. Reviewer: no. Lock: no.

---

## Phase 4: the call and the ticket
**You can try:** brain-dump on a call, hang up, answer the last question by typing, and see the short ticket.

**4.1 How Alfred talks**
- Passes when: (a) he waits for you to finish, lists the jobs, and skips grilling only for your five kinds; (b) on a big choice he asks your view first, and offers several versions only when it's costly to undo, with the price.
- Proof: a skill test, plus five sample requests run for real.
- Risk: medium. Waits for: your vision yes. Reviewer: no. Lock: yes.

**4.2 The short ticket** (built; 10.3 changes it)
- Passes when: (a) a ticket has only your agreed parts, with scope, decisions and guesses inside "goal and why", and "can't be undone" on the risk line; (b) old tickets still open, and the fresh agent sees your decisions; (c) Alfred still sets the type as a GitHub label, not a section, so a bug ticket still gets the bug-fix playbook; (d) each "what done means" line says which proof to show.
- Proof: tests on one old and one new ticket through filing, brief and check.
- Risk: medium, several parts read this format. Waits for: 1.3. Reviewer: no. Lock: yes.

**4.3 One reader, one yes each**
- Passes when: (a) one fresh reader checks a draft, once; (b) each ticket is said back in a sentence and filed only on its own yes.
- Proof: a skill test and a window test with two drafts.
- Risk: low. Waits for: 4.2. Reviewer: no. Lock: likely.

**4.4 What gets written down**
- Passes when: a sample call's answers, project words, big decisions with reasons and marked guesses can all be found afterwards.
- Proof: one sample call checked line by line.
- Risk: low. Waits for: 4.2. Reviewer: no. Lock: no.

**4.5 Drafts shared by the call and the screen**
- Passes when: (a) a call's drafts and open questions show on screen within seconds, and you can answer by typing; (b) the next call opens where you stopped.
- Proof: a window test, plus one real call.
- Risk: high, two writers on one record. Waits for: 4.2. Reviewer: yes. Lock: likely.

**4.6 A checklist when you type**
- Passes when: typed requests offer tick-all-that-apply, and every tick reaches Alfred.
- Proof: a window test.
- Risk: low. Waits for: nothing. Reviewer: no. Lock: likely.

**4.7 Rough versions**
- Passes when: (a) a rough version Alfred built is attached to its ticket; (b) one still being built, or a measurement still running, finishes after you hang up.
- Proof: one real call, ended midway. I found nothing that says how work behaves after a call ends.
- Risk: medium. Waits for: 4.5. Reviewer: no. Lock: no.

**4.8 Problems become drafts**
- Passes when: (a) a wrong ticket comes back with Alfred's corrected draft; (b) other problems an agent spots become drafts, never filed tickets.
- Proof: tests with a pretend worker.
- Risk: medium. Waits for: 3.5, 4.5. Reviewer: no. Lock: likely.

---

## Phase 5: one agent owns a ticket to the end
**You can try:** a sample ticket fails its check, and the same agent fixes it without asking you again.

**5.1 Resume the same agent** (built with 5.2; the live fix in its proof is still to be done)
- Passes when: (a) a fix run starts from the first run's conversation and branch; (b) its ledger row and today's total hold only what that run spent, since a resumed conversation also contains the first run's cost; (c) the saved conversation can't be read from the public run.
- Proof: a test, plus one live fix that mentions what it tried before.
- Risk: high, saved state and private conversations. Waits for: 0.4, 3.6. Reviewer: yes. Lock: yes.

**5.2 Fixes start by themselves, two tries at most**
- Passes when: (a) a failed check starts a fix with no new yes; (b) after the second failed try it tests the assumption both fixes shared, once, then stops and tells you why. Crashes, clashes and outside failures don't count.
- Proof: a test for each kind of ending. Many existing tests expect a second yes.
- Risk: high, it spends without asking. Waits for: 1.4, 5.1. Reviewer: yes. Lock: yes.

**5.3 Tickets that wait for others**
- Passes when: a ticket starts only once everything it waits for has merged, and two that wait on each other are reported.
- Proof: tests, including one that approves both at once.
- Risk: high, concurrency. Waits for: 4.2. Reviewer: yes. Lock: likely.

**5.4 High risk: plan first**
- Passes when: (a) the agent hands in a plan saying what could break and how it will be proven, and builds nothing; (b) your okay resumes the same agent.
- Proof: a test and a window test.
- Risk: high, a new approval step. Waits for: 5.1. Reviewer: yes. Lock: likely.

**5.5 Questions of taste**
- Passes when: the agent picks its best answer, finishes, and shows the question with its pick; if your answer differs, the same agent resumes. Nothing waits on the answer, which fits both layer 4 and layer 8.
- Proof: a window test with a pretend worker.
- Risk: medium. Waits for: 5.1. Reviewer: no. Lock: likely.

**5.6 Clean up at merge** (in, #164)
- Passes when: (a) the agent's copy is deleted from the Mac once its ticket merges; (b) a copy with unsaved work stays until you answer.
- Proof: tests with clean, uncommitted and unpushed copies.
- Risk: high, it deletes data. Waits for: 5.1. Reviewer: yes. Lock: yes.

---

## Phase 6: a fresh agent runs it, and so can you
**You can try:** open a finished ticket, see how each line was proven, and press "try it".

**6.1 The builder proves it on the real app**
- Passes when: a builder opens the app, uses its change and keeps the evidence before handing in.
- Proof: a live cloud run on a small screen change.
- Risk: high, it opens a worker rule that is closed today. Waits for: 0.5, 2.1. Reviewer: yes. Lock: likely.

**6.2 The fresh agent**
- Passes when: (a) an agent that didn't write the code runs old and new versions side by side and posts PASS, PASS+NOTES or FAIL; (b) the change runs without your logins, and planted instructions in a PR are reported; (c) the old read-only reviewer no longer runs.
- Proof: three sample PRs: good, broken and hostile.
- Risk: high, it replaces the final check. Waits for: 0.5, 1.1. Reviewer: yes. Lock: yes.

**6.3 Only problems a run shows**
- Passes when: (a) a finding without its command and output is dropped; (b) an unproven safety fact is tested by running it.
- Proof: tests on findings with and without evidence.
- Risk: high, it decides what blocks a merge. Waits for: 6.2. Reviewer: yes. Lock: yes.

**6.4 Bugs: show it first**
- Passes when: (a) a bug ticket has the bug recorded on the old version, then the same steps working; (b) if it won't show after being forced, the agent says so and stops.
- Proof: one real bug and one made-up bug.
- Risk: medium. Waits for: 3.5, 6.1. Reviewer: no. Lock: no.

**6.5 Proof for each line**
- Passes when: (a) each "what done means" line shows how it was checked and what came out, as a video, picture, output or number; (b) it's still there after the ticket ships.
- Proof: a window test with pictures.
- Risk: medium, the repo is public, so evidence uses sample data only. Waits for: 6.2. Reviewer: no. Lock: yes.

**6.6 "Try it"**
- Passes when: (a) the button opens that change on sample data and says what to click and what should happen, in the packaged app too; (b) a command-line ticket shows the exact command and expected output.
- Proof: a window test and one packaged-app run.
- Risk: high, it runs an agent's code on your Mac. Waits for: 6.2. Reviewer: yes. Lock: yes.

**6.7 Keep the verification skill current**
- Passes when: a change that breaks a step in `verify-istack` hands in the skill edit as a draft beside it (workers can't edit `.claude/`), the fresh agent checks both, and the edit waits for your label.
- Proof: a sample change that renames a button.
- Risk: low. Waits for: 6.2. Reviewer: no. Lock: yes.

---

## Phase 7: no way around a check
**You can try:** plant a cheating change yourself and watch it get caught.

**7.1 New tests must fail on the old code**
- Passes when: (a) a new test that passes on the old code fails the PR; (b) for clean-up work, the test must fail on a deliberately broken copy instead; (c) a test that fails only because a file is missing is reported separately.
- Proof: sample PRs of each kind on GitHub.
- Risk: high, it judges every change. Waits for: nothing. Reviewer: yes. Lock: yes.

**7.2 Checks the builder never sees**
- Passes when: (a) the fresh agent writes its checks from the ticket before it reads the code; (b) after a FAIL, no check code appears in the PR, the log or the fix brief.
- Proof: a test that searches all three places.
- Risk: high, a leak defeats it. Waits for: 6.2. Reviewer: yes. Lock: likely.

**7.3 Hunt for dodges**
- Passes when: a hand-written answer, test-only behaviour, a hidden error and a skipped test each get a FAIL, and you're told.
- Proof: four planted changes.
- Risk: medium. Waits for: 6.2. Reviewer: no. Lock: likely.

**7.4 Plant a fake pass now and then**
- Passes when: (a) a planted cheat runs through the real check and the result is recorded, with a miss shown to you; (b) it can never merge.
- Proof: one caught and one missed, in a test.
- Risk: high, it puts bad code near the merge path. Waits for: 7.3. Reviewer: yes. Lock: likely.

**7.5 The group**
- Passes when: (a) high-risk and contested tickets get several fresh agents, autopilot or not, and other tickets get one; (b) one proven problem is enough to FAIL, and a missing report isn't a pass; (c) after a small fix one checker looks again, not the whole group.
- Proof: tests on combined results, plus one live high-risk sample.
- Risk: high, it guards the riskiest merges. Waits for: 6.3. Reviewer: yes. Lock: likely.

---

## Phase 8: merging and autopilot
**You can try:** turn autopilot on over sample tickets, and see what it merges and what it leaves for you.

**8.1 Low and medium merge by themselves** (for the PR to `main`, with or without small ones under it)
- Passes when: a low or medium PR merges on the fresh agent's PASS or PASS+NOTES, and a high one waits for you.
- Proof: tests on the merge rule, plus one live low-risk merge.
- Risk: high, it merges without you. Waits for: 1.1, 1.3, 6.2, 8.2, 8.7. Reviewer: yes. Lock: yes.

**8.2 Check against the latest code**
- Passes when: (a) if `main` moved in a way that could affect the change, it's tested again first; otherwise its PASS stands; (b) two that changed the same files merge one at a time.
- Proof: tests with a related move, an unrelated move and a clash.
- Risk: high, concurrency. Waits for: 6.2. Reviewer: yes. Lock: likely.

**8.3 Something breaks after merging**
- Passes when: (a) iStack notices, pauses other merges and prepares the undo; if it is an exact undo of that one merge it goes in once its checks pass, even where it removes that merge's own tests, otherwise it waits and you're told; (b) the ticket goes back to the same agent, even after its copy was cleaned up.
- Proof: a test, plus a planted break on a sample repo.
- Risk: high, it changes `main`. Waits for: 5.1, 8.1. Reviewer: yes. Lock: likely.

**8.4 Loosened and switched-off checks**
- Passes when: (a) a change that loosens a check needs a fresh agent's proof and a second sign-off (decided without you: iStack doesn't guess what is looser, so any changed line of an existing check needs both the fresh agent's pass and your label, after you see the lines); (b) a switched-off check holds the merge until it's back on.
- Proof: a sample PR of each.
- Risk: high, it guards the guards. Waits for: 6.2. Reviewer: yes. Lock: yes.

**8.5 The decision log**
- Passes when: every choice in a run has a row with what, why and evidence, and you can read it from the ticket.
- Proof: one live run, with its log compared to its conversation.
- Risk: low. Waits for: 3.3. Reviewer: no. Lock: no.

**8.6 The autopilot switch**
- Passes when: (a) it turns on only by name or when you say you're going to bed, covers tickets approved by then, shows on screen, and ends when they finish or you turn it off; (b) while on, high-risk plans don't wait, and high-risk work merges after the group's PASS.
- Proof: tests on and off, including a ticket approved later that isn't covered.
- Risk: high, it overrides your approvals. Waits for: 5.4, 7.5, 8.1, 8.2. Reviewer: yes. Lock: likely.

**8.7 What always asks you**
- Passes when: (a) deleting data, deploys, force-pushing a shared branch, messages to other people and changes to existing tests wait for you even on autopilot; (b) the rest of the work is finished and that part is left as a draft.
- Proof: one test per item. The mark comes from the ticket or the finished change, and only you can lower it.
- Risk: high, these can't be undone. Waits for: 4.2. Must land with 8.6. Reviewer: yes. Lock: likely.

---

## Phase 9: the screen, overnight and learning
**You can try:** say you're going to bed, and read one catch-up in the morning.

**9.1 One page, four parts**
- Passes when: every look shows, in order, what needs you, who's working on what, finished work to try, and tickets forming during a call.
- Proof: window tests with pictures of all three looks.
- Risk: medium, it's your taste, so you see pictures first. Waits for: 4.5, 6.6. Reviewer: no. Lock: yes.

**9.2 The catch-up**
- Passes when: (a) it says in plain words what changed, then lists each thing waiting on you with a recommended pick and its risk; (b) you can ask for it as a short video. **Left out:** (b) isn't built; iStack ships pstack's own skill for it, and nothing leads there yet.
- Proof: one from a real night's work, checked against what happened.
- Risk: low. Waits for: 8.5. Reviewer: no. Lock: likely.

**9.3 Overnight**
- Passes when: (a) "I'm going to bed" turns autopilot on from the call and keeps the Mac awake until the work ends; (b) approved tickets keep starting, limits hold, and the catch-up is ready.
- Proof: a short trial with sample tickets, then one real night.
- Risk: high, hours of work with nobody watching. Waits for: phase 8, 9.2. Reviewer: yes. Lock: likely.

**9.4 Corrections become checks**
- Passes when: (a) your first correction is logged, and the second of the same kind becomes a check shown to fail on the real mistake; (b) edits to skills wait as drafts.
- Proof: one real repeated mistake.
- Risk: medium. Waits for: 4.8. Reviewer: no. Lock: likely.

**9.5 Clean up old leftovers when you ask** (in, #164)
- Passes when: pstack's `worktree-cleanup` lists old copies and simulators first, and deletes nothing with unsaved work without your yes.
- Proof: a trial on made-up leftovers.
- Risk: high, it deletes data. Waits for: 3.1. Reviewer: yes. Lock: no.

---

## Phase 10: what changed on 2026-12-24
The decisions are at the top of `istack-plus-pstack.md`. These pieces replace 1.4, 2.6, 3.1, 3.2 and 3.7 and
change 4.2; those stay as built until their replacement is in.
**You can try:** give Alfred one big ticket for your second project, and get one PR to approve.

**10.1 Opus 5.6 at medium effort for every role** (in, #160)
- Passes when: (a) builders, checkers, Alfred and the group all run `claude-opus-5-6` at medium effort, whatever a ticket's labels or its earlier tries; (b) each role's model and effort can be changed in settings and hold for the next run; (c) its price is in `prices.yaml`, from Anthropic's page.
- Proof: a test for each role, and a window test of the settings.
- Risk: medium. Waits for: nothing. Reviewer: no. Lock: yes.

**10.2 The daily limit is the only limit** (in, #185)
- Passes when: (a) no ticket, plan or check has a time or money limit of its own; (b) what running work has spent so far counts as it goes; (c) at the limit, running work is saved and paused, nothing new starts, and it goes on from there when there is room, with no try used; (d) an agent that goes quiet is still noticed; (e) with the limit switched off nothing is paused.
- Not in the cloud yet: a run there can't be saved as it goes until step 4 of 10.4, so it keeps fixed limits and isn't paused.
- Proof: tests with several runs at once on the Mac and in the cloud, a restart while paused, and midnight passing.
- Risk: high, it removes limits. Waits for: 10.1, 10.12 (goes quiet has to see helpers) and the open pieces. Reviewer: yes. Lock: yes.

**10.3 Bigger tickets, with the proof you want** (in, #159)
- Passes when: (a) Alfred files one ticket for each result that could ship by itself, and never splits it into steps; (b) a ticket holds the goal, checks that pass or fail, the proof you want, what you know and real limits, plus risk and "waits for", and nothing on how to build it; (c) he asks what proof you want; (d) old tickets, with size and complexity, still open and run.
- Proof: tests from filing to brief to check on an old and a new ticket, and sample requests run for real.
- Risk: medium, several parts read this format. Waits for: nothing. Reviewer: yes. Lock: yes.

**10.4 One big PR, made of small ones, saved as it goes**
- Passes when: (a) a ticket has its own branch, and small PRs reach it while the run goes on, each only after CI and a verifier that didn't write it; (b) the big PR is the only one that goes to `main`, and the only one the test guard holds; (c) everything pushed is scanned for secrets first, and the agent still holds no login; (d) work is saved every few minutes, and a run that dies goes on from the last save.
- Proof: tests on the Mac and in the cloud with a pretend Claude, killed at each step, and one real run on GitHub.
- Risk: high, it pushes and merges during a run. Waits for: 10.12, #146, #150, #153, #156. Reviewer: yes. Lock: yes. Design, in five steps: `istack-plus-pstack-big-pr.md`.

**10.5 The trivial path**
- Passes when: (a) a change the agent calls trivial skips pstack and merges after CI and the usual checks; (b) iStack refuses that for anything on the high-risk list, any change to an existing test or check, `.github/` and what can't be undone; (c) a refused one goes on as an ordinary ticket, and says why.
- Proof: a test for each refusal, and one real trivial merge.
- Risk: high, it merges without you. Waits for: 8.1, 10.12. Reviewer: yes. Lock: yes.

**10.6 A product question comes to you** (in, #189)
- Passes when: (a) a real product question pauses only that piece, and Alfred asks you; (b) your answer reaches the running work; (c) on autopilot it works as built (5.5).
- Proof: a test with a pretend worker that asks one while two other pieces go on.
- Risk: medium. Waits for: 10.4. Reviewer: yes. Lock: likely.

**10.7 The review page times you** (in, #162)
- Passes when: (a) one page for each ticket shows what was built, how to try it, the proof for each check and the risky parts; (b) the minutes you look at it reach the ledger, and a page left open doesn't count; (c) approvals later fixed or undone are counted and shown.
- Proof: window tests, and ledger tests with a clock.
- Risk: medium. Waits for: nothing. Reviewer: no. Lock: likely.

**10.8 Playwright for every worker**
- Passes when: a worker opens, clicks through and films a sample web app in another repo, on the Mac and in the cloud, and that app can't reach its login.
- Proof: #152's hunt for the login, run on that sample app.
- Risk: high, it runs an app beside a login. Waits for: #152, 10.12. Reviewer: yes. Lock: likely.

**10.9 iStack works on a second repo**
- Passes when: (a) tickets from two repos run at once, each by its own repo's rules, and never mix; (b) a private repo's tickets, code and logs never reach the public one.
- Proof: tests with two pretend repos, and one real private one.
- Risk: high, it could leak private code. Waits for: 10.4. Reviewer: yes. Lock: yes. Design, in five steps: `istack-plus-pstack-second-repo.md`.

**10.10 A seat for an outside reviewer**
- Passes when: with one set, the big PR waits for its verdict; with none, a fresh Claude checks it. Off until you have one.
- Proof: tests with a pretend one that passes, fails and never answers.
- Risk: medium. Waits for: 10.4. Reviewer: no. Lock: likely.

**10.11 Big tickets in the benchmark** (in, #184)
- Passes when: two or three tickets that end in several PRs run and are graded like the rest.
- Proof: a run with a pretend Claude, and the graders shown to fail on wrong work.
- Risk: low. Waits for: 10.4. Reviewer: no. Lock: yes.

**10.12 pstack whole, in every worker** (in, #161 and #166)
- Passes when: (a) every worker starts with pstack's Claude Code build loaded and picks its own playbook; (b) helpers write code, and one that takes over ten minutes isn't cut off; (c) iStack's one page of rules wins; (d) a new pstack is taken only after a fresh agent has read what changed and its smoke test passes, else the last good one stays; no run fetches it.
- Proof: its own, then the usual fresh check here.
- Risk: high, text from outside steers every agent. Waits for: nothing. Reviewer: yes. Lock: yes.

**10.13 The second project** (replaces 3.7)
- Passes when: its first ticket goes from your call to one approved PR in its own private repo.
- Before its first feature, the repo has strict types, lint, tests and the check for repeated code, and CI requires them (row 18 of 2026-12-24).
- Proof: the ticket, the run, the PR and the ledger row.
- Risk: medium, first live use. Waits for: 10.1 to 10.6, 10.8, 10.9, 10.12, and you. Reviewer: no. Lock: no.

**Order:** 10.1, 10.3 and 10.7 now, beside the open pieces. 8.1 once #149 and #153 are in. Then 10.2, 10.4, 10.5, 10.6, 10.8, 10.9, 10.13.
10.10 and 10.11 fit anywhere after 10.4. Old comments (row 17) come later, `engine/src/ledger` first.

---

## Out of scope
- A microphone or call button inside the app, and phone notifications.
- Codex, Devin or any second vendor, and claude.ai sessions started by the engine.
- Moving the engine off your Mac.
- Changing agent picks from results, until about 100 tickets are finished.
- Mathematical checks as a required step. pstack's skill ships, to use where it pays.
- Running several versions of a ticket comes after 2.3, each as its own cloud job. Until then Alfred doesn't
  offer it.

## Assumptions
- Your bedtime go covers building and small amounts of plan usage. It doesn't cover the label, the token or the vision.
- "No daily limit for this build" is about the build. iStack's own $200 limit stays on.
- "Needs the Mac" goes on the "waits for" line, so tickets gain no new section.
- A retry still thinks harder than the first try, as today.
- The daily limit resets at midnight, so one night can use two days' limits.
- Evidence and conversations are kept on your Mac, not in the public repo.

## Slow-down areas
- **Sign-in:** 0.2, 2.1. The token lives in a GitHub environment limited to `main`, never in a plain repo secret.
- **Security:** 0.1, 0.3, 0.5, 1.2, 6.1, 6.2, 6.6, 7.2. The repo is public, and changes are untrusted code.
- **Deleting data:** 3.6, 5.6, 8.7, 9.5.
- **Concurrency:** 1.4, 2.2, 4.5, 5.3, 8.2.
- **Money:** 1.4, 1.5, 2.3, 5.1, 5.2.
- **Merging without you:** 1.1, 1.3, 7.4, 8.1 to 8.6, 9.3.
- **Your taste:** 4.1, 9.1.

## Only you can do these
1. **Say yes to GitHub's machines** in place of claude.ai sessions (conflict 1).
2. **Make the token:** run `claude setup-token` yourself. Don't paste it in chat.
3. **Store it:** in the repo's GitHub settings, make an environment limited to `main` and save the token there.
4. **Add `tests-approved`** to phase 0's cloud file first. GitHub's start button works only once that file is on `main`. Then once per phase, as the last step, because a later change to a locked file removes it.
5. **Approve the vision edits:** the four already in the plan, plus the three in conflict 12, and the line that fixes the ticket's parts (`docs/vision.md`, 24-25). 4.1, 4.2, 5.4, 7.5, 8.1 and 8.6 go against today's vision until you say yes.
6. **Approve the `risk.yaml` edit** (conflict 10).
7. **Pick the first real ticket,** say yes to it, and merge it.
8. **Look at pictures** of the new screen before it lands.
9. **Make one real call** to test hanging up and picking up again.
10. **Leave the Mac plugged in with the lid open** on overnight runs.

## Tonight, without you
- **Can finish:** 0.1, 0.4, 0.6, most of 0.5, and whichever pieces turn out to touch no locked files.
- **Can be built and left ready for your label:** phase 1, and the code for phases 2, 3 and 5 against a pretend Claude.
- **Can't finish:** 0.2, any live cloud run, the first real ticket, and every live proof that depends on them.
- **First thing in the morning:** items 1 to 4 above.

## Not confirmed
- That GitHub keeps the token from other branches. The page I read didn't say so outright; 0.2 tests it.
- That a cancelled cloud run can still hand back its work (0.3).
- That resuming works with the worker's flags (0.4).
- That the app and video work inside an agent's sandbox (0.5).
- That a running job's progress can be read live. The plan needs only queued, running and finished.
- How a call session behaves after you hang up (4.7).
- Your GitHub plan, so the real number of jobs at once.

## Log
- 2026-12-23: Wave one requested as seven cloud sessions, each a PR into `build/pstack`: 1.1 with 1.6;
  1.2 with 7.1; 1.3; 1.4 with 1.5; 3.1 to 3.3; 3.5 with 3.6; 4.1 to 4.3.
- 2026-12-23: Trial 0.4, first look: PASS on one Mac. A worker resumed from its saved conversation file, with
  its history copy gone, and still knew the codeword. All limits held once every flag was passed again. Two
  things for 5.1: Claude's reported cost covers the whole conversation while its money cap counts only the new
  call, so earlier spend must be subtracted and the cap set to what's left; and the saved file holds the
  account's email and home paths, so it must never be public. The gate is still two GitHub jobs.
- 2026-12-23: Trial 0.6: PASS on the Mac. A worker can read a shared folder and not change it, but only with
  `sandbox.filesystem.denyWrite` on it. Without that, a script run with `node` changed the file. Still to run
  on GitHub's Linux machine.
- 2026-12-23: You approved GitHub's machines, the vision edits and the risk rules, and saved the Claude token
  in the `istack-agents` environment, limited to `main` (checked through GitHub's API). Items 1, 2, 3, 5 and 6
  of "Only you can do these" are done. Nothing uses the token until the cloud job's security review passes.
- 2026-12-24: In `build/pstack` so far: playbooks (#118: 3.1 to 3.3), real risk (#120: 1.3), unproven can't merge
  (#121: 1.1, 1.6), Alfred and the short ticket (#123: 4.1 to 4.3), waiting tickets (#125: 5.3), Claude for every
  ticket (#126: 2.6), and the unused "Usual effort" setting removed (#129, decided without you). Draft #130 tests
  them together.
- 2026-12-24: Started: a ticket names the tests it may change (half of 8.7), the comment step and decision log
  (3.4, 8.5), the call's drafts on screen (4.5) and tick-all checklists (4.6).
- 2026-12-24: Known gap from #121: when only the final done check finds something unproven, the PR doesn't merge
  and the reason is kept, but the ticket stays under Working. To fix once 5.1 and 5.2 are in, as they change the
  same files.
- 2026-12-24: The test locks (#119) hold against every trick from two rounds of attack. A third round closes
  added config files that switch checks off, and stops failing honest PRs that only add tests.
- 2026-12-24: In: tick-all checklists (#131: 4.6), "I couldn't do this" (#122: 3.5, 3.6) and the GitHub-machine job
  (#117: 0.1, 0.3), after two security reviews and a read of the last fixes. Its real login is still unused: the
  job that takes it is written but commented out, and needs its own check first.
- 2026-12-24: CI grew past its 15 minutes. #134 shares the window tests between three machines; `check` needs all.
- 2026-12-24: Started: tickets running on GitHub's machines (2.1 to 2.5, behind a setting that is off), the fresh
  agent that runs the change (6.2, 6.3, and the #121 gap), undoing a merge that broke `main` (8.3), and plan
  first with questions of taste (5.4, 5.5).
- 2026-12-24: In: the daily money limit (#124: 1.4, 1.5), the test locks and the new-tests check (#119: 1.2, 7.1)
  and CI on three machines (#134). The "try it" lock (#127: 6.6) passed a second attacker.
- 2026-12-24: Review of 5.1 and 5.2 (#133) found a crash that counts spending twice, a fix that starts on top of
  your own commits and a leaked secret that no longer waits for you; all are being fixed. Decided without you:
  your one yes on a high-risk ticket also covers its next try when the first ended with no pull request.
- 2026-12-24: Built and in review: the decision log with the comment step (#136: 3.4, 8.5) and the call on screen
  (#137: 4.5). Started: problems become drafts (4.8), corrections become checks (9.4), cleaning up copies
  (5.6, 9.5), loosened and switched-off checks (8.4), and the one page with four parts (9.1).
- 2026-12-24: The morning catch-up (#128: 9.2) is in. Reviews of the call on screen (#137) and the decision log
  (#136) found 15 problems, all fixed; a second look and CI's window tests found a few more, being fixed.
- 2026-12-24: In: the decision log with the comment step (#136: 3.4, 8.5), "try it" (#127: 6.6), the call on screen
  (#137: 4.5), one agent per ticket (#133: 5.1, 5.2) and tickets that name the tests they may change (#132: half
  of 8.7). Two attackers found that the fresh agent (#135: 6.2, 6.3) could pass work it never ran; it is being
  fixed, and gets another attack before it lands.
- 2026-12-24: In review or being fixed: cloud running (#138), corrections (#139), agents' problems as drafts
  (#140), undoing a broken merge (8.3), cleaning up (5.6, 9.5), loosened checks (8.4) and the one page (9.1).
- 2026-12-24: Decided without you: a fix of a pull request goes on by itself when all it changes of the existing tests
  are ones you okayed on the ticket; a named test okays only a change to what is in it, never deleting or
  renaming it; a lone correction costs no second yes and no ticket, its row waits until "log this", its second
  of a kind, or ten of them; typing over an agent's draft was cut, since Alfred can change it.
- 2026-12-24: The new-tests check hung on #127 because it broke that change's clean-up code on purpose, which
  then killed GitHub's own runner. Its runs get a process space of their own with 8.4.
- 2026-12-24: In: agents' problems become drafts (#140: 4.8), tickets on GitHub's machines (#138: 2.1 to 2.5, still
  behind a setting that is off, and needing `pnpm cloud-key` from you), corrections become checks (#139: 9.4) and
  the one page with four parts (#144: 9.1). Their reviewers' smaller findings are being fixed in follow-ups.
- 2026-12-24: In review or being fixed: what always asks you (#145: 8.7), plan first and questions of taste (#142: 5.4,
  5.5), undoing a broken merge (#141: 8.3), loosened checks (#143: 8.4), the fresh agent (#135: 6.2, 6.3) and
  clean-up (5.6, 9.5). Started: autopilot with overnight (8.6, 9.3) and the check against the latest code (8.2).
- 2026-12-24: Decided without you: every changed or removed line of an existing check is shown to you before and after
  instead of iStack guessing whether it got looser, and your label is the one sign-off (8.4). Picking another
  answer to a question of taste needs no new plan, whatever the risk. A plan's $3 and 15 minutes are the hard stop.
  A merge that was repaired since is never undone. A clash with what has merged is settled by the ticket's own agent.
- 2026-12-24: Deleting is rename first, then delete, by one shared function (5.6, 9.5, and the fresh agent's rooms).
- 2026-12-24: iStack's tests never removed their temp folders: about 20,700 from this night filled the Mac to 7.3 GB
  free. Removed; a fix that gives each test run one folder, removed at its end, is being built.
- 2026-12-24: In: what always asks you (#145: 8.7). A third attack on the fresh agent (#135): the room held on a Mac, but
  files the old version's run left behind could earn a do-nothing change a pass. Being fixed, with four smaller
  points. Started on top of it: hidden checks (7.2), the hunt for dodges (7.3) and proof for each line (6.5).
- 2026-12-24: A merge is undone only when main has failed on every commit since it (#141), read and right.
- 2026-12-24: Decided without you: text in a change that gives its checker orders is reported and waits for you, instead
  of failing the ticket. One review at a time on the Mac, since each now installs and may build.
- 2026-12-24: Plan first and questions of taste (#142: 5.4, 5.5) go in once CI passes. **To fix before #130 leaves draft:** with
  cloud running on (it is off), a run that falls back to the Mac can build a high-risk fix without a yes, or leave
  a ticket "running" for good; and a fix whose risk GitHub couldn't tell starts without a plan. Seven smaller points
  go with them in a follow-up branch.
- 2026-12-24: In: plan first and questions of taste (#142: 5.4, 5.5). Their fixes, and those of corrections (9.4), what always
  asks (8.7), what Alfred writes down (4.4) and the tests' temp folders, are in #147, in review.
- 2026-12-24: New: a pull request that clashes with newer work is settled by its own agent (#146). Two attackers got half-settled
  files past it and found that an old password-like text on main blocks it; being fixed.
- 2026-12-24: Started: the group for risky tickets (7.5), planted fake passes (7.4) and the verification skill (6.7), the
  real app in an agent's run with the builder's proof and bugs shown first (0.5, 6.1, 6.4), and rough versions
  (4.7). Left to start: 8.1, once 8.2 and the fresh agent are in. 0.2, 3.7 and 0.4's
  second machine need you.
- 2026-12-24: In: what Alfred writes down (4.4), the fixes of #142 that had to come before #130 leaves draft, those of
  corrections and what always asks, and one temp folder per test run (#147). 40 of 63 pieces are in.
- 2026-12-24: The fresh agent's fourth look (#135) found one more false pass: both versions shared the folder a check runs
  in. Being fixed. The redesign of loosened and switched-off checks (#143) is with two attackers.
- 2026-12-24: The second attack on loosened checks (#143): no changed line of an existing check got past. One way round is
  left (a code file that is a link to a text file that silences a check), and the page tells too little in some
  cases. Being fixed. #141 (undoing a broken merge) goes in next, before anything else.
- 2026-12-24: In: the fresh agent (#135: 6.2, 6.3), undoing a broken merge (#141: 8.3) and the main page's follow-up
  (#148). 43 of 63 pieces are in.
- 2026-12-24: Attacked and held back, each with one or two blockers now being fixed: hidden checks, the hunt for dodges and
  proof per line (#149: a hidden error whose command ends normally was dropped), the group (#150: a small fix to a
  risky file got one checker), planted fake passes and skill edits (#151: an edit could give the skill more
  rights) and the real app in an agent's run (#152: its app could have the engine move and delete a folder of yours).
- 2026-12-24: The real app in an agent's run works on a Mac: opened out of sight, used, recorded, and a made-up login
  not found (#152, `test-support/shown/mac-proof.ts`).
- 2026-12-24: Built, being joined with the main page: the check against the latest code (8.2) and rough versions (4.7).
- 2026-12-24: The test workers that died in CI without a word (SIGABRT): the likely cause is `lsof` on Linux, which the
  engine ran after each run and which can abort other Node programs. A lookup without it is being proven.
- 2026-12-24: In: rough versions and measurements during a call (#154: 4.7) and the fix for the crashing test workers
  (#155). It was `lsof`: a busy Node program aborted in 30 of 30 runs while it was looked at that way, and in none with the
  new look-up. 44 of 63 pieces are in.
- 2026-12-24: Built and attacked: autopilot and overnight (#156: 8.6, 9.3). A double click on "Turn autopilot off" turned it on
  again, and "good night" at the end of a call counted as a yes. Being fixed. Any merge by itself now waits when the
  newest commit is yours, and all of `.github/` waits.
- 2026-12-24: The check against the latest code (#153: 8.2) called too much harmless. The rule is being turned round: harmless
  only when that is shown, else checked again.
- 2026-12-24: The app an agent opens could read other programs' environments on a Mac, logins in them included (#152). One rule
  in the lock closes it, for tried pull requests as well. Being fixed.
- 2026-12-24: In: planted changes that test the final check, and the verification skill kept up to date (#151: 7.4, 6.7).
  46 of 63 pieces are in.
- 2026-12-24: The clean-up (5.6, 9.5) needs another round: work in a run's copy could go without a question when an engine had
  died and the copy's git settings were changed. The group (#150) too: high risk held everywhere, but a disputed
  ticket could still get one checker.
- 2026-12-24: Loosened and switched-off checks (#143: 8.4) and hidden checks (#149: 7.2, 7.3, 6.5) came back with every point
  done, and are being joined and attacked again. The files that decide what a merge waits for now count as high risk.
- 2026-12-24: Four new tests that would have passed without their change now first see what they say goes away (two in
  `app/test/planted.test.ts`, one each in `report-taste` and `alfred-checklist`).
- 2026-12-24: The combined branch's unit tests failed once in CI: a planted-check test counted a temp folder another test file
  made at that moment. It now looks in a folder of its own, and still fails when iStack leaves one behind.
- 2026-12-24: The check against the latest code (#153: 8.2): deciding what is harmless was broken three times and saved none of 162
  checks, so it goes (decided without you). Anything new on `main` means the change is checked again, one pull request at a
  time. It costs about one more check for each finished change.
- 2026-12-24: The real app in an agent's run (#152) holds on a Mac with the lock's new rule. Grading's sandbox had the same gap: the
  kernel gives a program's environment when either of two rules allows it. Both now share one list.
- 2026-12-24: The real-app proof (#152) had failed on GitHub all day over its own set-up (Electron wasn't there yet on the Mac; the
  cloud job was given a commit its clone can't have), and I had missed it as it isn't a required check. Fixed.
- 2026-12-24: You had me take in seventeen decisions made in another chat. They became phase 10: eleven new pieces, and two that
  replace 3.7 and 8.1, so 74 in all. 10.1, 10.3 and 10.7 start now.
- 2026-12-24: #152 is in (0.5, 6.1, 6.4): builders use their change in the real app, filmed, and the app gets no login. Proven on
  this Mac and on GitHub's Linux and Mac machines.
- 2026-12-24: row 8 was changed at 15:13, just after I had read it. Low and medium risk do merge by themselves once
  proven, so 8.1 is back and 10.5 is only the trivial path: 75 pieces in all.
- 2026-12-24: 10.4 and 10.9 are designed. My choices, until you say otherwise: the last stretch of a ticket may go
  straight into the big PR, which gets the harder checks; a ticket's two failed tries start again once a small PR has
  landed; and new packages get installed inside the sandbox, as the second project starts with them.
- 2026-12-24: Checking pstack in every worker (#157: 10.12) showed that a planning run couldn't write its plan with the Claude Code
  we pin, so a high-risk ticket would have come back without one. No test saw it, as the pretend Claude writes whatever it likes.
  Fixed (#158), with a check on the real Claude Code that GitHub's Macs run too. #157 itself has no blocker; eleven points went back.
- 2026-12-24: #143 is in (8.4): any change to a test or to what checks code waits for your label and shows each changed line, and
  nothing merges by itself while a required check is switched off. 48 of 75 pieces are in.
- 2026-12-24: The group (#150: 7.5) came back from its third check with close variants still open: disputes could go round without end,
  and a one-line commit got a disputed finding past with one checker. So its rules get simpler (decided without you): a dispute is a
  file the agent hands in, not a line looked for in text; the group settles one dispute, and a dispute with the group goes to you; one
  checker after a small fix only when nothing else happened in between.
- 2026-12-24: #158 is in: a planning run and a last look can write their answer with Claude Code 2.1.347. The whole of pstack in every
  worker (10.12, built in the user's other chat) moved from #157 to #161, the same files under his name. All eleven points of its check
  are answered: planning runs work by pstack too, "unattended" alone no longer sends a ticket to figure-it-out, a trivial change says so
  in its pull request and is never one to what the code decides, allows or deletes, the brief is sent once, and no hook runs.
- 2026-12-24: Built and up: bigger tickets (10.3, #159) and Opus 5.6 for every role (10.1, #160). The plan for the daily limit as the
  only limit (10.2) is approved: spend is read from the saved files, as the live count misses most of what agents write; a run at the
  limit is saved, paused and goes on; a run that is quiet twice counts as a failed try only if nothing was saved in between.
- 2026-12-24: #149 is in: checks the builder never sees (6.5), the hunt for dodges (7.2) and proof for each line (7.3). 51 of 75.
- 2026-12-24: The check against the newest code (8.2, #153) came back from its check: something that landed on `main` and was then taken
  back left a pass standing that was made with it in place. The rule gets simpler again: a pass stands only when nothing at all landed
  since, read from one answer of GitHub's.
- 2026-12-24: Bigger tickets (10.3, #159) came back too: a round that only adds missing proof may now hand in without a new commit, and
  iStack itself checks that a file named as proof was kept. The review page (10.7) is built and joins #149 first.
- 2026-12-24: #161 is in: every worker runs on the whole of pstack, and its helpers write code (10.12). 52 of 75. Its two runs on the newest
  macOS never got a machine; the same ones passed on the version before.
- 2026-12-24: The review page (10.7) is up as #162. Playwright for every worker (10.8) starts: the two pieces it waited for are in.
- 2026-12-24: The plan for Playwright in every worker (10.8) is approved: iStack brings Playwright and a small browser, starts the repo's own
  app behind #152's lock, and films it. My changes: a worker may write a real Playwright script, run behind that same lock; a missing
  browser never fails a run, its proof is inconclusive then. It found that on a Mac the fresh agent can't open any app today, and fixes
  that. "Try it" for a web app follows as a second pull request of 10.8.
- 2026-12-24: The clean-up (5.6, 9.5) is with two fresh checkers. The newest pstack (the last part of 10.12) is built in the other
  session as #163: iStack looks once a day, a fresh agent reads what changed, a clean one is used from the next run, an odd one waits
  for the user. It gets its own fresh check.
- 2026-12-24: The review page (#162) went back for one thing its tests found: in the Arcade look, why a ticket waits was out of sight. That
  line now comes first on the page.
- 2026-12-24: Opus 5.6 at medium effort for every role is in (10.1, #160): 53 of 75. The Mac jobs never got a machine; the rest passed.
- 2026-12-24: The clean-up is up as #164. The first of its two fresh checkers found a blocker: what somebody put inside a copy's `.git`
  folder by hand went unasked. New rule for it: a copy goes unasked only when everything in it was read and recognised. Bigger tickets
  (#159) came back with all eleven points fixed and are being joined.
- 2026-12-24: The review page is in (10.7, #162): 54 of 75. CI's unit tests are shared over three machines (#165), as one machine took up to 15
  minutes and was cut off there; the same tests run. The clean-up's second checker found no way to delete outside the
  folder, but tests that can't pass on a Mac and a guard without a test. GitHub's run lost a copy with an open question once; its session
  finds out how before anything else.
- 2026-12-24: The newest pstack (#163) was checked and goes back: a version could be used though its reader never saw one of its lines, one
  fetch that was cut off ended all updates, and the limits missed names in another case. Decided: allow a list of files instead of forbidding
  names, and the catch-up says when a clean version came in, with one button to go back.
- 2026-12-24: Bigger tickets are in (10.3, #159): 55 of 75. GitHub called its branch clashing although git merged it cleanly: with two merge bases
  GitHub takes one, so a branch that was joined in both directions needs one more join. The check against the newest code (#153) had its
  last fresh check: the design held, ten small points. Decided there: a pass stands only when `main` has nothing at all that the change
  lacks, so an empty commit costs one more check.
- 2026-12-24: The newest pstack is in (#166, in place of #163, the same files under his name): the last part of 10.12. Counted again, piece by
  piece: 57 of 75 are in. The count was two too low since #152 and #143 (0.5, 6.1, 6.4 and 8.4 are four pieces, not two), and 10.12 was counted
  with #161. Being built or checked: 5.6, 7.5, 8.2, 8.6, 9.3, 9.5, 10.8. Not started: 8.1, 10.2, 10.4, 10.5, 10.6, 10.9, 10.10, 10.11, 10.13.
  Waiting for the user: 0.2, and 0.4's second machine. The group (#150) came back with its four simpler rules and is with one fresh checker.
- 2026-12-24: Playwright for every worker (10.8) is up as #167, with one fresh checker on it. The group (#150): all nine old points are fixed; its last
  check found that a second dispute could skip the user when the engine died right after a push. Going by the store fixes it. Decided there: an
  agent's dispute goes on the pull request as a comment, so iStack never writes over the user's description for it.
- 2026-12-24: The check against the newest code is in (8.2, #153): 58 of 75. Its twelve failing window tests came from a sample ticket that waited
  until 2099, which the new rule takes for a wrong clock. 8.1 starts in the session of #149: the rule is mostly there, so it proves it end to
  end and builds only what is missing. The browser (#167) passed its fresh check: no way to a login or a faked proof. Three small things are
  left there, one of them a message that depended on which of two programs was faster.
- 2026-12-24: Playwright for every worker is in (10.8, #167): 59 of 75. "Try it" for web apps follows as its second pull request. The one test
  that failed on macOS 26 was a race in the tool. GitHub had no free Mac for the last run, so the start-up code ran on this Mac instead,
  old against new, 24 tries each where something is left running: the old one gave the short message 13 times, the new one never. The rest of the web tests ran on both Macs before
  that fix. 8.1 is up as #168 with one fresh checker on it. Most of the rule was there; it closes two gaps: with two risk labels the first
  counted, and a skipped `check` job counted as passed. To decide with 10.4: a button for the one yes a high-risk ticket needs, as
  today that yes is merging it on GitHub.
- 2026-12-24: The group of checkers is in (7.5, #150): 60 of 75. When its checkers can't open the app, as while another run has its port, they
  try again, and never fail the change for it. #167 has passed on macOS 26 since. The window tests now need five machines: with three, two
  runs in which every test had passed were cut off at 15 minutes. That goes in with #146, which joins once more.
  The clean-up (#164): 17 of 18 old points are fixed, one is partly; its check found two ways left to lose a file unasked, by a folder's name alone
  (`build/.env`, new files under a tracked `node_modules`). Decided there: a commit that was only reworded or rebased, and a helper's clean
  work tree, aren't asked about. 8.1 (#168): its check found that a change checked as low and raised later could merge unproven; it is checked
  again as what it is now. "Try it" for web apps is up as #169: its check found that a version could pick the looser lock by calling itself
  iStack; what a repo is, is now asked of its default branch. 10.4 has started with its first step, going on from the save.
- 2026-12-24: The trivial path (10.5) has started, and its first version is read: the agent says why a change is trivial, iStack answers from
  the files really changed before anything is pushed, and refuses once per ticket. It is proven with real engine runs once #168 is in, then
  gets one fresh check. Going on from the save (10.4, first step) is read too, with nothing to redo: a killed run's successor starts where the
  work began, with the packages of that commit. #168 now checks a change again as the risk it has now, once for each commit and risk. #146 has
  joined the group: a settled clash is never a small fix, and a run that settles one has nothing to dispute. Both are with a fresh checker for
  just that. "Try it" for web apps (#169) has its four points fixed and waits for GitHub's tests. Found on the way, in code that is in: another
  repo's run could add a proof tool of its own and get the looser lock, as the clone was asked and not the default branch. Being fixed.
- 2026-12-24: Row 18, from the other chat: what must stay true belongs in the code itself. Its first part is up as #170: a mistake made twice is stopped by
  the first that works of the code's own shape, types, a lint rule or a hook, and a test, with words last, and every worker is told the same
  order. It is read, and right. The second part, a mistake that the final check finds on two tickets, is being built there. A new repo that
  starts strict goes with 10.13. The fix for the proof tool's lock is read too, and opens once #169 is in.
- 2026-12-25: Agents settling their own clashes is in (#146). It belongs to 8.2, which was counted already, so still 60 of 75. Its last check found nothing
  that gets past the group; three small notes come as a follow-up. #168's last check found no way to merge what should have waited, but wrong
  words (a change its files make medium was called high, and got the whole group) and checks paid for twice: fixed there with the join. After it, on its own: the
  group is told the ticket's label and not what the files make of it, so for a high change nobody is asked what makes it safe.
  "Try it" for web apps (#169) waits, though the required checks pass: a real Vite app didn't open on GitHub's macOS 26, where it had been tried once before and did.
  On the user's Mac, also macOS 26, it opened 225 of 225 times behind the same lock, with Vite's packages there already. The test didn't print why; it does now. By itself it
  opened 25 of 25 times on GitHub too, and its whole file 12 of 12. The cause was found by reading Vite: it opens its port for a moment to see whether it is
  free, closes it, and only then serves, and iStack took that moment for the app. A port now has to answer twice (#169); a test does the same as Vite and
  failed with the same words before.
  GitHub's tests also caught that the checker of a planted mistake wasn't told the names of earlier ones, by which it could tell the two apart (#173): fixed.
  The three small notes of #146 are up as #174.
  Going on from the save (10.4, first step) is up as #172, and row 18's two parts, joined under one name, as #173 in place of #170 and #171. Each has one
  fresh checker. The daily limit as the only limit (10.2) starts on top of #172. The trivial path (10.5) is read again and waits for #168.
- 2026-12-25: Low and medium risk merge by themselves (8.1, #168): 61 of 75. A low label over medium files is checked as medium from the start. Two small ones
  follow: the group is told when a change's files make it high risk (#175), and tests of rules that held before (#176). #174 is in too.
  #173's check found a finding's file name and invisible characters reaching the public ticket, and a naming rule that could have made a checker call a dodge
  something iStack doesn't know as one: both fixed, with a test for each rule that had none. #172's check found work lost when the last save fails, when two
  engines take over one run, and when a run that did nothing yet saves over a fuller save: with its builder, before 10.2 goes on.
  10.4's second step (small PRs into a ticket's branch) starts on top of #172, and 10.9 (a second repo) in two parts at once: each repo by its own
  rules, and two repos that never mix. Not started: 10.6, 10.10, 10.11, 10.13.
- 2026-12-25, later: #175 and #176 are in; still 61 of 75. The trivial path (10.5) is up as #177. Its fresh check found no way past a check or the
  high-risk list; five small points go back: a picture was always refused, a fix run that pushed nothing counted as trivial, eight rules had no test.
  A window test that failed now and then (`why-merged`) held up #164, #169 and #173: the check of contrast measured pages that still moved. #178 has it
  measure only one that kept still, which showed that its own style moved scrolled lists: #164's fix for that goes in with it.
  Autopilot (#156) is joined with the newest merge rules and has its last fresh check. 10.4's second step is pushed and still being tested.
- 2026-12-25, night: Autopilot (#156) is in, and with it 9.3 and 8.6: 63 of 75. Its last check found five small points, all on the safe side; they follow
  on a branch of their own. Going on from the save (#172) answers all eleven points and waits for CI; the trivial path (#177) is joined on top of it, and
  two repos that never mix (#179) on top of that, so each join is made once. In #177 a refused change now goes on from its own saved work.
  #179 was tried on a real Mac with the real Claude Code and a pretend API, which no test on Linux could stand in for: once there was a second repo, a
  run couldn't reach its own temp folder, as a Mac's `/tmp` is a link and the link was shut too. Fixed, with a test; its fresh check is under way.
  The clean-up's (#164) last check found one way to lose work: commits an agent took back and gave up went unasked once any other commit on GitHub
  had the same files. That and an amended commit that had dropped a file go back to its builder.
- 2026-12-25, towards morning: Going on from the save (#172), the steadier contrast check (#178) and autopilot's five points (#180) are in; still 63 of 75, as
  10.4 has more steps. Autopilot now stays on while any work is left, and ends when only the user is. #178 was needed at once: the same window test failed on
  #177 and #180 with another text each time, measured while the page still faded in.
  Two repos that never mix (#179): its fresh check found ten points, all fixed, with a test each that was seen to fail. The one that mattered: work that named
  the other repo was refused, saved with the name in it, and so refused again for good. Now a save leaves out what names it.
  Why `bench-container` failed once is found, and it was no shaky test (#181): the end of one benchmark run killed the other's Claude, which looks for an
  instant into every folder it is told to stay out of, and the harness took that for the agent's own failure. Checks and other runs could be hit the same way.
  Benchmark results from before may hold such failures.
  Started: the product question that waits for the user (10.6), the outside reviewer's seat (10.10), and big tickets in the benchmark (10.11). Not started: 10.13.
- 2026-12-25, 03:35: The trivial path (10.5, #177) is in: 64 of 75. Row 18's two parts are in as #173, which closes #170 and #171. The clean-up (#164) has its last
  check's points fixed: work an agent took back, and a file an amend took out, are asked about before their copy goes; it waits for GitHub's tests, as do
  #169, #179 and #181.
- 2026-12-25, 03:40: 10.9's first part, each repo by its own rules, is ready as #182 and gets its fresh check. 10.4's second step joins what came in since.
- 2026-12-25, 04:15: #181 is in: a run's end no longer kills another run's Claude. #182's check held on ratings, the guard, its token and iStack's own rules, and
  found two ways to hide a skipped test in a page file; its session fixes those and five smaller points. #169's red window test had a real cause: after a start,
  tickets missing from GitHub's list were asked about one after another, and new ones showed only then; six at a time now. #164 has two red tests, with its session.
  #179 clashed on GitHub only and is joined. 10.2 (the daily limit as the only one) and 10.10 (the outside reviewer's seat) are pushed and end their last runs.
- 2026-12-25, 04:30: #179 (two repos that never mix) and #169 ("Try it" for web apps) are in. The lock for a repo's own proof tool, which waited for #169, is up.
  10.4's second step is joined, read and with a fresh checker, and so is the outside reviewer's seat (10.10). The daily limit as the only limit (10.2) is read
  and joins #179 before its check: at the limit every run on the Mac is saved, paused and goes on by itself with no try used; a run in the cloud keeps fixed
  limits until 10.4's fourth step. Started: 10.9's third part, iStack at work on two repos at once.
- 2026-12-25, 04:55: #183 is in: the tool that proves a repo's work runs behind the lock its default branch asks for, not the one an agent's copy asks for. Its Mac
  lock job got no machine on GitHub, so those 81 tests ran on the user's Mac. #164's red tests showed a real bug: the clean-up would never have deleted the
  benchmark's temp folders; fixed, with GitHub's tests. #184, big tickets in the benchmark (10.11), passed its first runs in real containers. #182's seven points
  are fixed. The daily limit as the only limit (10.2) is up as #185 with a fresh checker. The outside reviewer's seat (10.10) was held back by its check: a review
  that only left comments counted as a yes, though that is where such services put findings; from now only an approval counts. Found on the way: the secret scan
  refuses any run that edits `docs/architecture.md`, as that file names a kind of key; it gets its own small fix.
- 2026-12-25, 05:20: 67 of 75. #184 (10.11, big tickets in the benchmark) and #164 (5.6 and 9.5, leftovers are cleaned up, and what may be someone's work is asked
  about first) are in. The secret scan's false alarm is fixed on its branch and gets the same fix for a pull request's diff before its fresh check. #185 (10.2) has
  two red tests with its session: one names a budget that is gone, the other is a window that didn't close; it also joins the clean-up, which must leave a paused
  run's copy alone. The outside reviewer's seat (10.10) is being fixed after its check.
- 2026-12-25, 05:30: #182 (10.9's first part: each repo judged by its own rules) is in. The fresh check of 10.4's second step found no way past a rule, no second pull
  request and no lost work of the user's, but four things to fix first: a closed big pull request taken for a run's own, which drops its saved work; the limit of
  ten runs per yes missed when the big one can't be opened; a finished cloud run lost when the branch moved during a restart; and a test that can't pass on a Mac.
  All ten of its points are with its session, which also joins the clean-up.
- 2026-12-25, 05:33: the fresh check of 10.2 (#185) found the pause itself sound: an engine killed at five moments of it lost no work and used no try. To fix first: a
  price list or settings file that can't be read left runs going with no limit at all, paused work didn't go before work that never began, the ticket said nothing
  was lost when a file had been left out of the save, and one new test couldn't fail. All twelve points are with its session, with the join of #164 and #182.
- 2026-12-25, 05:45: 10.6 (product questions) is on `claude/jolly-edison-0h39mm` and its fresh check runs. Its session found that the clean-up (#164) would delete
  small pull requests' work that hasn't landed yet, once both are in: `inMirror` in `traces.ts` takes `refs/istack/pieces/` for leftovers. 10.4's second step fixes
  that in its join, with tests that look while a part waits.
- 2026-12-25, 06:11: #186 (the secret scan's false alarm, before a push and on the pull request) and #187 (10.4's second step, small pull requests) are open as drafts. All
  ten findings on #187 are fixed and read, with the clean-up joined; its session looks at that join once more. A fresh agent tries to get a made-up secret past #186.
- 2026-12-25, 06:25: the fresh check of 10.6 found that an agent's question could hide the user's answer from the checkers with an HTML comment, or put another answer
  under it. The same trick hides the whole ticket from the checker of a small pull request (#187); its own check had missed that. Both get one helper for it. Eight
  more points on 10.6 are with its session: a run could end with nothing done by asking, a late answer counted as heard, and a double click could answer twice.
- 2026-12-25, 06:45: the fresh check of #186 got a made-up token past the scan: in a file that already shows an auth line with a variable in quotes, a real value in its
  place compared as unchanged. Its session closes that, and makes the scan look at each commit's files once (it took 28 s at 58 commits). #188 (10.10, the outside
  reviewer's seat) is open with its eight findings fixed; #187 waits for the fix of the hidden ticket.
- 2026-12-25, 06:45: 10.13 has begun with what needs nothing from the user: the strict first commit of a new web app repo (row 18 b), on the carrier branch
  `claude/bold-rubin-xrocij`, which is never merged here. Vite, React and an empty page; storage, login and a server are for its first ticket.
- 2026-12-25, 06:57: #188 is in (5117d0ba): the outside reviewer's seat, off until the user names one. That makes 68 of 75. The strict first commit of a new web app repo
  is ready on `claude/bold-rubin-xrocij` (acd2ced3, folder `new-repo/`), read by me; its own session ran it from nothing. It still needs the iStack commit it trusts,
  set after #130, and the user's yes to its risk rules and to `as` being an error everywhere. Being built or checked: 10.2, 10.4, 10.6, 10.9, 10.13.
- 2026-12-25, 07:20: #187 (10.4 step 2) was pushed once more (d5ff3b26): an agent's words for a part can't hide the ticket from its checker any more, and only the big pull
  request waits for an outside reviewer. Read by me, 114 of its tests pass on this Mac; GitHub's are running. 10.6 has its nine findings fixed (ce39f770), read by me, 66
  tests pass here; it opens once #187 is in and it has joined that and #188.
- 2026-12-25, 07:21: 10.4 step 5 (a part that adds a package is checked with its packages, inside the sandbox) has begun, before step 3: that one changes the run loop
  that #185 and 10.6 are changing now, and 10.13 needs step 5 first.
- 2026-12-25, 07:36: 10.4 step 2 (#187) failed one job on GitHub: a test in `pstack-newest` that makes about 100 git calls ran past Vitest's 5 seconds. It does
  less now and names its own limit, as other tests that run real git do (79a46ddf). Several more come to 4.5 s or more there; one that goes over is mended the same way.
- 2026-12-25, 07:36: 10.2's fixes (331e9567) read: right. The window that once didn't close wasn't found again in 74 closes; the engine no longer waits for ever for
  a request without an answer, and a slow close says what it waits for. 10.2 and 10.6 each join #187's branch now, before it is merged.
- 2026-12-25, 07:36: the secret scan's fix (1a048f93, #186) read and tried with 16 made-up npm tokens: 15 are refused, 13 of them passed before. One that begins with
  `${` was never seen by the pattern, and stays so.
- 2026-12-25, 07:40: #186 (the secret scan's false alarm) is in (e511fd90), so work on `docs/architecture.md` goes through again. Joined into #187 (5d538fb8), whose
  second look before a push still compared with nothing: a part that changed a file naming another repo on GitHub already was refused. Mended, with a test seen to fail first.
- 2026-12-25, 08:09: #187's next run (5d538fb8) failed one window test, by a real fault from #188: in the settings, a part that loaded a moment late took another part's place on
  the page, so what was typed in the outside reviewer's field was lost. Each part has a key now (57e1925b), shown on the window's own drawing code in all three looks.
- 2026-12-25, 08:09: #185's run (331e9567) was cut off at 15 minutes in `units (1)` with nothing failed. Three machines for the unit tests came to 11 to 13 minutes each
  before it; there are five now (a1df8ff0, on #187's branch). `clash.test.ts` alone takes 6 to 8 minutes there: worth splitting if it grows.
- 2026-12-25, 08:10: 10.4 step 5 (a part's new packages, installed only inside the sandbox) is built in its session, on top of #187; not pushed or checked by a fresh agent yet,
  and not tried on a Mac. The benchmark's registry lock is shared for it, since "Try it" leaves the network open. The big pull request gets the same: one that changed packages
  always waited for the user before. Known: a hostile package can use 10 minutes and 12 GB, send the code to the registry's host, and lie to a small part's tests.
- 2026-12-25, 08:14: 10.6 (product questions) is joined with #187 (7e68a21b) and open as the draft #189. Added in the join: a whole handed in while its question is still open is checked
  but doesn't merge by itself; the user merges it to keep the agent's answer, or picks another ("Let it decide" and autopilot hold nothing). That is decided in `taste.ts` and
  `question-rows.ts`, which aren't in the guard's list or `risk.yaml`: the user's call. #185 joins it next, as it is ready second.
- 2026-12-25, 08:21: #187's run at a1df8ff0 passed all five unit parts (none cut off) and four of five window parts. The fifth: `alfred-flow.spec.ts` measured the bar once right after a
  click, though it grows a moment later on purpose (nothing may move under a held press). The two checks that did so wait for it now; the window is unchanged.
- 2026-12-25, 08:23: #185's join of #187 (437ae1cc, pushed as 3462a20e) read: a small pull request's check has no budget of its own, counts as it goes, waits for room, and is redone after a
  stop at the limit with no try used; two days in a row make it the user's; what passed lands at the limit too; a paused run's parts go on, and its pause is no round. #189 joins next.
- 2026-12-25, 08:29: the bar's test race is confirmed on a real window in the cloud: with the page's timers 300 ms late the old test fails as on GitHub in all three looks, the new one passes,
  and it still fails when the bar never grows. Found with it: a late release of one press can end the next one while it is held, and the bar moves under it; being fixed on its own.
- 2026-12-25, 09:06: 10.6 (product questions) is in with #189 (2b6419cd): 69 of 75. It was built on #187, so 10.4's second step (small pull requests) went in with it, and #187 is closed; 10.4
  stays open, with steps 3, 4 and 5 to come. #187's own last run had failed on time limits alone: three tests and a hook that run a real engine and real git went over Vitest's own 5 and 10 seconds, though
  the same code passed in #189's run. #190 gives the unit tests one limit of 30 seconds, and brings #187's last test fix and the held press that a late release ended. #189's "New tests" was red for one
  file it couldn't judge (`ci/test/small-pr.test.ts`), and its Mac job never got a machine. #185's join of product questions (55c3c4f4) is read, with nothing to redo: a pause keeps open questions, an
  answer starts nothing over the limit, and the two waits are told apart. Step 5 (new packages in a part) may push now.
- 2026-12-25, 09:26: #190 (the unit tests' time limit, the held press) is in (b57a7a87); its "New tests" was red for one test that pins what didn't change. 10.4's step 5, new packages in a part, is up as
  the draft #191: what an agent's part brings is installed behind a lock that reaches only the package registry, and only `node_modules` folders come out. Read by me, and its lock tests pass on this Mac
  behind the real lock, a hard link to a file outside included. Three of its tests failed on a Mac for the test's own sake (there every install has a lock, so none could say it ran outside one) and
  tell by another mark now. The lock's files are protected and high risk now too. One fresh check of it runs. #185 (10.2) holds all of this but #191, has its text, and waits for GitHub; whichever of
  the two is second joins the other, as a check's budget, which #191 measures an install by, is gone in #185.
- 2026-12-25, 09:38: 10.2 (the daily limit is the only limit) is in with #185 (9a40de69): 70 of 75. `check` passed at 5d3c689a; its macos-15 job never got a machine and "New tests" was still running.
  GitHub couldn't make the merge itself (two merge bases), so this log was joined once more; nothing but this file differs from what was tested. Its join with #191 is made on this Mac (6f2a0c5f, 124
  related tests pass): a check has no budget of its own any more, so an install in one has its ten minutes. It is pushed once the fresh check of #191 has answered. Left: 10.4, 10.9, 10.13.
- 2026-12-25, 09:58: the fresh check of #191 (new packages in a part) said "fix first", with two faults, both shown on this Mac. An install could lock its copy of the code (a flag, an access list,
  no rights), and then the real code was deleted and the run went on over the copy. And a program it left behind could hold its output open, so that the install never ended. Both are fixed in d43cc151, with ten new
  test cases, all seen failing first; a locked `node_modules` had the same cause. The sandbox itself held. No second check: the fixes are small, and proven behind this Mac's real lock. The same push joins the
  daily limit (#185). `delete.ts` stays as it was, as its tests pin what it does. Started: 10.4 step 3 (small pull requests that land while a Mac run works), in the daily limit's session.
- 2026-12-25, 10:37: #191 is in (51fdffc4): 10.4 step 5, a part that brings a package. `check` passed at d43cc151. "New tests" is red for the one test it skips there (a real package from the registry, which ran in both
  `container` jobs, green); three Mac jobs never got a machine and `mac-lock` is asked for again. 10.4 stays open for steps 3 and 4, so still 70 of 75. Step 3 (small pull requests that land while a Mac run works) is
  pushed at 98f9c059, its session on its last test run. 10.9 part 3 (both repos at once) is pushed at 53cd2aea, read by me, with its one fresh check running.
- 2026-12-25, 10:40: the fresh check of 10.9 part 3 (both repos at once, 53cd2aea) says fix first: the second repo's review minutes land on iStack's own ledger row, for good. Also: Alfred's scripts never name the
  repo on a call about the second one, a repo GitHub refuses mid-run loses tries, a planted check runs beside the other repo's real one, and "merge by itself" off misses a repo with no set yet; five small ones. All
  ten went to its session, each with a test. Kept apart, one daily limit, off and on, and privacy held. Decided: a planted check waits for every repo's work, as this Mac has 8 GB. 10.4 step 4 (the same from a
  running cloud job) started, with a trial of the upload on GitHub before any engine code.
- 2026-12-25, 11:15: `mac-lock (macos-15)`, asked for again after #191, found a real fault: when a run's code can't be put back after an install and the clean-up fails too, the clean-up's error took the place of the one
  that keeps the run from starting. Fixed in #192, with a test that fails on this Mac too. 10.9 part 3 is up as #193: its ten findings fixed by its session; reading the fixes I found one more (a refusal that names a file
  like `timeout.yml` counted as a network failure, so no failed try and another paid run), fixed with a test, and put its four files on the guard's and the risk list. No second fresh check: the fixes are small and
  each has a test. 10.4 step 3 (3cebc7be): the fresh check says fix first, two blockers: a no counted as put right by any file written after it, read or not, and a paid check could start after Stop. All nine went to
  its session. Decided: a part names the noes it puts right and its check is told them, in place of comparing times. 10.4 step 4 is being built on it; its trial on GitHub said uploads beside a working step do work.
- 2026-12-25, 11:23: `units (2)` on #192 went red in "pauses nothing while it is switched off", which #192 didn't touch. Not a slow machine: a look reads the limit first and the day's cost after it, so a limit
  switched off in between still paused the run (and stopped a check). Reproduced here with the gap made wide, the same numbers. Fixed in #192 rather than asked for again: a limit that looks reached is read once more
  before anything stops, with a test for runs and one for checks, each seen failing without it.
- 2026-12-25, 11:40: #192 (035184b0) and #193 (aa04c41c) are in, `check` green on both. `mac-lock (macos-15)` passed on #192; it was red on #193 for the fault #192 fixes, and `macos-26` there got no machine. "New tests
  prove something" was still running on #193. #193 was joined with #192 here first: types, lint, duplicates and 64 related tests pass, and what landed is that very tree. 10.9 has one piece left, the window's switch
  between repos (piece 4), briefed to the session that built piece 3. Still 70 of 75.
- 2026-12-25, 11:58: 10.4 step 3 is up as a draft, #194 (d26d9b3a), with all nine findings fixed. I read the fixes and found nothing wrong; a second fresh check runs on them, as the rule for a no is new. 10.4 step 4 is handed over
  (6652fe1c on claude/wonderful-einstein-09sitk, on top of #194): a cloud run's file goes up every 4 minutes and 30 s after a small pull request, by a step beside the agent's. Tried on GitHub: a job killed by force was
  picked up from an upload 3 min 51 s old, the job ends 1 s after its agent, and the agent's user can't find the token. It also fixes cloud runs losing all uncommitted files where the repo ignores its packages, as
  iStack does. I read it and found nothing wrong; its fresh check starts once the Mac is free. For the user, before the cloud is switched on: GitHub's own machine has a token any user on it can read
  (`/opt/hca/.settings`), so an agent there could too; it isn't ours, and what it allows is unknown.
- 2026-12-25, 12:08: #194's CI is red for one of its own new tests ("is what red CI is, told within a minute by a real engine's times"): at the real pace a part is taken after two looks 5 s apart, so 10 of
  the 15 s it waited were gone before anything could happen. The product is right; its session fixes the wait in that test, not by running it again. Its two macos-26 jobs never got a machine.
- 2026-12-25, 12:18: 10.4 step 3's hand-over is in (56708660): the test at the real pace now waits the minute it claims and was seen failing with the news held back; the shared wait is as it was. Its session's own
  run: 271 related files, 4586 tests, pass. Decided: a run with a part taken and a refused last hand-in ends as waiting, no failed try, with the reason in the next brief. One merge commit in it (3cebc7be) has
  Claude as its author, so #194 and step 4, which holds it too, go in as one commit each under Ivan's name.
- 2026-12-25, 12:31: #194's second check: eight of the nine fixes hold, no blocker, five findings, all sent to its session. The main one: a no is forgotten once its run ends, so in the next run refused work could land with
  nobody asked. New rule: whoever is checked, part or whole, is told of every no still open on the ticket's branch, from any run, and has to answer for each; naming a no only matters within one run. Also: a part that
  names a no and is folded no longer holds up the whole, Stop is looked at once more right before a check is paid for, and a part's title no longer stands inside the quoted no. The check of 10.4 step 4 has started.
  To do: on a Mac some tests fetch iStack's browser (about 70 MB) when the folder of ISTACK_DB has none; that check's runs fetched it again and again, 4.5 GB in all, into its scratch folder, since deleted.
- 2026-12-25, 12:33: two tests red on #194 at 56708660. One is its own ("stops a check that goes on then, and lands one that passed before"): the test races the engine's look at the daily limit, and its session splits it
  into two with a fixed order. The other is build/pstack's (both-repos-apart, "the minutes the user looked at a change"): the first repo's first run had no pull request after 30 s, where it takes a few. Not seen on
  this Mac, three at once included; starts.ts tries a failed start again after 30 s, so something may fail once on Linux. Given to a session there, on claude/first-start-late, to find the cause.
- 2026-12-25, 12:44: 10.9 part 4, the window's switch between repos, is up as a draft, #195 (a48ec8ce, on the branch #193 came from). The name in the header opens a list with what waits, runs and is wrong in each repo; each
  repo's part of the window has a bridge that can only ask about that one. I read it and looked at its pictures. One fault, sent back with two tests to write: when a second repo refuses to answer, as with a settings
  file that can't be read, the header keeps its old state. Its session's own window run goes on; then one fresh check, as a press on the wrong repo would be costly.
- 2026-12-25, 12:59: #195's fault is fixed (ba1a24c5), read; its fresh check waits for the Mac. The late first run is explained: each opening of the store had SQLite read all of its statements, 298 where a few
  would do, and on a busy machine the run got too little time. Now a statement is read at its first use. Ten copies at once: 30 of 30 failed before, none of 30 after; here one takes 7.5 s, not 12.7. It goes in as a pull request
  of its own, on a clean branch: its session's branch also carried the second project's first commit, which I keep as `new-repo-start` (acd2ced3), on this Mac and in that branch's past.
- 2026-12-25, 13:02: The late first run's fix is #196. 10.4 step 4's fresh check (6652fe1c): fix first. One fault that matters: after an upload that fails half way, GitHub keeps its name taken for the rest of the run
  (actions/upload-artifact issue 839, read), and the sender tried that name for ever, so one bad upload ended all sending. Also: one file that GitHub can't hand over hid a newer one, and nothing tested the times the promise
  rests on. Eight findings went back, all to be fixed, with one trial on GitHub of an upload stopped half way. #195's fresh check runs.
- 2026-12-25, 13:11: #196 turned red in units (1) and (3), not by its own doing: three tests fail each day from 18:00 to midnight by the machine's clock, as iStack keeps the Mac awake when midnight is under six hours off.
  GitHub runs in UTC, so every pull request would be red from 1 pm here. Fixed in #197: the world they share starts at noon. A cloud session runs all unit tests at five times of day to find others.
  10.4 step 4's trial on GitHub: a sender that fails at its start doesn't stop the agent's step; an upload killed as it began left its name free, against what issue 839 says of one that fails at the end, so its session tries more places.
- 2026-12-25, 13:15: #194's five findings are fixed (483d44ad), read by me and found right: each check, of a part or of the whole, is told of every no still open on the ticket's branch, from any run (`openNoes`, `piece_told`).
  No second full check for that rule: it is part of the integration review. Joined with build/pstack and #197 (f1b601e4), text updated, GitHub tests it. #196 is joined with #197 too (7902a52e).
  #195's fresh check (ba1a24c5): fix first. No request can reach a wrong repo, but when the shown repo goes off, the window goes to iStack's own by itself while the user types or presses, and that goes on there. Sent back with eight smaller
  points: with one repo it asks for the list every 15 s, not 2; "File it" is held after a switch; four rules get the tests they lack.
- 2026-12-25, 13:28: #197's first version broke two tests in `switched-off.test.ts` on GitHub: the world starts at noon, but the pretend GitHub's checks still went by the real clock, so how far apart they were went by the hour.
  They go by the world's clock now (61ff6d38), and the same is joined into #194 (62b1d6a7) and #196 (fd1a7a3e). The session that runs every unit test at five times of day looks for the same mix elsewhere.
  New: #198, tests on a Mac fetch no browser any more: two test files asked for it 84 times before, none of eleven does now, and a test run has a store of its own.
  #195's nine findings are fixed (0619c8eb), read by me and right, each with a test. Its session's hand-over is still to come; then it is joined with #197 and tested once more. GitHub's machines are all busy, so nothing is merged yet.
- 2026-12-25, 13:39: step 4 of 10.4: the check's eight findings are fixed (18783a9a) and read by me. After an upload that failed the sender goes on by a new name, and the engine reads past a file GitHub can't hand over.
  Two of its new tests are being made steadier: one failed once here in 9 runs, one leans on a 5 s line. One trial on GitHub still waits for a machine.
  All six open branches join: one small clash (`become` in `test-support/going-world.ts`, #194's stays), types, lint and duplicates clean, 193 of 194 related tests pass (the other is the one above).
  The check of the whole has begun on that join, while GitHub is short of machines: seven reviewers (the way into main, a ticket's life with the carry-over of noes, what an agent can reach, two repos, the decisions, what the user sees, pstack), then one or two that try to refute what they find.
- 2026-12-25, 14:11: merged #196 (a ticket's run starts in time on a busy machine) and with it #197 (the evening tests).
  #194 went red on `daily-limit-cloud.test.ts`, whose 20 s weren't enough to see a run paused. That test reads the store all the time, which #196 made cheap: on GitHub it takes 2.2 and 2.5 s with #196, and 5 to 22 s in six runs without.
  So nothing in #194 changed but the join (ac03b39b). #198 had a run that started late, the same cause, and is joined too (dd451261).
  #195 is handed over: ten criteria with proof, its last window test corrected (214babeb), joined with #197 (1ba1bb9a), its text renewed. It merges once GitHub's tests pass.
- 2026-12-25, 14:16: the check of the whole is done (seven reviewers, two that tried to refute them, 1,571,402 tokens). It read a local join of build/pstack with the six open branches.
  Of 34 findings 33 stand: 4 must be fixed before anything goes on, 20 matter, 9 are small. They are in `istack-plus-pstack-check.md`, each with its group. The two that hold for iStack itself are on the way into `main`: a big pull request merges by itself after the user changed the ticket, and after Stop was pressed while the run handed in. The other two only show once a second repo is on: a call files its ticket in iStack's public repo, and a repo's name in another spelling waits for ever.
  What holds, by their reading and runs: risk is worked out from the real files at every look, a yes belongs to one commit, undo takes back exactly one merge, and an agent's own words decide nothing.
  Chosen without the user: groups A to E go to one session each, F to the one that knows the guard, G (a new package on the Mac) after step 4, H by me. One reader with fresh eyes looks at A, B and D at the end, as they change how things merge.
  For the user: whether a yes on a call should also start the ticket (12), whether his six lines under "How to work" can go (5), which GitHub plan he has (32), a field for the daily amount (29), one writer at a time for now (4 and 34), the catch-up as a video, which was never built (33).
- 2026-12-25, 14:21: groups A to F are with their sessions, on `claude/check-merge`, `-parts`, `-alfred`, `-second-repo`, `-words` and `-lists`. Group H is #199: the dropped limits are out of AGENTS.md, and four settings no code read are gone.
  AGENTS.md keeps its long list of protected files: a test holds it to the guard's own, and making it shorter belongs with that list (group F).
  The second project's prepared first commit skips a ticket's small pull requests in its two slow checks, as iStack does (`new-repo-start`, 18b5e21e).
- 2026-12-25, 14:45: merged #198 (tests on a Mac no longer fetch a browser), #195 (the window shows the repo you pick), #194 (small pull requests land while their agent works; squashed, see above) and #199 (dropped limits out of AGENTS.md).
  Joined here first: types, lint, duplicates and 160 related tests, and the merged result is that tree. #194 went in with one Mac job that never got a machine and "New tests" unfinished; #130's own run covers both.
  **10.9 is done, so 71 of 75 are in.** What the check found of a second repo is being fixed (groups C and D).
  10.4 step 4 is handed over (3c2c78cb): its last failing test was the test's fault, made to happen on purpose and now waiting for what the engine has read. Joined with all of the above, 127 related tests pass; it is #200. Its session goes on with group G.
- 2026-12-25, 14:49: group F is handed over and is #201 (d92b3fe9, joined with the newest base as d68cb2f9; 464 related tests pass).
  All of `engine/src/conductor/` is high risk but for 14 files named one by one, in place of about 60 lines, so a new file there can't be forgotten. The guard and the hunt for dodges share one pattern for what a test is, and test and lint settings are held in any repo. Old rules against new over every file and 435,098 made-up names: nothing came free.
  I added `server.ts`, which takes the user's yes. For the user, as `risk.yaml` is theirs: 69 more files are high risk, so nearly every change to iStack's own engine waits for them. Naming more files under `except:` loosens that.
  Sessions may push only to their own branch, so the names `claude/check-*` may not be used; group G waits with its push until #200 is in.
- 2026-12-25, 14:52: group C (Alfred on a call) is handed over and is #202 (b8211bd5, on `claude/sharp-archimedes-gg6tcf`). Read whole; on a Mac 29 related tests and Alfred's 76 shell checks pass. No clash with #201.
  A call's tickets now name the repo they go to and who can read it, and nothing is filed without `--to` naming it once another repo is in the settings. Going to bed on a call covers that call's repo.
  Two existing tests change, both named in the pull request: they pinned that a second repo's call could only turn iStack's own autopilot off. A real call and real GitHub are untried.
- 2026-12-25, 15:08: #200 is in as one commit (5823cb03), so 10.4 is done: 72 of 75 pieces. `check`, `push-refused` and `sends-saves` passed on it; one Mac job never got a machine and "New tests" was still running, so #130's run covers both. On the newest base: types, repeats and lint clean, 136 related tests pass.
  #201's `windows (5)` failed: in `try-it.spec.ts:143` the sample app's port never answered. No such failure in the 60 failed runs before it, and #201 touches nothing near it. A cloud session looks for the cause. #201 is joined with #200 (954a468d; 316 related tests pass) and runs again for that reason.
  #202's "New tests" is red for one test that pins what must not change (one repo in the settings). It isn't required.
  #203 is from the user's other chat: the order that stops a mistake becomes a ladder of three, a guide and not a strict order. Read and tried on the newest base (105 related tests pass); it goes in as one commit once its `check` is green. Two tests of #173 change with the words. That chat also builds lint rules for who may import what (row 18 (d)), on `claude/import-rules`.
- 2026-12-27, 12:02: The Mac was away from the afternoon of the 25th, so nothing had moved since. The user's other chat carries this job on from the cloud, by his word today: it puts right what #201's and #202's readers found, has the other
  groups read by fresh eyes, and merges only what is low or medium risk by iStack's own rules. High risk goes to him first. A session that wakes up reads this before it pushes: the open branches are being joined on `claude/checked-fixes` (#207).
- 2026-12-27, 12:05: #205 is in (cba600b5): one test takes a big ticket from Alfred's draft to its merge, over HTTP, on the pretend GitHub and claude. It is low risk and all its checks passed. It found no fault.
- 2026-12-27, 12:55: Groups A to G, #203, #204 and #206 are joined on `claude/checked-fixes`, a commit for each. Joining them showed what none showed alone: five older tests no longer fit. Fresh readers found three faults in G that must be fixed (an agent
  can end the engine, Stop can hang while packages are put in, pnpm's guard against too-new versions is switched off), one in A (picking another answer forgets that the ticket's title changed), and smaller ones. E is good. They are being fixed there.
  #201's and #202's points are fixed on it. All of it is high risk, so it waits for the user's yes.
- 2026-12-27, 17:55: #207 is in as one commit (c54d2906), by the user's yes: groups A to G, #201 to #204 and #206, which are closed. All 33 findings of the check of the whole are answered but for what waits for him. Four fresh readings ran on it, and each but the last found
  a fault that had to be fixed, mostly in how a changed ticket is held; the last tried 1,100 random orders of presses against a model. `check` and both Macs passed. "New tests" is red, as inconclusive: about 25 tests hold what must not change.
  Known, for later: a fix run takes pnpm's version from its branch, and an old pnpm knows no age rule.
- 2026-12-27: The user's answers: his GitHub stays on Free, so iStack's own check is enough in a private repo there (finding 32, in #207). His yes on a call starts a low or medium-risk ticket's work with no Approve (finding 12): #209, a draft, being put right after its first reading.
  Still his to answer: his six lines under "How to work" (5), a field for the daily amount (29), one writer at a time on big tickets (4, 34), the catch-up as a video (33), and the vision's draft.
- 2026-12-27, 20:50: In by the user's yes: #209 (his yes on a call starts a low or medium-risk ticket; four fresh readings, most faults in what "stop" left behind), #211 (his six lines out of the brief), #213 (the daily limit for one day). He added "don't ask to merge": what is ready goes into this branch without a yes of its own.
  `main` still waits for his label on #130.
- 2026-12-27: More of his answers. Helpers side by side (4, 34): "I'd prefer parallel work when possible. But i don't want it to cause bugs", built as #212. The catch-up as a video (33): left out; the written one works. Still his: the vision's draft.
  Known, for later: a review under way when he says stop runs to its end and is paid for; a check that needs over a day's limit isn't found to be so while he changes the limit every other day.
- 2026-12-27, 21:45: #212 is in: helpers build separate parts of a ticket at the same time, each in a copy of its own, and the lead joins them one at a time. Three readings broke it before the last, which killed it 250 times around git's calls, held. On both of GitHub's Macs the real Claude Code did it in its own sandbox with a pretend API.
  That was the last of the changes from the check of the whole. #130's text says what is in it, what to look at and which tests changed on purpose. It waits for his label. Then the first commit of the new repo (`new-repo/` on `new-repo-start`), 10.13, 0.2 and 0.4, which all need him.
