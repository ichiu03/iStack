# iStack on top of pstack

Status: all eight layers agreed 2026-12-23, and approved to build the same night. The reviewers'
suggestions, and what was done with each, are under "What the three reviews suggested".

## Ask
Use pstack and its playbooks, with Alfred's front end, delegation and ticketing. pstack is the base at
every layer; Alfred's principles steer it. Alfred is a voice call. Everything stays tool-neutral.
And don't make the agents do too much: follow "Unhobbling agent harnesses"
(https://claude.dev/blog/unhobbling-agent-harnesses/) at every layer.

## Changed 2026-12-24 (this wins over anything below)
Decided with me in another chat that day; the numbers are its rows. "My reading" is the orchestrator's, until I
say otherwise.

- **pstack does the work (1, 2, 13).** Every worker starts with the whole of pstack loaded and picks its own
  playbook. The lead hands code to helpers the way pstack does; helpers that write at the same time each get
  their own copy (built 2026-12-27: "Helpers side by side" in `docs/architecture.md`). One page of iStack rules wins where they clash. Always the newest pstack; an update that fails
  a smoke test isn't taken.
- **Money (3).** The daily limit is the only one. No time or money limit per ticket or per check. At the limit,
  running work is saved and paused, and goes on when there is room. An agent that goes quiet is still noticed.
- **Model (4).** Opus 5.6 at medium effort for every role. Each role's model and effort can be changed in
  settings.
- **Tickets (5, 6).** Bigger ones, one for each result that could ship by itself; pstack splits the work. A ticket
  holds the goal, checks that pass or fail, the proof I want, what I already know, and real limits. Never how to
  build it. Alfred asks me what proof I want. My reading: risk and "waits for" stay, as the engine needs them; size
  and complexity go.
- **One big PR for each ticket, made of small ones (7, 10).** The ticket has a branch. A small PR goes into it once
  CI passes and a pstack verifier that didn't write it says yes. The big one goes to `main`. Each small PR is
  pushed when done, work is saved every few minutes, and the next try goes on from there.
- **Low and medium risk merge by themselves once proven (8).** High risk waits for me, once for each ticket, on
  the big PR. Risk comes from the files the big PR really changed. A trivial change skips pstack, not the checks,
  and goes straight through when CI passes. The agent says what is trivial; anything on the high-risk list still
  comes to me. Autopilot stays as built. My reading: a high-risk plan still waits for my okay (layer 3) until I say
  it needn't.
- **Questions (9).** A real product question pauses that piece and comes to me through Alfred, and the rest goes
  on. Technical choices are the agent's. My reading: on autopilot it picks an answer and shows it, as built.
- **One review page for each ticket (11).** What was built, a way to try it, proof for each check, the risky parts.
  It times me, and iStack counts the approvals later fixed or undone.
- **An outside reviewer (12)** checks the big PR when I have one (CodeRabbit, Greptile or Codex), else a fresh Claude.
- **Playwright for every worker (14)**, so it can open and click through any app.
- **The first real project (15)** is a new web app in a private repo of its own, so iStack has to work on
  a second repo first.
- **The benchmark (16)** gets two or three big tickets.
- **Comments (17):** pstack's rule for old code too, later, one folder at a time. Markdown sparingly.

Not changed: the locked done criteria and tests, new tests failing on the old code, hidden checks, the hunt for
dodges, planted passes, the group for risky work, undoing a broken merge, what always asks me, two failed tries,
the cloud, the page's four parts, the catch-up and the decision log.

## How the two fit
pstack is the brain: its rules and way of thinking decide how work is understood, done and proven. It
works inside iStack's ticket system, which decides what gets worked on, who gets it, and what needs my
yes. Where they clash, the ticket system's limits and approvals win.

I think of it as a software factory, but more like a Michelin-star restaurant, with a head chef and sous
chefs.

## The rule for every layer
A line gets into iStack only if the agent would do worse without it. Before adding one, ask:
1. Would the agent do this unprompted? Then leave it out.
2. Is it a fact, a choice of mine, a permission or a real limit? Keep it, with when it applies and why.
3. Is it a list of steps? Replace it with the goal, the reason and what done means, unless the order
   matters.
4. Is it a check? One check on the finished work, against its criteria. A failure goes back with the
   specific reason, a limited number of times.
5. Does it force another agent? Offer it and say when it pays. Never require it by default.

## Layer 1: the conversation (answered 2026-12-23)
pstack's default: say the goal back and start; settle what a run can settle; ask only about choices no
run can settle; stop only for what can't be undone.

Alfred changes that:
- He waits for my okay before work starts.
- He grills me on the choices that are mine, until none is open.
- He lets me finish a brain dump, then lists the separate jobs in it.
- On a call he asks one question at a time. When I'm typing, he uses a checklist.
- He recommends an answer with each question. On a big choice he asks for my view first, then gives his.
- He speaks up when a request goes against the vision.
- He teaches me an expert word when it would change what gets built.

Skips the grilling, but still needs my go: wording and typos, clear bugs, tweaks to what I'm viewing,
research questions, repeats of past jobs. Small new features do not skip it.

Written down: every answer, on the ticket; my project's words; big decisions and why; his guesses,
marked as guesses. Not chosen: ideas we ruled out, my exact words.

When I hang up: unfinished drafts wait, measuring carries on, rough versions get finished, and open
questions wait on screen so I can answer them by typing. The next call opens where we stopped. Not
chosen: a notification.

## Layer 2: the ticket (answered 2026-12-23)
*Changed 2026-12-24: bigger tickets, no size or complexity, and the proof I want on each. See the top.*

pstack's default: no tickets; a plan split into small changes, each proven on its own.

On every ticket: goal and why; what done means, with one check each; risk and the reason; what it waits
for; size, for time and money limits; complexity (low, medium or high). Everything else comes off,
including the 13-point self-score, the likely files and a speed test on every ticket.

How Alfred writes them: one change per ticket; small jobs get short tickets; he says each one back in a
sentence before I say yes; a rough version he built is attached; one fresh reader checks it, once; he
never says how to build it unless I decided that. Not chosen: one yes for a whole batch.

When an agent finds a ticket wrong or impossible: it comes to me with the reason, it doesn't count as a
failed try, and Alfred brings a fixed draft. Small gaps that can be undone: decide and note it. Other
problems it spots become new drafts.

What's out of scope, my decisions and his guesses stay on the ticket, inside "goal and why" when there
are any, not as sections of their own (settled on the call).

To solve when building: the risk check reads the likely-files list before a ticket is filed. With the
list gone, risk has to be checked against the files the finished change really touched.

## Layer 3: handing out work (answered 2026-12-23)
*Changed 2026-12-24: helpers write code, Opus 5.6 at medium effort whatever the ticket. See the top.*

pstack's default: a lead agent hands nearly every step to helpers, on strong settings, with a fresh
helper for each round of fixes.

- **Who:** Claude does every ticket for now. The complexity score sets how hard it thinks. The ticket
  says in one line who has it and why, and I can swap it. Once about 100 tickets are finished, results
  can change the picks.
- **Splitting:** one agent owns a ticket from start to finish and fixes its own failed checks, since it
  remembers what it tried. Helpers only when the job is big enough to pay off. Alfred offers to try
  several versions only when a choice is costly to undo; he names the cost and I say yes.
- **Side by side:** approved tickets run in parallel as much as they can. Each one, and each helper that
  writes code, gets its own cloud session or its own copy on the Mac, never a shared one (pstack's
  separate-before-serializing-shared-state). Likely clashes wait their turn. So does a ticket that waits
  for another, or that needs the Mac while the Mac is full.
- **Starting:** my yes to a low or medium-risk ticket starts it, with no second yes. On a high-risk
  ticket the agent writes its plan first and waits for my okay before building. Everything pauses at my
  daily money limit, and I can hold or stop any ticket.
- **Where:** in the cloud by default; on the Mac only when the job needs it, such as Xcode.
- **Cleaning up:** when a ticket merges, iStack deletes that agent's copy from the Mac, and asks me first
  if it holds unsaved work. pstack's worktree-cleanup playbook handles older leftovers and simulators
  when I ask for it.
- **For layer 5:** whoever wrote the code never has the final say on whether it passes.

Not chosen: running the first real ticket on the Mac. So the engine has to be able to start agents in the
cloud before the first real ticket. Today it starts them only on the Mac, two at a time
(`.istack/agents.yaml`). My call: as many at once as possible. In the cloud there's no fixed number; only
my Claude plan's usage and the daily money limit hold it back. The Mac keeps a small limit.

## Layer 4: doing the work (answered 2026-12-23)
- My rule, said on a call: every pstack playbook is available (22 in v0.15.51). iStack hands over the one
  that fits the ticket; the agent can open another when the work calls for it. Only the one in use is
  loaded, so having all of them costs nothing extra.
- My call: playbooks keep pstack's own steps, not a goal-only rewrite.
- Where a step clashes with what I've already decided, my decision wins: the agent that owns
  the ticket does the fix itself instead of handing it to a helper, and building several versions is
  offered, never forced. *(Changed 2026-12-24, see the top.)*
- Every agent works by these pstack rules: fix the cause, not the symptom; make the smallest change that
  does the job; no fixes that only might help; small steps, each one working; delete what the change
  replaces; when it touches data, running it twice does no harm.
- On these: "if they're all from pstack, just yes."
  *(2026-12-27: "Remove." The brief no longer repeats them, as every run has pstack whole, which says them itself.)*
- A high-risk plan tells me two things: what could break, and how it will be proven.
- When an agent hits a choice (pstack's way): if it can be undone, it decides and writes down why. If
  it's about taste or can't be undone, it asks me and keeps working on the rest.
- When it gets stuck (iStack's rule, over pstack's no limit): after two failed tries it stops and tells
  me why. If time or money runs out, it saves its work. *(Changed 2026-12-24, see the top.)*
- My call: building several versions and picking the best (pstack's arena) stays as a skill that can be
  used, never a required step, because it costs several times as much.
- My call: keep pstack's comment-deleting agent (`no-comments`).
- My call: keep the other pstack habits too: the agent names the rules it followed, and fills in the
  planning worksheet on features.
- My call: autopilot is an option I can turn on. While it's on, it overrides my approvals and merges by
  itself; while it's off, they apply as normal. Layer 6 says what still asks me.

## Layer 5: verifying (answered 2026-12-23)
My call, on a call 2026-12-23: use pstack's verification, all of it. That means:
- The agent that wrote the change proves it on the real app first. Inconclusive is not a pass.
- One fresh agent that didn't write the code then runs the change the way a user would, before against
  after, and posts PASS, PASS+NOTES or FAIL on the PR (pstack's shipping playbook). Passing CI is not a
  verdict.
- A group of fresh agents tries to break it (`interrogate`, `swarm`) when a design is contested or the
  ticket is high risk, whether or not autopilot is on.
- A problem counts only if the agent ran something that shows it happening.
- Each project gets a skill that starts, drives and checks its real app, kept up to date
  (`create-verification-skill`, `maintain-verification-skill`), and a decision log (`show-me-your-work`).
- This replaces iStack's reviewer as the final check: today it only reads the code and can't run anything.
- My rule: on every finished ticket I can always see what happens and what makes it done, and try it
  myself. For each "what done means" line, the ticket shows how it was checked and what came out.
  - An app or page: a "try it" button opens it with the change in it, and says what to click and what
    should happen.
  - The command line: the exact command to run, and the output it should give.
  - Something with nothing to see: the check that ran, before and after.
  The evidence comes from pstack's verification skill, which captures screenshots, terminal output or
  responses, whichever fits. The button is iStack's.
- Repro first, from pstack's prompting guide, which I pointed to. For a bug, the agent shows it happening
  on today's version before it changes anything. If it can't make it happen, it says so and stops. Then
  it fixes it and shows the same steps working.
- The proof is something I can look at: a video of the flow, the real command output, the stored value, or
  a number before and after. For an app, that's a video of the bug and a video of the fix. Each ticket's
  "what done means" can pass or fail, and says which proof to show.
- Also part of pstack's verification: tests check what a user would notice, not how the code is built
  (`principle-test-behavior-not-implementation`); the one fact a change is safe because of gets proven by
  running it (`blast-radius`); and code where a rare timing bug would cost the most can be checked
  mathematically (`create-formal-verification-skill`), only where that pays off.
- My rule: agents must not get around a check instead of passing it. I've noticed Opus 5.5 and 5.6 do
  this: shaping the code so a check can't fail, or sidestepping a test.

How we stop it (agreed on the call). Telling an agent not to cheat isn't enough, so the builder never
controls what judges it:
1. "What done means" locks when I say yes to the ticket. The agent can't reword it.
2. Existing tests stay locked: iStack's `test-guard` already blocks a change to one until I approve it.
   It doesn't catch weak new tests or code written to slip past a test. The next three do.
3. Every new test must fail on the old code. A script checks that, not the agent.
4. The fresh agent writes its own checks from the ticket, and the builder never sees them.
5. The fresh agent also hunts for dodges: answers written in by hand, code that behaves differently under
   test, hidden errors, skipped tests. Finding one is a FAIL, and I'm told.
6. "I couldn't do this" and "I couldn't prove it" are allowed answers, so there's less reason to fake a
   pass. iStack plants a fake pass now and then to see whether the fresh agent catches it.

## Layer 6: merging and approvals (answered 2026-12-23)
From my earlier ticks: only risky merges need my yes, so low and medium-risk work merges by itself once
the fresh agent passes it. *(Said again 2026-12-24, for the big PR.)*

My call for when autopilot is on: high-risk work merges too, once the group of fresh
agents passes it. Two things still ask me: anything that can't be undone, such as deleting data, and
changes to existing tests. Otherwise it keeps going without me.

Each change is checked against the latest code right before it goes in (pstack). If something still
breaks after merging, iStack takes that change back out, tells me, and sends it back to the same agent.

For the rest of merging: do whatever pstack does. So a fix that loosens a check needs a fresh agent's
proof and a second sign-off, and a switched-off check always gets switched back on (`autopilot-full`).

## Layer 7: the screen (answered 2026-12-23)
One page, four parts, in this order: what needs me, who's working on what, finished work to try, and new
tickets forming while we talk. When I come back, a catch-up says in plain words what changed and what's
waiting on me (pstack's `ketchup`; `ketchup-video` makes it a short video).

I asked for a button that turns the daily money limit off. There isn't one: it's `daily_cap_usd: 200` in
`.istack/agents.yaml`. To build: a switch on the screen, on by default, with the amount beside it. It says
whether runs use my Claude plan or cost real money, since that can differ in the cloud.

## Layer 8: overnight and learning (answered 2026-12-23)
- My rule: once I say go, agents don't stop to ask me things. They take the best answer they can find,
  write down what they chose and why, and keep going (pstack's `principle-never-block-on-the-human`).
- Saying go, or that I'm going to bed, turns autopilot on. Approved tickets keep going all night.
- The two things that always need my yes (layer 6) don't hold anything up: the agent does all the work it
  safely can, leaves that part ready as a draft, and moves on. New ideas become drafts too.
- iStack's limits still hold: the daily money limit, and a ticket stops after two failed tries while the
  others carry on. pstack's overnight run has neither.
- Every decision goes in a log (`show-me-your-work`), and the catch-up is ready when I'm back.
- Each time I correct an agent, the mistake becomes a check it can't get past (`correct`, `reflect`).

Already ticked, before we went layer by layer: my yes is still needed for new tickets, plans for risky
work, merging risky work, and changes to existing tests. While autopilot is on, layer 6 replaces this for
risky plans and merges.

## What the "too much" audit found, by layer (2026-12-23)
Read, not run: every saving here is a guess until it's measured. Each item is a proposal for when we
reach its layer. A pstack bug fix loads about 9,300 words across four agents; one worker with the
playbook and three principles would need about 900.

- **2 Ticket:** about 17 sections, and a 13-row self-score the worker re-reads. Alfred scored all five
  trial drafts 13/13; independent scores were 11 to 13. pstack wants unit, live and performance proof on
  every PR; one named check per criterion does the job.
- **3 Handing out:** pstack hands off every fix, and each helper reloads its whole 1,700-word front door.
  Leave both out. The `migration-to-codex` rule can never match.
- **4 Doing the work:** keep pstack's proof rules and "reproduce first". Leave out the mandatory
  bake-off, the comment-deleting agent and naming principles in replies. A bake-off stays as an offer
  for choices that are expensive to undo. (I turned down the middle two: layer 4 keeps both.)
- **4, bugs in iStack today:** a worker's "this ticket is broken" never reaches me: it counts as a
  failure and offers a retry (`brief.ts`). `AGENTS.md` tells workers to run e2e, which they can't.
- **5 Verifying:** keep pstack's method whole: run the real thing, inconclusive is not a pass, only a
  finding a run proves survives. One check per finished change, not a swarm. (I kept the group for
  contested designs, high risk and autopilot: layer 5.)
- **6 Merging:** after red CI the fixer gets a step's name but not its error. The reviewer must file a
  major finding for anything it can't prove, which forces another round. It never sees the ticket's
  "Decisions already made".
- **8 Overnight:** pstack's run has no time or money limit and says a plateau is not a stop. Keep
  iStack's limits and its stop after two failed tries. Leave out the second-vendor log review.

## Vision lines this changed (approved 2026-12-23)
- Non-goal "Duplex real-time voice in v1": Alfred would be a voice call.
- Goal "Alfred: reframes every request, then grills": five kinds of job would skip the grilling.
- "I approve the plan for medium and high risk": layer 3 asks for a plan only on high risk.
- "High-risk ones reach me with a plan I approved": with autopilot on, the group's pass replaces that.

## What the three reviews suggested (2026-12-23)
Three fresh agents read this plan: one against pstack, one for how the whole flow holds together, one
against the unhobbling repo. All three said it mostly holds. Nothing they said changed a decision of mine
without being listed here.

**Taken, because they fill a gap or follow what I already said:**
- *A yes means one ticket.* A yes or a go on a ticket starts that ticket, and it stops asking questions.
  Autopilot turns on only by name or when I say I'm going to bed, covers the tickets approved by then,
  shows on screen, and ends when they finish or I turn it off. All three raised this: as written, a go on
  a typo could have let risky work merge by itself.
- *What a failed try is.* A finished attempt that fails its check, or a run that ends with nothing to
  show. A crash, a clash with another ticket, an outside failure and an experiment that was measured and
  undone don't count. After the second, the agent tests the assumption both fixes shared, once, and
  reports that.
- *Clean-up work.* A test that captures behaviour that must stay the same passes on the old code by
  design, so for those the script checks that it fails on a deliberately broken copy instead.
- *After a FAIL* the builder hears what was done, what happened and what should have happened. It never
  sees the check's code.
- *A PASS belongs to the exact change that was checked.* If `main` moved, it is tested again only when
  the new code could affect it (pstack).
- *Unproven blocks a merge.* Today only "unmet" does, which breaks "inconclusive is not a pass".
- *What always asks me* is pstack's list by name: deleting data, deploys, force-pushing a shared branch,
  messages to other people. Plus changes to existing tests.
- *Can't be undone* gets marked on the ticket and confirmed against the finished change. Either can
  raise it; only I can lower it.
- *Hard-to-see bugs:* force the bug to show before giving up on it (pstack's bug-fix step 1).
- *No playbook fits:* use pstack's `figure-it-out`.
- *A short "in iStack" note* sits on top of each playbook: who does which step here, whose PR headings
  win, which Cursor-only steps to skip. The playbooks themselves stay word for word.
- *Corrections:* logged the first time, made into a check the second (what pstack's `correct` really
  says). Edits to skills wait as drafts.
- *Clashes* are found from the files each branch really changed, since the likely-files list is gone.
- *Who runs the kitchen:* plain rules in iStack decide merge order, clashes and stuck tickets. A fresh
  agent is called only when something needs judgement.
- *The checker keeps the old reviewer's safety job:* the PR is untrusted, planted instructions get
  reported, and the change runs without my logins.
- *Files that set the limits and the risk rules* get the same lock as tests.
- *Work saved as it goes*, and an agent that goes quiet is noticed.

**Seven that went against something I chose. I answered each on a call, 2026-12-23:**
1. The group checks only risky or contested tickets, autopilot or not. Everything else gets the one fresh
   agent. *Yes.* This replaces "or autopilot is on" in layer 5.
2. Limit the comment-deleting agent to new comments. *No: whatever pstack says*, so `no-comments` runs as
   written.
3. The planning worksheet only when several agents write code. *No, for the same reason:* pstack's way, on
   every feature.
4. iStack may undo a broken merge by itself, even though that removes the tests the merge added. *Yes*, only
   as an exact undo of that one merge.
5. My yes to a ticket covers the existing tests Alfred names as changing. *Yes*, exactly those; any other
   still waits for me.
6. How-it-looks work waits for me to try it before it merges. *No.*
7. After about 20 feature tickets, compare pstack's steps with a goal-only version. *Yes*, with pstack's
   Eval playbook.

I also said yes to the vision edits and to new risk rules: merging, money limits, sign-in, secrets, deleting
data and the checking agents are always high risk, only high risk needs a plan, and the old line that nothing
merges by itself until January is gone. Agents run on GitHub's machines, on my Claude plan.

## Log
- 2026-12-23: Layer 1 answered. The "don't do too much" rule added for every layer.
- 2026-12-23: On a call, added two hang-up rules: next call opens where we stopped, open questions wait on
  screen.
- 2026-12-23: Layer 2 answered. pstack is the brain, working within the ticket system's rules.
- 2026-12-23: Layer 3 answered, partly on a call.
- 2026-12-23: Layer 4 answered on a call. pstack's playbooks and habits stay as they are, except where
  they clash with layers 1 to 3.
- 2026-12-23: Layer 5 answered on a call. All of pstack's verification, plus safeguards against agents
  dodging checks and a way for me to try every finished ticket.
- 2026-12-23: Layer 6 answered on a call. Autopilot is a switch; two things always ask me.
- 2026-12-23: Layer 7 answered on a call.
- 2026-12-23: Layer 8 answered on a call. Once I say go, agents don't wait on questions.
- 2026-12-23: My go, on a call at bedtime: build it overnight, with no daily money limit for this build.
  What layer 6 says always needs my yes still does.
- 2026-12-23: Three reviews in. Suggestions sorted into taken and waiting for me.
- 2026-12-23: Answered the seven open suggestions, and approved the vision edits and risk rules, on a call.
- 2026-12-24: Seventeen decisions from another chat with me taken in, at the top.
- 2026-12-27: Helpers wrote one at a time until now, which was chosen without me. My words: "Honestly I'd prefer parallel work
  when possible. But i don't want it to cause bugs". Built so: parts that touch no file in common go side by side, two or three at
  once, each in its own copy, and are joined one at a time; anything else goes one after another.
