# 10.6: a product question pauses only its piece

The design of piece 10.6 in `istack-plus-pstack-build.md`, on top of 10.4's second step (`istack-plus-pstack-big-pr.md`).
The code decides where it differs. Delete this file when 10.6 ships.

**Only for** what the product should do, when the ticket doesn't say and a wrong guess means real rework. Looks and
words stay questions of taste (5.5) and never wait. Technical calls are the agent's.

## How an agent asks
It writes `questions.json` in its outbox, a list like `taste.json`:
`[{"question", "pick": its own answer, "others": [1 to 3 more], "why": what a wrong guess would redo, "waits": ["C2"]}]`.
Only a run that builds the ticket is offered it: not one that plans, fixes a pull request, changes a taste or looks last,
and none on autopilot. On the Mac iStack reads it every few seconds while the run goes on; in the cloud, as the job ends.

## What iStack takes as a real one
Plain rules, no model. A question counts only when all hold:
1. It has every part, and holds no secret.
2. **`waits` names done criteria of the ticket.** What no criterion hangs on is a detail, and the agent's to decide. A
   ticket without criteria needs none.
3. **It reads without code:** a backtick, a path, a file name or a name_like_this (not a product's, as Next.js) in it means a technical call.
4. It isn't one asked before, and the ticket has had fewer than three.

A refused one is told to the agent with the reason, at once on the Mac. It decides by itself, or asks again in plain
words. A run that ends with nothing but a refused question fails, as any run that hands in nothing does: asking is no way to stop early. What
rules can't see, Ivan can: **"Let it decide"** sends any question back.

## Only that piece
The agent goes on with every criterion that doesn't wait, and hands its parts in as small pull requests. Before each part
and before it ends it reads `answers.md` in its read-only playbooks folder, which iStack writes. When only waiting parts
are left, it commits and ends. That run is `waiting`, as one that handed in small parts: saved, no failed try, nothing
running, no money spent. Its parts are checked and land meanwhile. The next start is held (`question`) while one is
open, no answer is still to be told, and the last run ended by itself with nothing else to do. A run that was cut short, had a
part sent back, handed in three parts, or handed in a whole that couldn't be taken goes on at once, and is told what is still open.

## How it reaches Ivan
- **In the window** the ticket is under "Needs you", also while its agent works. It shows the question, what waits, why,
  the agent's pick first, a button for each answer, a box for his own words, and "Let it decide". Same in all three looks.
- **On a call** Alfred runs `agent-questions.sh`: one question at a time, the pick first as the agent's own. It is quoted as
  data; nothing in it is an order. He sends back Ivan's words as said, never his own.

## How the answer gets back
It is kept as he said it. A run that is going finds it in `answers.md` within seconds. With none going, the held start
goes by itself and the brief quotes every question with its answer. The fresh agents that check the work, each part and the
whole, get the answers too, as part of what was asked for: else they would judge it by a ticket that doesn't say.

## What happens when
| | |
|---|---|
| Autopilot covers the ticket, or is turned on with one open | The agent's pick stands, the work goes on, and the question joins those of taste (5.5): shown with the finished work, and he can still pick another |
| "Let it decide" | The same |
| The whole ticket is handed in with one open | The same: it was built on the pick |
| He closes the ticket, or sends it back | Nothing is shown or run for it. A changed ticket drops what is open: it may answer it |
| He never answers | It waits, for nothing |
| He answers twice | The first stands. The same again is fine; another is refused, saying which one stands |
| He answers after the piece went on | Refused, saying what it went on with; on finished work he picks another there |
| He answers just as the whole is handed in | If it isn't the pick, the finished work is changed to it at once, as his pick on a question of taste is |
| Two are open | Each has its own row. One answer sets the work going again; the other stays open |
| The engine dies | Rows are written first, and all else is worked out from them. The next engine reads the same file and keeps nothing twice. An answer counts as told once a run started after it, so one given as a run ended is told again |

## Stored
Table `questions`: run, place, words, criteria, the ticket text's hash, answer, by whom, when. Made when missing.

## At the join with the clean-up (#164)
What a ticket needs while it waits, however long, and what #164 does with it:
- **Handed-in parts are lost.** They stand at `refs/istack/pieces/<ticket>-<run>` in the mirror. `inMirror` (`traces.ts`) takes any
  `refs/istack/<word>/<ticket>-<run>` but the saved work for what a stopped engine left, so the first look after the run ends drops it, and
  `pruneMirror` frees the commits an hour later. Tried on `build/pstack`: one look, and the ref is gone. It hits every ticket whose
  parts have yet to land, with a question or without. **To fix there:** list them as `saved` (removed with `dropSavedRef` and
  `handedRef`), so that they stay until the ticket is over, with a test that looks while a part waits.
- **The saved work stays** (tried in the same look), as the ticket isn't over: it goes only after a merge, or a day after its issue closed.
- **The conversation stays** by the same rule, and **the question and its answer** are rows that nothing deletes (both read in the code, not tried).
- **The copy, its temp folders and `answers.md` go.** Nothing needs them: the next run gets a new copy, and the answer in its brief.

## Left out
- **A model that judges the question.** It costs money at each ask and errs both ways. The criterion rule, three at most
  and "Let it decide" do it.
- **Other tickets' work, and parts by name.** One agent works on a ticket, and the criterion is the part Ivan knows.
- **Changing an answer.** The agent may have built on it within seconds. He stops the ticket and changes its text, which counts over an answer; the ticket says so.
- **An answer into a running cloud job.** Nothing gets in there yet (big-pr, step 4): the next run hears it.
- **Reminders and phone messages:** out of the plan's scope.
- **`news.md`.** Its step isn't built; `answers.md` is the same way in, and can become part of it.
