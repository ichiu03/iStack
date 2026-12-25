### Goal
For any pull request of this repo, the user can ask whether it is done and gets one page: each done criterion
of its ticket with the proof for it and whether that proof holds, and a plain done or not done with the reasons.

### Why
The user reads evidence, not code (`docs/plans/reviewer-v1.md`, section 4 and phase 3). An agent's word is not
proof, so "done" has to come from GitHub's own records: then a missing or fooled reviewer can't skip CI, the
test guard or the proof.

### Done criteria
- [ ] The done criteria are read from a ticket's body as people and the issue form write it, and the proof rows
  from a pull request's body, whether a list or a table, each row matched to its criterion. Check: unit tests on
  real bodies and on odd ones.
- [ ] A pull request is done only when section 4's rules hold for its head commit: CI and the test guard passed,
  CI's proof comment is for that commit, it closes one ticket with done criteria, and a review says ship on that
  commit with no criterion unmet. Each rule that doesn't hold is given as a reason. Check: a unit test per rule.
- [ ] A criterion is proven only when every test file, CI step and screenshot its row names holds up on GitHub.
  Else it is unproven or inconclusive, which is shown and flagged and never counts as proven. Check: a unit
  test for each way it can fail.
- [ ] Without a review the pull request is not done, but the page says when everything else passes. Check: unit
  tests.
- [ ] What a pull request or a ticket says can't harm who reads it: on the page and in the terminal it is plain
  text, cut to a length, and every link is one the engine built. Check: unit tests with hostile text.
- [ ] `pnpm done-check --pr <n>`, with `--verdict <file>` for a review and `--json` for the page as data, prints
  the page. The engine answers it at `POST /evidence`, and no web page can make it do so. Check: server tests, and
  a run of the command.
- [ ] The app has an Evidence section: type a number, press Check and read the page. It opens only the links of
  the page it shows, and only those of this repo. Check: an e2e test with a screenshot, and unit tests of the
  links.
- [ ] `pnpm test`, `pnpm lint`, `pnpm dupes` and `pnpm e2e` pass. Check: run them.

### Proof wanted
The Evidence section showing a pull request that is done and one that isn't, with a proven, an unproven and an
inconclusive criterion between them, and what `pnpm done-check` prints for the same two. A pretend `gh` will do.

### Already known
Words: the head is a pull request's newest commit. The guard is `ci/test-guard.ts`, which leaves the status
`test-guard` on a commit. CI's proof comment is the one `ci/proof-comment.ts` posts. A review's result is the
plan's `ReviewResult`; nothing makes one yet, so the engine's route has none and the command takes a file.
Decided:
- Plain code, no model.
- GitHub is read only through `gh`, and only this repo: `-R <owner/repo>` comes last in every command that takes
  it, and `gh api` paths start `repos/<owner>/<name>/`.
- A guard that fails only as it wants the user's `tests-approved` label doesn't hold a pull request back: it
  reaches the user, flagged.
- A row that says "inconclusive" anywhere, in any case or markup, leaves its criterion inconclusive: wrongly
  inconclusive only flags it, wrongly proven could mislead.
- Rows are matched by the criterion number they start with (C1, C2 and on, in the ticket's order). When no row
  starts with one they are matched by their order, which is flagged.
- A test counts when its file is at the head and the CI step that runs its kind passed: `pnpm test` for
  `*.test.ts` and `test-*.sh`, `pnpm e2e` for `*.spec.ts`.
- The ticket is the one the pull request says it closes.

### Limits
- The reviewer itself, starting this from the conductor, and results per single test are other work.
- It only reads GitHub: no comment, label, status or push.
- The app's other screens keep their look. The new section is plain.
- What a pull request says is untrusted. A long run of it must not make a search hang, and a huge screenshot
  archive must not count as proof: the zip is at most what CI's own proof comment allows, 200 MB unzipped.

### Risk
medium

### Risk reason
New behaviour across the engine, a command and the app. Nothing runs it by itself. Can be undone.

### Depends on
none

### Interfaces
The tests that check this ticket use these names and words.
- `engine/src/review/markdown.ts`. A section runs to the next heading of its level or above. HTML comments
  (one left open runs to the end) and fenced code blocks (``` or ~~~) are not read, and CRLF reads as LF.
  - `parseCriteria(body)`: the items under `### Done criteria`, ticked or not, as `{id, text, check}`: `C1`,
    `C2` and on, the item before `Check:`, and what follows it or null. Wrapped lines are joined by a space.
  - `parseGoal(body)`: the text under `### Goal` in one line.
  - `proofRows(body)`: the rows under `## Done criteria and proof`: when it has a table, that table's rows without
    the heading, outer bars gone and cells joined by ` | `, else the top-level list items without their mark, with
    what is indented under each joined on by a space (a sub-item keeps its `-`).
  - `testChanges(body)`: the text under `## Test changes`, as written, trimmed.
  - `proofRefs(row)`: `{tests, screenshots, spans}`: the `*.test.ts`, `*.spec.ts` and `test-*.sh` files, the `.png`
    files, and the code spans that are neither, each once and in order.
  - `matchRows(criteria, rows)`: `{byId, claims}`. `claims` is a Map from a criterion's id to its rows, joined by
    ` / `, in the criteria's order and without those that have none. A row's numbers are those it starts with, after any markup:
    `C2`, `C2, C3`, `C1 and C3`, `C1–C3` or `C4 - C6` (all in between too). One further on doesn't count.
- `engine/src/review/facts.ts`: `readFacts(gh, repo, number)`, all the check needs of that pull request. It asks,
  with nothing after `-R` or the path: `gh pr view <n> --json number,title,body,headRefOid,closingIssuesReferences`;
  `gh issue view <n> --json number,title,body`; `gh run download <run> -n e2e-results -D <folder>`; and `gh api` for
  `actions/runs?head_sha=<head>` (more after it is fine), `actions/runs/<run>/jobs`, `actions/runs/<run>/artifacts`,
  `commits/<head>/status`, `issues/<n>/comments` (with `--paginate --slurp`, so a list of pages) and
  `git/trees/<head>?recursive=1`. A head that isn't 40 lower-case hex digits is refused: `gh gave PR #<n> no head
  commit`. CI's run is the newest of `.github/workflows/ci.yml` on that very commit, from this repo's own branch,
  whatever else GitHub lists.
- `engine/src/review/verdict.ts`: the type `ReviewResult`, and `parseVerdict(value)`, which answers the value itself
  when it fits, else why not: `verdict is not an object`, `findings is not a list`, or the field, as
  `verdict.<field>`, `findings[0].<field>` or `criteria[0].<field>`, with `is missing or malformed`. As in the
  plan, and: a criterion is `{id, status, proof, why}` with `id` as `C1`; a finding's `file` and `line` may be null
  and it may have `inDiff`; its `file` is a path in the repo with no empty, `.` or `..` part; `model`, `costUsd` and
  `minutes` may be null; `reviewedHead` is a full commit.
- `engine/src/review/done-check.ts`: `doneCheck(facts, verdict)`, the `verdict` being a `ReviewResult`, a string that
  says why one didn't fit, or null. It answers an `EvidencePage`, a type of `engine/src/api.ts`:
  - `repo`; `pr` (`number`, `title`, `head`, `link`); `ticket` (`number`, `title`, `goal`, `link`) or null; `done`;
    `gatesPass`, true when all but the review holds; `reasons` and `flags`, lists of sentences; `testChanges`.
  - `ci` and `guard`: `state` (`success`, `failure`, `pending`, `missing` or, for the guard, `needs-label`), `summary`
    and `link`. CI's summary is `run <id> concluded <conclusion>`, `run <id> is <status>` or `CI hasn't run on <7
    digits of the head>`. The guard's is its own description, or `no test-guard status on <7 digits>`, and its link
    is null unless the status links to a run of this repo.
  - `proofComment`: `state` (`current`, `stale` or `missing`) and `link`. It is current when it names the head
    and CI's run there. Only one by `github-actions[bot]` counts.
  - `criteria`: `id`, `text`, `check`, `status` (`proven`, `unproven`, `inconclusive` or `unmet`), `why`, `claim` (its
    rows, or null), `review` (the review's status and why, or null) and `proof`: `kind` (`test`, `ci` or
    `screenshot`), `name`, `ok`, `note`, `link`.
  - `verdict`: null, or `verdict`, `reviewedHead`, `current`, `summary`, `findings` (how many) and `adapter`.
- `plain(text, max, block)`, there too: `text` with each control character (C0, C1) and each bidi override or isolate
  (U+202A to U+202E, U+2066 to U+2069) as one space, cut to `max` characters, the last one then `…`. `max` is 300
  when not given; `block`, false when not given, keeps newlines. A claim or a goal is cut to 4000. Of all text on
  the page only `testChanges` and a review's summary keep newlines.
- Reasons:
  - `CI hasn't passed on the head: <summary>` and `test-guard hasn't passed on the head (<state>): <summary>`
  - `CI's proof comment is missing from the PR` and `CI's proof comment is for an older commit`
  - `the PR closes no ticket, …`, `the PR closes 2 tickets (#7, #8); the done check reads one` and `ticket #7 has no
    done criteria`. An issue of another repo isn't a ticket.
  - `C2 is unmet: the reviewer marks it unmet: <why>`
  - `no review verdict yet`; `the review verdict is <verdict>, not ship`; `the review verdict is stale: it judged <7
    digits>, the head is <7 digits>`; `the review verdict doesn't fit the ReviewResult schema (<why>), …`
- Flags, in this order: `needs your test approval: <the guard's description>`; `<id> is <unproven or inconclusive>:
  <why>`; `the PR names no criterion numbers (C1, C2, …), so its rows were matched to criteria by order`.
- Why a criterion is unproven: `the PR's Done criteria and proof section has no row for it`, `its row names no test
  file, CI step or screenshot`, or the first proof that fails, as `<name>: <note>`. The notes of those that fail:
  - a test: `not in the head commit` when no file at the head has that path or ends with it, whole folder and file
    names only; or it has `` `<the step's name>` didn't pass ``
  - a screenshot: `not in CI's e2e-results on run <id>`, or `the e2e-results artifact unzips to more than 200 MB`
- A step in GitHub's list is named `Run <command>`, with what the command is run through before it, as in
  `Run xvfb-run --auto-servernum pnpm e2e`. A code span in a row that names a CI job or step is proof when that
  passed.
- Links are `https://github.com/<repo>/` and `pull/<n>`, `issues/<n>`, `pull/<n>#issuecomment-<id>`,
  `actions/runs/<run>`, `actions/runs/<run>/job/<job>`, that with `#step:<number>:1`,
  `actions/runs/<run>/artifacts/<id>` or `blob/<head>/<path>`, each part of the path URL-encoded.
- `engine/src/review/cli.ts`: `renderText(page)`, what `pnpm done-check` prints.
- `ROUTES.evidence` in `engine/src/api.ts` (`/evidence`) takes `{pr}`, a whole number from 1, and answers the page.
  400 for another `pr`, 415 for a body that isn't JSON, 404 for a GET, and 500 with `gh`'s error as `{error}` when it
  fails. A refused request never runs `gh`.
- `app/src/evidence-links.ts`: `isRepoLink(url, repo)`, true only for a link of one of the forms above, written just
  so, on that repo: ids from 1 with no leading zero, a 40-digit commit, no `.` or `..` in a path, encoded or not,
  and a repo that is `owner/name`. `pageLinks(page)`: the page's links that pass it, in the order pull request,
  ticket, CI, guard, proof comment, then each criterion's proof.
