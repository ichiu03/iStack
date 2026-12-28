# 10.9: iStack works on a second, private repo

The design of piece 10.9 in `istack-plus-pstack-build.md`, made by one reader on 2026-12-24 at af7b7c54. Check it against
the code again before building. Delete this file when 10.9 ships. Paths start at the root; `src/` means `engine/src/`; `~` means the line is near. I only read: no test, build or run backs any of this. "Unchecked" marks what I didn't confirm.

## Short answer
- Most of the engine is ready. Tickets, runs, reviews, merges, mirrors, clones and logs are keyed by repo, and the Mac's git and gh use a login that reaches private repos.
- **What breaks is the glue:** one `repo` in `main.ts`, the server and the window, plus five traps (section 1B) once two repos run at once.
- **Design:** one engine, store, Runner, daily limit and window. A line `repo.<owner>/<name>=on` in `~/.istack/settings` (the pattern of `agent.<name>=on|off`) turns a repo on. It can't go in `.istack/agents.yaml`, because that file is public.
- **The private repo starts on the Mac, with cloud off.** GitHub Free gives a private repo neither a ruleset nor an environment with secrets.
- **No code or ticket of the second project goes in before piece 2 passes.**

## 1. Places that assume one repo or this repo

### A. One repo
Done, the window's rows (`app/`) in piece 4, but for the cloud's (`cloud_key`, `inCloud`), which are piece 5: the cloud
stays off for another repo. `docs/architecture.md`, "More than one repo", says how.

| Where | What must change |
|---|---|
| `.istack/agents.yaml:11`, `src/registry.ts:60-72` | Stays as iStack's own entry. Other repos come from settings. |
| `src/settings.ts:1-6` | New keys `repo.<owner>/<name>`, later `cloud.<…>` and `cloud_key.<…>`. |
| `src/main.ts:94-150` | One each of Rough, Alfred, Problems, Reviews, Plants, Starts, Merges, Undos. Make the set per repo, sharing the one Runner. PR #156 adds AutopilotWatch, whose rows are already keyed by repo. |
| `src/server.ts:103, 271, 281, 288, 297-306, 319-326, 457-458, 487-496, 520-524, 566, 574, 587-600, 623-625, 774-775, 786` | Reads take `?repo=`; writes name the repo. |
| `src/server.ts:337-343` | `ticketKey` refuses any other repo. Accept those that are on. |
| `src/api.ts:943, 1452-1453` | Board and RoughView hold one repo. Keep that, one board per repo, and add the list of repos. |
| `src/settings.ts` `cloud_key`, `src/conductor/run.ts:407`, `src/conductor/cloud-key.ts:22, 35-36` | One key for all; making a second would replace the first. Key per repo. |
| `src/conductor/run.ts:~242`, `src/conductor/dispatch.ts:165-172` | Cloud is on or off for all. `inCloud` must also ask whether this repo's cloud is on. |
| `src/conductor/cli.ts:16, 32, 52`, `src/review/review-cli.ts:73-74`, `src/review/done-cli.ts:84`, `src/ledger/cli.ts:67`, `src/try/cli.ts:59` with `src/try/runner.ts` | Add `--repo`. |
| `src/calls/checkouts.ts:16-70` | Remembers only the last call's folder, and reports a problem if it is another repo's. One note per repo. |
| `app/src/main.ts:148-156, 169-171, 197-201` | One `repo` decides which links open; evidence and try go by PR number alone. Both need the repo. |
| `app/src/looks/repo-name.ts:6-15`, used in `kitchen.ts:49`, `arcade.ts:43`, `midnight.ts:239`; `app/src/window/core-view.ts:212`, `core.ts:829`, `view.ts:123-124, 658-659`; `e2e/repo-name.spec.ts` | The header button becomes the switch between repos. |
| `app/src/kept.ts:8` | Last ticket and unsent words are kept once. Keep the last ticket per repo. |

### B. Traps with two repos at once
All five are done; `docs/architecture.md`, "More than one repo", says how.
1. **Reviews kill each other.** `#leftToUs` in `src/conductor/reviews.ts` took every repo's open reviews of this engine for its own, and dropped those not in its list.
2. **Planted checks:** the same fault in `#dropAbandoned`, `src/conductor/planted.ts`.
3. **Too many reviews at once.** Counted per watch. `isTaken` in `src/conductor/verdict.ts` counts over all repos, in the claim's transaction.
4. **The ledger mixes numbers.** Rows had no repo and were joined by PR number. They have an optional `repo` now (absent means iStack's own).
5. **Shared call files.** `agent-drafts.md` and `rough.md` were one for all repos. `callFile` in `src/alfred/call-file.ts` gives each repo its own, and the scripts pick by the call's folder (`whose.sh`).

### C. This repo
| Where | What must change |
|---|---|
| **Risk rules:** `src/conductor/risk.ts` (`rulesOf`), used in `merges.ts`, `pr-waits.ts` and `group.ts` | Built. iStack's own repo, the one its registry names (`isOwnRepo`), goes by the engine's file; any other by `.istack/risk.yaml` on its default branch, read with gh at each look. Missing or unreadable counts as high. |
| **Test guard:** `ci/test-guard.ts`, `ci/check-files.ts`, shared by `src/conductor/okayed-tests.ts` | Built. One list, which holds `.test` and `.spec` files in TypeScript and JavaScript, `.tsx` too, all in a folder of tests by any of its usual names, `__snapshots__/` folders, and the settings of Vitest, Jest, Playwright, ESLint and Biome by any ending. iStack's paths match nothing elsewhere, but its rule for "code no check reads" did: every new file in `src/` needed the label. In another repo that rule now holds only what every such tool passes over. **Not held:** test settings kept in `vite.config.ts`; keep them in `vitest.config.ts`. |
| **Guard's fetch:** `ci/github.ts` (`gitIn`), `ci/run-test-guard.ts` | Built. The script gives the job's token to that one fetch itself, so checkout needn't keep it; if it does, the script's own replaces it. The job runs none of the PR's code. |
| **CI's shape:** `src/review/gather.ts`, `done-check.ts`, `facts.ts`, `markdown.ts`, `dodges.ts`, `ci/new-tests/`, `ci/proof-comment.ts` | Built: each reads `.tsx` tests, and a file it can't read is said to be the user's to judge. A `.spec` file counts as proof only in an `e2e/` folder. The new repo follows the rest: `ci.yml`, steps `pnpm test` and `pnpm e2e`, the artifact `e2e-results`, the `test-guard` status and CI's proof comment. |
| **Broken main:** `ci/broke-main.ts` (`checksOn`), `src/conductor/undo.ts` | Built. With no required checks, or no rules on the plan, `check` is judged by itself, so a merge of iStack's that broke it is noticed and its undo made. **Still open:** only iStack's own merges are watched, so one the user makes by hand that breaks it isn't noticed. `src/conductor/switched-off.ts` lets nothing merge by itself in a repo that could require `check` and `test-guard` and doesn't, or has no `new-tests.yml`. On Free, where nobody can require one, iStack's own check is enough (the user, 2026-12-27). |
| **pnpm only:** `src/conductor/claude-adapter.ts:~359`; `isolation.ts` `refreshMirror` | No root lockfile means no install, and an empty repo is refused. The new repo needs both a lockfile and a first commit. |
| **Cloud job:** `src/conductor/cloud-job.ts:604-605` | Clones with no login. Clone with the job's token, kept from the agent. |
| **Cloud workflow:** `src/conductor/cloud-run.ts:42, 126-166`, `.github/workflows/cloud-run.yml:80-87, 113-149` | Expects the workflow, engine code and `cloud-machine` action in the ticket's repo. iStack's own real job is still commented out. |
| **Proving skill:** `src/work-skills.ts:14`, `skill-edit.ts:116-259`, `src/review/check-words.ts:73-89` | Fixed name `verify-istack`. A repo without it just gets no such step. A name per repo goes with 10.8. |
| **Worker's scripts:** `src/conductor/claude-worker.ts:213-225` | Bans `start` and `e2e`, which a web app needs. With 10.8. |
| **Try it:** `src/try/app.ts:36-37, ~200-222`, `test-support/practice.ts` | Opens only iStack's Electron app; `--page-only` works for any repo. With 10.8. |
| **Planted checks:** `src/review/plant.ts` | Built: `.test.tsx` counts. Without such a test, or Vitest, they say so and plant nothing. |
| **Alfred's filing:** `src/alfred/filing.ts` | Already right: it sets `GH_REPO` to the request's repo. |
| **Alfred by voice or terminal:** `.claude/skills/alfred/file-drafts.sh:74, 130, 157` | Goes by the folder it runs in, so the call must run in a copy of the new repo with the skill available. |
| **"Issues are public":** `src/alfred/prompt.ts`, `src/problems/request.ts:10`, `src/problems/prompt.ts:22`, `src/rough/on-ticket.ts:71` | Leave. Wrong for a private repo, but on the careful side. |

## 2. What the new repo needs

**In its first commit on `main`,** made once by hand (no template or generator):
- pnpm lockfile, pinned `packageManager`, `.node-version`, Vitest.
- `AGENTS.md`, `.istack/risk.yaml`, the PR and ticket templates.
- `ci.yml` with a job `check`; `test-guard-trigger.yml`, `test-guard.yml`, `proof.yml`.
- The guard and proof scripts: check out public iStack at a pinned commit, so there is one copy. Unchecked that a private repo's default token can do this; if not, copy `ci/` and `.istack/agents.yaml` beside it, by which the guard knows that it judges another repo.
- `test-guard.yml` there must:
  - run on `workflow_run`, from the default branch, with `contents: read`, `actions: read`, `pull-requests: write` and `statuses: write`. In a private repo the fetch needs `contents: read`.
  - check out the repo's own default branch at the top of the workspace with `fetch-depth: 0`, and iStack in a folder of its own, such as `istack/`. `persist-credentials: false` is right for both.
  - run `node istack/ci/run-test-guard.ts` from the top, where git finds the repo, with `GITHUB_TOKEN` and `RUN_ID` in its environment.
  - never check out, install or run anything of the pull request.
- `new-tests.yml`: the done check doesn't read it, but nothing merges by itself without it (`switched-off.ts`).

**Labels:** `type:*`, `risk:*`, `complexity:*`, `size:S`, `size:M`, `status:triage`, `status:needs-user`, `tests-approved`.

**What GitHub gives a private repo:**
| | Free | Pro |
|---|---|---|
| Rulesets | No, public only ([docs](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/troubleshooting-rules)) | Yes |
| Environments with secrets | No, public only (GitHub's docs) | Yes |
| Required reviewers on an environment | No | No, public only |
| Actions per month | $12, about 2,000 Linux minutes | $18, about 3,000 |
| Artifact storage | 500 MB | 1 GB |

- Each job is rounded to whole minutes, at $0.006 a minute on 2-core Linux ([docs](https://docs.github.com/en/billing/reference/actions-runner-pricing)). With no payment method, Actions stop when the allowance is used.
- An hour-long cloud agent uses 60 of those minutes. Public iStack pays nothing.
- The rules API answers a private Free repo with "Upgrade to GitHub Pro" (seen on 2026-12-27). iStack takes it that a job without minutes fails with no step: `docs/architecture.md`, "Switched-off checks", says what iStack makes of it, and "When checks never come" what it does when minutes run out.
- **The account is on Free and stays there** (the user, 2026-12-27). **Unchecked:** what a job without minutes answers, live.
- **Ruled out:** the Claude login as a plain repo secret (the plan forbids it), and running private jobs in the public repo (breaks criterion b).

**On Free**, pieces 1 to 4 still work on the Mac, and the engine's own done check still demands green CI and the guard. iStack merges by itself there on that check alone. Nothing stops a hand merge with red checks, and nobody watches what one does to `main` (section 1C, "Broken main").

## 3. Keeping private things private
- **Already apart:** GitHub calls, pushes, PRs, issues, mirrors, clones, logs, conversations and the mistakes log all go by the run's own repo. A private repo's Actions logs and artifacts stay in that repo.
- **The repo's name:** only in `~/.istack/settings`. iStack's docs, tests, tickets and commits use a pretend name.
- **Agents on any repo:** done, in `src/kept-places.ts`. Alfred and the reviewers are denied all the engine keeps; a worker is denied `work/`, `runs/` and the temp folders whole, with its own let back in, so that no list tells it another repo's name. The sandbox itself was tried on Linux only: try one run on the Mac before the second repo is turned on.
- **Call files:** done, one set per repo (trap 5).
- **Last guard:** done, in `src/private-names.ts`. It reads what goes out, not the repo's list alone: a repo in the settings counts as private unless GitHub says it is public. It catches the name, not copied code; the denials are what protect code.

## 4. Build pieces
All wait for 10.4 and the open PRs that touch the same files (#143, #146, #150, #153, #156).

**1. One private repo, one at a time, on the Mac.** The setting, risk rules from the repo, `.tsx`/`.spec` patterns, cloud off for it, and the new repo's first commit. iStack's own loops pause while it is on, so none of the traps can bite yet.
- Pass: with the setting on, a pretend repo's ticket goes from approval to a merged PR, by that repo's `AGENTS.md` and risk rules.
- Pass: a file its rules call high risk waits for the user, though iStack's rules call it low. A missing rules file counts as high.
- Pass: a changed `.test.tsx` without the label fails the guard, on the real, still empty private repo.
- Pass: with the setting off, iStack's tests pass unchanged.

**2. Nothing private gets out.** Denials, call files per repo, the last guard. Built, on pretend repos.
- Pass: a marker planted in the private repo's ticket, code, log, draft and rough version appears in no request to the public pretend repo, and in no prompt or call file for it.
- Pass: a worker, a reviewer and Alfred on the public repo each fail to read every private folder.
- Pass: a PR to the public repo that names the private one is refused, with the reason shown.

**3. Both at once.** Loops per repo, traps 1 to 4, routes that name the repo, `--repo`. Built, on pretend repos (`engine/test/both-repos-*.test.ts`);
each goes by its own risk rules (piece 1). For piece 4: `GET /repos` gives the switch its list and what waits in each, and every
route takes the repo. Autopilot by voice (`autopilot.sh`) is about the repo of the call's folder.
- Pass: tickets with the **same number** in two repos run at once, each by its own rules, and end with their own PR, review, ledger row and merge.
- Pass: a running review in one repo survives every look by the other, and a restart.
- Pass: with the limit of one review, only one runs across both repos.
- Pass: the daily limit counts both. Old ledger lines still read as iStack's.

**4. The window and Alfred.** The header switch; board, evidence, try, links and Alfred follow it. Built, on pretend repos
(`e2e/repos.spec.ts`, `app/test/repos.test.ts`); `docs/architecture.md`, "More than one repo", says how.
- Pass: switching shows only that repo's tickets, and PR 5 opens that repo's PR 5.
- Pass: a ticket agreed with Alfred is filed in the repo shown, and the window names the repo before the yes.
- Pass: something waiting in the other repo shows on the switch.

**5. The cloud for the private repo.** Only with Pro, and only after iStack's own cloud job is on. Token clone, key and switch per repo, a thin `cloud-run.yml`.
- Pass: a real run finishes on the private repo, and its agent can't read the token.
- Pass: the login can't be used from a branch other than `main`.
- Pass: making its key leaves iStack's key working. With its cloud off, its tickets run on the Mac.

Trying, proving and planting in a web app belong to 10.8. 10.9 is done after piece 4; piece 5 is extra.

## 5. Only the user can do
1. **Say which GitHub plan the account has, and choose.** I recommend Pro: the ruleset, broken-main check and cloud then work as they do for iStack. Free works if the Mac alone is enough.
2. Create the private repo, or approve its creation and name.
3. Approve its risk rules and `AGENTS.md`.
4. Put `tests-approved` on the iStack PRs for pieces 1, 3 and 5, and any other that touches protected files.
5. With Pro: approve the ruleset on `main` (require `check` and `test-guard`).
6. With Pro and cloud: create `istack-agents` limited to `main`, save the Claude login there, and run `pnpm cloud-key` for that repo.
7. Decide on a payment method or spending cap for Actions minutes.
