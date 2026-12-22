# iStack

**A personal software factory that you stay in charge of.** Describe what you want, out loud or in
text. iStack turns it into clear tickets, sends each one to a coding agent, and brings back a pull
request with proof. No agent starts until you say yes, and only you merge.

It is built so that no single tool owns the process. Agents and reviewers plug in through small
adapters, tickets never name a vendor, and the rules that choose between agents live in a file you
can edit.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/approvals-dark.png">
  <img src="docs/images/approvals-light.png" width="760" alt="The approval screen: a ticket waiting for a yes, showing its agent, effort, budget and why it was sent there, with Approve and Send back buttons">
</picture>

*The approval screen, with test tickets. Each one shows the agent, the effort, the budget and why it was routed that way.*

## Why it exists

Writing code is no longer the slow part. The slow parts are knowing what you want, telling whether
the work really does it, and still understanding your own codebase afterwards. iStack spends its
effort there, and is meant to keep you a hands-on engineer rather than a rubber stamp.

It is for one engineer working with several strong coding agents. It is a personal tool, not a
product or a hosted service: it runs on your own machine, with your own GitHub and agent accounts.

## How it works

```mermaid
flowchart LR
  idea([Your idea]) --> alfred[Alfred<br/>drafts tickets]
  alfred --> file{{You file}}
  file --> route[Conductor<br/>picks an agent]
  route --> yes{{You approve and run}}
  yes --> agent[Agent works<br/>in a private clone]
  agent --> checks[CI and guards<br/>gather proof]
  checks --> merge{{You merge}}
  yes -. send back .-> file
  agent -. two failures .-> yes

  classDef you fill:#bb3e0b,stroke:#bb3e0b,color:#ffffff
  class file,yes,merge you
```

1. **Alfred** takes your request, asks questions only when something is missing, and pushes back
   when he disagrees. He drafts tickets with a goal, a reason and a testable definition of done.
2. **The conductor** matches each ticket against your routing rules, then proposes an agent, a
   model, an effort level and a budget, with the reason in plain words.
3. **An agent** does the work in its own private copy of the code, never in your checkout.
4. **CI, not the agent,** produces the proof. A done check lines it up against the ticket, item by item.
5. **The ledger** records what each attempt cost and how it ended.

## You stay in control

**These wait for you**

| Decision | What you can do |
|---|---|
| Filing a ticket | Read the drafts first. Nothing reaches GitHub until you confirm. |
| Starting work | Approve, send back, or change the agent, model or effort. Then press Run. |
| Changing an existing test | The PR fails its check until you add the `tests-approved` label. Your approval covers the commit you saw, not later changes to its tests. |
| Merging | You do it, on GitHub. iStack has no code that merges. |

**These stop the work without you having to watch**

- **Budgets.** Small tickets get 45 minutes and $10, medium ones 120 minutes and $25. A run is stopped
  at 1.5 times its budget, and no new run starts past $200 a day. All of these are settings.
- **Two failures.** After the second failed attempt, the ticket comes back to you.
- **Changed tickets.** If a ticket's text or labels change after you approved it, it won't start
  until you approve it again.
- **Secrets.** Everything a run would push is scanned first. A match fails the run before anything leaves.

## Any tool, at any step

The rest of iStack talks to each tool through one narrow interface, so replacing a tool means
writing an adapter, not rebuilding the process. That is the design. Today there is one adapter
behind each interface that exists, and GitHub is still wired in directly:

| Step | Works with today | Swapping it |
|---|---|---|
| Coding agent | Claude Code | **Interface built.** Codex is in the registry but has no adapter yet, so its work goes to the fallback. Devin is registered and switched off. |
| AI reviewer | Claude | **Interface built.** Any reviewer that returns the common result format fits. |
| Usage and cost | Claude Code transcripts | **Interface built.** One reader per agent. |
| Ticket tracker | GitHub Issues | **Designed, not built:** [Jira and a local store](docs/design/tracker-port.md). |
| Code host and CI | GitHub and GitHub Actions | **A goal,** with no interface yet. |

Routing is plain rules in [`.istack/agents.yaml`](.istack/agents.yaml). The first match wins and every
rule names a fallback, so switching an agent off reroutes its tickets instead of blocking them:

```yaml
- name: small-mechanical-to-cheap
  match: {size: S, type: [chore, docs, test]}
  agent: codex
  model: cheap
  fallback: {agent: claude-code, model: default}
```

To add an agent, write its adapter
([`worker.ts`](engine/src/conductor/worker.ts) is the interface), add it to
[`workers.ts`](engine/src/conductor/workers.ts) and the registry, and give it a rule.
`pnpm conductor check` tells you if something is missing.

## What a run can touch

A Claude Code run gets a private clone, a short list of allowed actions, and a sandbox around its
shell commands: they can write only to the run's own folders and reach only the npm registry. It has
no GitHub login. When it finishes, iStack checks the commits, pushes one branch and opens the PR itself.

The sandbox limits a misbehaving agent but isn't a hard boundary. For example, the agent's web tools run
outside it. The known gaps are listed in [the architecture notes](docs/architecture.md), under "Runs".

## Where it stands

iStack is early, and it is being built with its own process.

| | |
|---|---|
| **Working** | Alfred (as a Claude Code skill), ticket sync and routing, approvals, budgeted runs, the test-change guard, CI proof on PRs, the done check, the ledger, the Mac app |
| **Built, off by default** | Automatic AI review of each PR, with up to two rounds of fixes (`review.enabled`) |
| **Built, no result yet** | A benchmark against plain Claude Code on the same tickets. Until it has run, there is no evidence that iStack beats it. |
| **Not built** | Adapters for other agents and trackers, and Alfred inside the app |

## Get started

You need Node 26, pnpm 12, git, the [GitHub CLI](https://cli.github.com) and
[Claude Code](https://code.claude.com/docs), with the last two signed in.

```sh
git clone https://github.com/ichiu03/iStack.git
cd iStack
pnpm install
pnpm start        # builds, then opens the app and its local engine
```

Then:

1. Open Claude Code in this folder and type `/alfred`, followed by what you want.
2. Confirm his drafts, and he files them as GitHub issues.
3. In the app, press **Sync**, read the route, then **Approve** and **Run**.
4. Review the pull request and its proof, and merge it if you're happy.

iStack works on one repository at a time, named by `repo:` in `.istack/agents.yaml`. It is set to this
one. Another repository also needs iStack's ticket labels and the workflows in `.github/workflows/`,
which the PR checks depend on.

<details>
<summary><b>More commands</b></summary>

| Command | What it does |
|---|---|
| `pnpm ledger report --window 7d` | Your review minutes and dollars per shipped ticket, and the revert rate |
| `pnpm done-check --pr <n>` | Checks a PR against its ticket, without a model |
| `pnpm review --pr <n>` | Runs the AI reviewer on a PR and prints the result |
| `pnpm conductor check` | Checks the agent registry and its rules |
| `pnpm package` | Builds `iStack.app` for Apple silicon |
| `pnpm test`, `pnpm e2e`, `pnpm lint` | Unit tests, app tests, lint and types |

</details>

## Read more

- [Vision](docs/vision.md): why it exists, what success looks like, and what it will not become
- [Architecture](docs/architecture.md): how the parts fit, and the rules they keep
- [Agent registry](.istack/agents.yaml) and [risk levels](.istack/risk.yaml): the settings you own
- [Proof](docs/proof/): real runs and screenshots, one folder per feature
- [Research](reports/iStack%20software%20factory%20landscape.md): the survey behind the design
