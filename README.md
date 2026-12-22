# iStack

**A personal software factory that you stay in charge of.** You describe what you want. Coding agents
build it. Nothing runs without your yes, and no single tool owns the process.

![The line a ticket follows: Alfred drafts it, you file it, rules route it, you approve it, an agent works, CI proves it, you merge it](docs/images/workflow.png)

## One ticket, start to finish

Dark orange is your turn. Light is iStack's.

| | |
|:--|:--|
| ![A short chat with Alfred that ends in a drafted ticket with three done items](docs/images/1-file.png)<br>**1. Say it.** Alfred asks what's missing and drafts the ticket. You file it. | ![A waiting ticket showing its agent, effort, budget and routing reason, with Approve and Send back](docs/images/2-approve.png)<br>**2. Approve it.** See the agent, budget and reason. Change any of them. |
| ![A running ticket with the agent's live log](docs/images/3-work.png)<br>**3. Watch it work.** In a private clone, never your checkout. | ![Three done items checked against evidence: two proven, one unproven](docs/images/4-prove.png)<br>**4. See the proof.** Evidence comes from CI. A claim without any is marked unproven. |
| ![A ticket in review, ready for you, with one item to look at](docs/images/5-merge.png)<br>**5. Merge it.** Only you do. iStack has no code that merges. | ![The ledger: tickets shipped, review minutes, dollars and revert rate](docs/images/6-ledger.png)<br>**6. Know the cost.** Your minutes and dollars per shipped ticket. |

<sub>Real app screens with sample data, except step 1, which is an illustration: Alfred runs in Claude Code for now.</sub>

## Hard stops

| When | What happens |
|:--|:--|
| A run reaches 1.5 times its budget | It is stopped |
| The day reaches $200 | No new runs start |
| A ticket fails twice | It comes back to you |
| A ticket changes after you approved it | It needs a new yes |
| An agent edits an existing test | The PR fails until you approve the change |
| A secret is in the work | Nothing is pushed |

The amounts are yours to set in [`.istack/agents.yaml`](.istack/agents.yaml).

## Swap any tool

![Each step is a socket. Claude Code, Claude and GitHub are plugged in today; Codex, Devin, other reviewers, Jira and other hosts are not connected yet](docs/images/adapters.png)

Tickets never name a vendor, and every routing rule has a fallback. A new agent needs
[an adapter](engine/src/conductor/worker.ts) and a rule. The tracker and code host don't have that
interface yet.

## Get started

You need Node 26, pnpm 12, git, and the [GitHub CLI](https://cli.github.com) and
[Claude Code](https://code.claude.com/docs), both signed in.

```sh
git clone https://github.com/ichiu03/iStack.git
cd iStack
pnpm install
pnpm start
```

Type `/alfred` and your idea in Claude Code. Then press **Sync**, **Approve** and **Run** in the app.

<details>
<summary><b>Use it on another repository</b></summary>

iStack works on one repository at a time, set by `repo:` in `.istack/agents.yaml`. The other repository
also needs iStack's ticket labels and the workflows in `.github/workflows/`.

</details>

## Status

Early, and built with its own process. AI review of each PR is built but off by default. A
[benchmark](docs/plans/benchmark-v1.md) against plain Claude Code is built but has no result yet, so
there is no evidence that iStack beats it.

[Vision](docs/vision.md) · [Architecture and known gaps](docs/architecture.md) · [Proof from real runs](docs/proof/) · [Research](reports/iStack%20software%20factory%20landscape.md)
