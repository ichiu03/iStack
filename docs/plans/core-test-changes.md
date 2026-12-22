# Tests changed for the one-page window

The one-page window ([the plan](app-looks-v1.md)) replaces the layout these tests read, so they
changed with it. Everything else in the suites is as it was. In `e2e/`, `tickets`, `panels`, `keys`
and `layout` find things only by the ids in `app/src/window/view.ts` and run once per look;
`app.spec.ts` is about the app around the window, so it runs once.

## Changed in place

| Test | Change |
|---|---|
| `app/test/engine-client.test.ts`: returns the ledger report, or the reader's error instead of throwing | The window reads `GET /ledger/results` now, so it checks `getResults`, which throws the reader's error like the other calls. |
| `app/test/evidence-links.test.ts`: are the page's own links, only those of its repo | The window shows no evidence page, so the links it may open are its board's pull requests, still only on its repo. The `isRepoLink` cases are unchanged. |
| `engine/test/conductor-route.test.ts`: answers 500 with gh's error when gh fails | The window shows this message, so the engine now says it in plain words. The test checks five kinds of failure, and that gh's own words are in the log. |
| `engine/test/conductor-routing.test.ts`: upgrades a v1 store: keeps its tickets and adds routes | The store has one new migration, so the count it expects is 7, not 6. |

## Removed, and what covers each now

| Removed test | Covered by |
|---|---|
| **`e2e/app.spec.ts`** (rewritten) | |
| starts the engine; reuses one of the same build; replaces another build | the same three in `app.spec.ts`, read from the window's own `connection()` instead of a page section |
| the window can't navigate away or open new windows | `app.spec.ts`: can't navigate away, open windows, or send any other link to the browser |
| voice-mode toggle; agent switches; default effort (save and survive a restart) | `panels.spec.ts`: voice, agents and default effort save through the engine and survive a restart |
| the ledger panel shows the same groups and figures as `pnpm ledger report` | `panels.spec.ts`: the results match `pnpm ledger report`, window by window. The window shows four overall figures; the groups (by agent, model, type) are only in the command now. |
| nothing recorded yet; a malformed ledger shows the reader's error | `panels.spec.ts`: the results say so when nothing is recorded, and when the ledger can't be read |
| the approval view shows each waiting ticket's route; approving one leaves it waiting to run | `tickets.spec.ts`: says its goal, reasoning, done list and plain model. Approving now starts work after the undo time: one approval starts one run. |
| un-approving puts it back in the queue | `tickets.spec.ts`: nothing runs without a yes, and an undo in time means no run |
| Requeue works but the sync after it fails | `tickets.spec.ts`: a check that fails can be tried again. Try again and its sync are one step now. |
| reassigning offers only agents that can take work, and says the user chose it; the effort picker | `tickets.spec.ts`: changing the model or the effort goes to the ticket. Which choices exist is the engine's answer, tested in `engine/test/`. |
| a ticket sent back lists with its reason, and Requeue routes it again | `tickets.spec.ts`: send back stops a ticket with why, undo brings it back, and so does try again |
| nothing runs without approval | `tickets.spec.ts`: nothing runs without a yes, and an undo in time means no run |
| **`e2e/approvals.spec.ts`** | |
| the inspector shows the reason, risk, size and effort | `tickets.spec.ts`: says its goal, reasoning… The plan leaves risk and size out of the window. |
| J, K, A, S and Z; the shortcuts do nothing while typing or on a ticket not waiting | `keys.spec.ts`: J and K move…; the keys are text while typing… |
| screenshots, light and dark, all legible | `layout.spec.ts`: text is at least 4.5:1 on what is behind it, in every state shown. The looks replace light and dark. |
| **`e2e/dispatch.spec.ts`** | |
| Run starts an approved ticket, shows its log, then shows it in review | `panels.spec.ts`: Start work starts a ticket approved before; `tickets.spec.ts`: one approval starts one run, across an engine restart, and it ends as a pull request |
| **`e2e/evidence.spec.ts`** | |
| a PR's criteria, proof, gates and result, PR text as text | `panels.spec.ts`: a ready ticket shows each done item's proof; `tickets.spec.ts`: what an issue says is shown as text. The window has no separate evidence page, so gates show only through whether a ticket is ready. |
| a PR whose CI failed shows not done, with the reason | `app/test/core-view.test.ts`: says a ready ticket wasn't reviewed, and that its checks failed |
| a PR GitHub doesn't have shows the engine's error | `panels.spec.ts`: a ready ticket…, which starts with that read failing |
| **`e2e/review.spec.ts`** | |
| In review shows each ticket's AI review | `app/test/core-view.test.ts`: says why one in review isn't ready; says a reviewed ticket is ready, with nothing to look at, and with what to look at |
| automatic reviews are off, and no Review again | `app/test/core-view.test.ts`: offers a stopped ticket … a review only with a PR |
| a pause says why, Resume ends it, Review again only with a PR | `tickets.spec.ts`: a stopped ticket with a pull request can be reviewed again, and paused reviews resumed |
| **`e2e/theme.spec.ts`** | |
| the design tokens load; light and dark follow the system | Gone: the look is a setting now, and `panels.spec.ts` checks switching it |
| Reduce Motion turns off every animation and transition; keyboard focus is visible | `keys.spec.ts`: focus shows on everything Tab reaches, and Reduce Motion stops all motion |
| the section links scroll to each section | Gone: one page, no sections. `layout.spec.ts` checks nothing scrolls the page. |
| screenshots of the shell, Settings and Ledger | Each spec takes its own; set `ISTACK_PROOF_DIR` to keep them |
