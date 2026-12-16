# Independent cold read: ticket C1

A fresh `claude -p` session in a clean clone (main for A, C2, D; the alfred-v1 branch for B and C1), given only the ticket text and the readiness checklist, read-only tools. Cost reported: $0.38.

1. **Could I start now? No.** Neither dependency is on `main`. `alfred-v1` isn't merged, and the issue form exists only on the `tickets-v1` branch. Even after both merge, the ticket's own stop rule applies. That form has no Tier or Driver field. `docs/plans/tickets-v1.md` says tier is "a label derived from risk (`.istack/risk.yaml` `review_tier`), not a form field." The `driver:` labels come from a plan that has since been replaced. So the problem isn't only the other ticket: the decision to sync `tier:` and `driver:` "from the form's dropdowns" rests on a form that doesn't exist.

2. **Questions for the user**
   - **Decisions / Goal (tier and driver):** The form has neither field. Should I work out `tier:` from Risk using `risk.yaml`, leave `tier:` and `driver:` alone, or wait for the form to add them?
   - **Decisions (item 5):** The form has no code-ownership field. Ownership is only mentioned in the hint text of "Decisions already made". Does a filled Decisions section meet item 5, or must it mention ownership (for example "restructuring" or "minimal change")?
   - **Decisions (items 6 and 10):** `AGENTS.md` gives Effort and Subagents as bold bullets under `## Working a ticket`, not as headings. Nothing names "rules". Read strictly as headings, items 6 and 10 fail on every ticket with an empty Working setup, and the form says that's the usual case. Do bold labels count?
   - **Scope / Files (language and test runner):** `AGENTS.md` says the stack is TypeScript but has no commands yet. Is plain JS on `actions/github-script` plus `node --test` acceptable, given that TypeScript needs a build setup that doesn't exist yet?
   - **Context (labels):** I can't run `gh label list` here. The remote is a local path, so `gh` finds no GitHub host. I need the repo name or access to confirm that every type, risk and size value has a label.
   - **Placeholder text (I'd assume this unless told otherwise):** The form's prefilled `<…>` text and `_No response_` count as empty. "none" in Depends on or Approvals counts as filled.

3. **My score**
   | # | Met? | Reason |
   |---|---|---|
   | 1 | met | Goal is an end state; Why gives the routing purpose |
   | 2 | met | Every criterion is an observable label or comment result |
   | 3 | met | Every criterion has a Check, with one check at the end |
   | 4 | met | In, Out and do-not-touch paths are listed |
   | 5 | met | New files only |
   | 6 | met | Effort: medium; no booster words |
   | 7 | met | 2 h, $25, lean "use what's available" |
   | 8 | met | Stop, push-through and approvals are all split out |
   | 9 | not met | The form, `readiness-checklist.md` and `ticket-schema.md` aren't on the default branch; the form's described fields (tier, driver, code ownership) don't match the actual form |
   | 10 | met | "Not worth it" |
   | 11 | met | Fixtures run locally; the live runs say who merges, who runs them, and give the commands |
   | 12 | not met | The tier and driver decision and the "code-ownership field" mapping are stale against the current form; "new files only" gives no reason |
   | 13 | met | Report contents listed |

   **Total: 11/13.**

4. **First three steps** (once both dependencies are on `main` and the questions above are answered)
   1. Compare the form on `main` with the 13 items and its dropdown values with `gh label list`. Stop and report if any gap remains.
   2. Write the fixture payloads and the test first, and watch it fail. The fixtures: a complete issue, one with two sections emptied, an unknown value, a stale risk label on edit, a plain issue, and a form issue with `author_association: NONE`.
   3. Write the script, with one table mapping items to sections plus the label diff, and update its own comment found by a hidden marker. Then write `issue-readiness.yml` for `issues: [opened, edited]`.

I haven't changed any files.
