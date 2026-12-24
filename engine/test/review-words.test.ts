// Why a review waits, didn't complete or paused all of them reaches the user in words: on the board,
// which the window shows, and in the report of what they missed. The store keeps what was said.
import { afterEach, expect, it } from "vitest";
import { FAKE_REPO } from "../../test-support/github-fake.ts";
import { homeIs } from "../../test-support/home.ts";
import { answer, openedWorld, PR, TICKET, type World } from "../../test-support/review-world.ts";
import { ROUTES } from "../src/api.ts";
import { reviewWords } from "../src/conductor/review-words.ts";
import { ReviewFailure } from "../src/review/port.ts";

const FLOW = { timeout: 60_000 };
const RAW = /Command failed|\/Users|error_max|exited|--json/;
const UNREACHED = "GitHub couldn't be reached, or didn't say why it refused";

let w: World;
afterEach(() => w?.close());

const report = async () => (await w.post(ROUTES.catchUp)).body.report;
const shown = async () => {
  const board = await w.board();
  return { ...board, ticket: board.tickets.find((one) => one.number === TICKET) };
};
/** A reviewer that ends as `readClaudeResult` and `runGroup` say claude did. */
const fails = (message: string, ofThisReview: boolean) => () => {
  throw new ReviewFailure(message, "fake-1", 5, ofThisReview);
};

it("while gh fails on the pull request", FLOW, async () => {
  ({ w } = await openedWorld([answer("ship")]));
  const raw = `Command failed: gh pr view ${PR} --json number,title -R ${FAKE_REPO}`;
  w.github.fail = (args) => {
    if (args.includes("view")) throw new Error(`${raw}\nerror connecting to api.github.com`);
  };
  await w.review();
  expect((await w.inReview())?.review_wait).toContain(raw); // as the store has it
  expect((await shown()).ticket?.run?.review_wait).toBe(UNREACHED);
  const { working } = await report();
  expect(working).toMatchObject([{ doing: `Its PR's review waits: ${UNREACHED}.` }]);
});

it.each([
  "Unexpected end of JSON input",
  "Unexpected token '<', \"<html>\" is not valid JSON",
  "the review of PR #7 didn't complete: Unexpected end of JSON input",
])("when GitHub's answer can't be read: %s", (said) => {
  expect(reviewWords(said)).toMatch(/^(?:the review .*: )?GitHub's answer couldn't be read$/);
});

it("when it hit its own limit, on the ticket that comes to the user", FLOW, async () => {
  ({ w } = await openedWorld([fails("claude ended error_max_budget_usd", true)]));
  await w.review();
  const why = `the review of PR #${PR} didn't complete: the review cost more than it may`;
  expect((await shown()).ticket).toMatchObject({ state: "needs_user", reason: why });
  expect(w.ticket().route?.reason).toContain("claude ended error_max_budget_usd");
  const { waiting } = await report();
  expect(waiting).toMatchObject([{ number: TICKET, for: "stopped", why }]);
});

it("when the reviewer can't run, on the pause of them all", FLOW, async () => {
  const said = "claude exited 1: no such file /Users/someone/.claude/x";
  ({ w } = await openedWorld([fails(said, false)]));
  await w.review();
  const why = "the reviewer ended with an error";
  expect((await w.shown()).reviews.why).toContain(said);
  expect((await shown()).reviews).toEqual({ state: "paused", why });
  const { waiting } = await report();
  expect(waiting).toMatchObject([{ for: "resume", why: expect.stringContaining(`(${why})`) }]);
});

const didNot = `the review of PR #${PR} didn't complete: `;
it.each([
  ["the review failed: claude ended error_max_turns", "the review took more steps than it may"],
  [
    "the review failed: claude ended error_max_structured_output_retries",
    "the reviewer gave no answer iStack can read",
  ],
  [
    "the review failed: claude ended success: Please run /login",
    "Claude Code isn't signed in on this Mac: run claude in a terminal and sign in",
  ],
  [
    "the review failed: claude exited 1: Invalid API key",
    "Claude Code isn't signed in on this Mac: run claude in a terminal and sign in",
  ],
  [
    "the review failed: claude ended success: You've hit your limit",
    "your Claude plan's limit is reached for now",
  ],
  ["the review failed: claude exited null: ", "the reviewer ended with an error"],
  ["the review failed: claude ended without a result", "the reviewer ended with an error"],
  [
    "the review failed: spawn claude ENOENT",
    "Claude Code couldn't be started: is it installed on this Mac?",
  ],
  ["spawn gh ENOENT", "GitHub's command, gh, isn't on this Mac"],
  [
    "it failed 3 times after the reviewer ran: Command failed: git -C /Users/someone/x fetch",
    `it failed 3 times after the reviewer ran: ${UNREACHED}`,
  ],
  [
    "the review failed: the review took over 20 min",
    "the review failed: the review took over 20 min",
  ],
  ["the review failed: no /Users/someone/x.diff", "the review failed: no a local file"],
])("puts what a tool said in words: %s", (raw, words) => {
  expect(reviewWords(raw)).toBe(words);
  expect(reviewWords(didNot + raw)).toBe(didNot + words);
  expect(words).not.toMatch(RAW);
});

it.each([
  "claude ended: Please run /login",
  `the review of PR #${PR} was blocked: its script says so when claude exited 1`,
  "the PR has conflicts, so CI won't run on it until its branch is updated",
  "size L: too big: split it",
])("leaves the engine's and a review's own words: %s", (text) => {
  expect(reviewWords(text)).toBe(text);
});

it.each([
  ["see /Users/Ann Lee/work/run.log, then", "see a local file, then"],
  ["cat /Users/Ann\\ Lee/My\\ Work/run.log failed", "cat a local file failed"],
  ['"file:///Users/Ann Lee/x" is gone', '"a local file" is gone'],
  ["it ran in /Users/Ann Lee.", "it ran in ~."],
  // Somebody else's folder starts the same, so only its look tells.
  ["in /Users/Ann Lee/x, not /Users/Ann Leeds/x", "in a local file, not a local file Leeds/x"],
])(
  "hides the home folder though its name holds a space, also as a shell writes it: %s",
  (said, shown) => {
    homeIs("/Users/Ann Lee");
    expect(reviewWords(said)).toBe(shown);
  },
);

it("the board hides that folder too", FLOW, async () => {
  ({ w } = await openedWorld([fails("no /Users/Ann Lee/x.diff", true)]));
  homeIs("/Users/Ann Lee");
  await w.review();
  const { ticket } = await shown();
  expect(ticket?.reason).toContain("no a local file");
  expect(ticket?.reason).not.toContain("Lee");
});
