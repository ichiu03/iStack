// The brief's part on small pull requests: how a run hands them in, and what stays the engine's.
import { join } from "node:path";
import { playbooksDir, rightsFile } from "./claude-worker.ts";
import { piecesDir } from "./piece-take.ts";

/** Where iStack tells a run that works what became of them (piece-news.ts): among what the agent may only read. */
export const newsFile = (log: string) => join(playbooksDir(log), "news.md");

/** How many may wait for their answer before a run ends to hear it. */
export const MOST_HANDED = 3;

/** What a run that builds is told of them. `log` is where the agent has its outbox beside. */
export const piecesRule = (log: string): string => `## Small pull requests
A ticket becomes one big pull request. When its work has several parts that each stand by themselves and
leave everything working, hand each in as a small pull request on the way, so that it is checked and in
early. For a trivial change, or work that is one part, hand in none: ask for the big one alone, as above.
- Commit the parts one after another on your branch, as one line of commits: never amend, squash, rebase or
  merge one.
- After a part's last commit, with its tests passing, write with the Write tool \`${piecesDir(log)}/1.json\`,
  then \`2.json\` for the next, and so on: \`{"commit": "<the full id, by git rev-parse HEAD>", "title":
  "...", "body": "...", "checks": ["...", "..."]}\`. The checks are 1 to 20 sentences that each pass or fail,
  and say what works now: a fresh agent that didn't write the part runs them. Leave a file as it is once written.
- iStack does the rest while you go on: it opens each into the ticket's own branch, waits for CI, has it
  checked and lands it, the lowest first. You never push, open, stack, rebase, retarget, merge or land one
  yourself, and you wait for none, whatever a skill or playbook says of pull requests.
- Read \`${newsFile(log)}\` before each part, and once more right before you write a part's file, the big pull
  request's text, or end: what became of each is there, and what to put right. With no such file, nothing is yet.
- When one got a no, put it right in new commits on top, and say so in what you hand in next: \`"rights": [1]\` in
  a part's file names each part of this run it puts right. For the big pull request, write \`[1]\` to \`${rightsFile(log)}\`. Its
  check is told what was found. What names none while a no is open isn't looked at.
- End your run once ${MOST_HANDED} wait for their answer with more still to do: commit all you have. You go on in this
  conversation when they are answered, and hear what was sent back.
- When the whole ticket is done, ask for the big pull request as above, in the same run. The last part goes
  straight into it, with no file of its own.
`;
