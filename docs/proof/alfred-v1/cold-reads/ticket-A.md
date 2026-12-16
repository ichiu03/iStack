# Independent cold read: ticket A

A fresh `claude -p` session in a clean clone (main for A, C2, D; the alfred-v1 branch for B and C1), given only the ticket text and the readiness checklist, read-only tools. Cost reported: $0.27.

1. **Yes, I can start now.** Nothing blocks it and there are no dependencies. I checked Layer 5 in `docs/plans/layer-goals.md` and found no conflict. The seven sections match its template list. "Not available until CI exists" also fits Layer 5's rule that screenshots come from CI and not from the agent. `.github/` doesn't exist yet, so this really is a single new file.

2. **Questions for the user: none.** Two small points, both wording choices the ticket says to push through, so I'll treat them as assumptions:
   - **Done criteria, last check:** a Markdown table needs a `|---|` separator row under the header. I'll count that row as part of the "table header row" that survives once comments are stripped.
   - **Working setup:** I'll use the branch name `chore/pr-template`. "Branch from main and target main" means I commit and open the PR myself.

3. **Readiness score (my own):**
   - 1 Met: the Goal describes what someone sees when they open a PR, and Why explains the purpose (review from proof, anti-gaming).
   - 2 Met: each criterion is something you can see, mostly through git, grep or perl output.
   - 3 Met: every criterion has a Check, and there is no extra review step.
   - 4 Met: In and Out are both listed, including the paths not to touch (`docs/`, `.claude/`, issue templates, CI).
   - 5 Met: it's a new file, written as I see fit within the criteria.
   - 6 Met: effort is set to low, and there are no IMPORTANT/MUST/CRITICAL boosters.
   - 7 Met: 45 min, $10, lean "finish fast".
   - 8 Met: it says when to stop and report (a clash with Layer 5, or touching a second file), what to push through (wording), and that no approval is needed beyond normal PR review.
   - 9 Met: `docs/plans/layer-goals.md` and `docs/vision.md` both exist on `main`, decisions are listed with who made them, and there is no step script.
   - 10 Met: it says subagents aren't worth it, and why (one mechanical file).
   - 11 Met: every check runs locally with git, grep and perl. No merge, secret or deploy is needed.
   - 12 Met: the rules carry reasons (repo is public, so no employer names; no CI because that comes later). The base-branch rule has no stated reason, but it needs none.
   - 13 Met: the report format is given (two-line result, proof table, files, open items, doc notes).
   - **Total: 13/13**

4. **First three steps:**
   1. Create the branch `chore/pr-template` from `main`.
   2. Write `.github/pull_request_template.md` with the seven `##` headings in order. Only these survive with comments stripped:
      - under "What and why": a two-line summary placeholder and `Closes #<issue>`
      - under "Proof": the table header `| Criterion | Proof | Kind | Result |` and its separator row

      All other guidance goes inside `<!-- -->`. That includes the Kind and Result values, "inconclusive never counts as a pass", "None" for test changes, and "Not available until CI exists" for the CI link and for screenshots.
   3. Run the three checks (`git diff --name-only main...HEAD`, `grep -n '^## '`, the perl comment-strip) and read each section against the criteria. Then commit and open the PR against `main`.
