# Ticket schema

A ticket has these sections and no others, under the headings of `.github/ISSUE_TEMPLATE/ticket.yml`.
The agent gets it plus `AGENTS.md`, nothing else, and "done" locks at the user's yes.

One file per ticket, `NN-<slug>.md`. `#T01` stands for draft 01 of the same folder until it is filed.
`file-drafts.sh` makes the labels from the draft's `type:`, which says what kind of work it is and stays out
of the text, and from these two lines:

Label sections: Risk=risk
Fixed labels: status:triage

```markdown
---
title: <imperative, names the outcome, e.g. Add rate limit to /login>
type: <feature | bugfix | refactor | chore | test | docs | research | migration>
---
### Goal
<One or two sentences: the end state someone sees.>

### Why
<What it is for, with links the agent needs, and the line `rough.sh` gives for each rough version or
measurement made for it.>

### Done criteria
- [ ] <Observable outcome>. Check: <the one command, test or real run that shows it. If the agent can't
  run it from its own branch, say who does and when. Research: the report, in `research_notes/`, and
  what it answers, as the agent is to write that instead of code>

### Proof wanted
<What the user wants to see once it is done, and of what: a video of the flow, the real output, a number
before and after, a page to click through. Research: the report.>

### Already known
<Leave this section out when there is nothing. What the user knows that the agent would have to find out,
then, only when there are any, a line or list each:>
Words: <each word of the project's, or that the user uses in their own way, and what they mean by it>
Decided: <each choice the user made, on how to build it too, and why when it is a big one>
Guesses: <what you settled yourself, for the user to correct>

### Limits
<Leave this section out when there are none. Only real ones: what to leave alone, what must stay as it is.>

### Risk
<low | medium | high: the highest match in `.istack/risk.yaml`; when unsure, go up a level>

### Risk reason
<The rule that matched.> <"Can be undone.", or the next line, only when it deletes data, deploys or
publishes, force-pushes, or messages other people. The engine looks for its first words:>
**Door:** one-way: <what can't be undone>
<Only when existing tests have to change, in one line. The user's yes covers a change to what is in
the files named here, and nothing else: no other test, and none deleted or renamed. Put all of them in
this line, each file by itself (no folder or pattern), with "; " between two:>
**Changes tests:** `<path from the repo's root>`: <why what it expects changes>; `<path>`: <why>

### Depends on
<What has to merge first: #T01, #123, or none. "needs the Mac: <what for>" when only the user's Mac will do.>
```
