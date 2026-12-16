# Independent cold read: ticket D

A fresh `claude -p` session in a clean clone (main for A, C2, D; the alfred-v1 branch for B and C1), given only the ticket text and the readiness checklist, read-only tools. Cost reported: $0.27.

1. **Yes, I could start now.** Layer 5 in `docs/plans/layer-goals.md:132-135` still lists the seven sections, and there's no `.github/` folder at all, so neither stop condition applies. The ticket depends on nothing else. I didn't check whether I can push and open a PR (the `gh auth status` call needed approval). I'm assuming I can, since the fourth criterion needs a PR to exist.

2. **Questions for the user: none.** One sentence could be read two ways, but I can settle it myself. Under Done criteria, "that last step happens after merge… It is not a criterion for this ticket" sits right after the fourth criterion ("The PR for this ticket fills in its own body"). I read "that last step" as GitHub filling in new PRs automatically after merge, not the fourth criterion. So I'd still fill this PR's body by hand with the seven sections and check it with `gh pr view --json body`.

3. **Readiness score:**
   - 1: met. The goal describes what someone sees (the body is pre-filled, in order, honest about CI), and Why says what it's for (reviewing proof, catching weakened tests).
   - 2: met. Each criterion is a grep, a read of the file, or `gh pr view` output.
   - 3: met. Each criterion names its check, and there are no extra review steps.
   - 4: met. In scope is one file; out of scope and do-not-touch paths are listed, including `.claude/`, `docs/vision.md` and `layer-goals.md`.
   - 5: met. "New file, write it as you see fit within the criteria."
   - 6: met. Effort is low and there are no booster words.
   - 7: met. 45 minutes, $10, lean "finish fast", taken from the schema defaults.
   - 8: met. Stop conditions, push-through items and approvals ("none") are each stated.
   - 9: met. `layer-goals.md` and `vision.md` are on the default branch, and decisions are listed. GitHub's docs are named but not linked, which is minor.
   - 10: met. It says subagents aren't worth it for a ticket this size.
   - 11: met. The greps run on my own branch, `gh pr view` works once the PR is open, and the step that needs a merge belongs to the user. This assumes push and `gh` access, which I haven't confirmed.
   - 12: met. Each rule and decision says why and who made it (for example, CI sections stay empty because the vision says CI produces the evidence).
   - 13: met. A two-line result, a proof table, files changed, anything left open, and doc notes.

   **Total: 13/13.**

4. **First three steps:**
   1. Create a branch, then write `.github/pull_request_template.md`. It gets the seven `##` headings in order, each with an HTML-comment prompt taken from the Layer 5 wording. The Proof table section gets a criterion / check / result table and the line "Not available until CI exists." for the CI run link, and Screenshots or video gets the same line. No comment will contain a line starting with `## `.
   2. Run both greps (the heading list and the count of 2 or more), then read the file to confirm each section has its prompt and that the two CI lines sit in the right sections.
   3. Commit with no attribution, push, and open the PR with the body filled in from the template's seven sections. Then run `gh pr view --json body` to confirm the headings, and report back in the ticket's format.
