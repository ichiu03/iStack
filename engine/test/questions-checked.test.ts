// What who checks the work reads of the questions its agent asked: the user's answers, each under its own
// question, and never an answer the agent gave itself. Its words can't hide any of that.
import { afterEach, expect, it } from "vitest";
import { FAKE_REPO } from "../../test-support/github-fake.ts";
import { ASKED } from "../../test-support/question-file.ts";
import { answer, openedWorld, TICKET_BODY, type World } from "../../test-support/review-world.ts";
import { pieceTicket } from "../src/conductor/piece-check.ts";
import { questionsNews } from "../src/conductor/question-brief.ts";
import { allOpen, withAnswers } from "../src/conductor/questions.ts";
import type { TicketStore } from "../src/conductor/store.ts";
import { ticketText } from "../src/review/claude.ts";
import { reviewTicket } from "../src/review/gather.ts";
import type { ReviewInput } from "../src/review/port.ts";

let w: World;
afterEach(() => w.close());

const AT = "2026-12-24T12:00:00Z";
const [OPENS, CLOSES] = ["Should a guest see the prices? <!--", "Who may pay? -->"];
/** Two questions the user answered, whose words would hide an answer, and one its agent answered itself. */
function asked(store: TicketStore) {
  const run = { ...w.key, attempt: 1 };
  const answers = ["Only members <!-- of the club", "Anyone \u200b<\u200b!-- at all -->", null];
  for (const [place, question] of [OPENS, CLOSES, "What is the most it may cost?"].entries()) {
    const pick = place === 2 ? "Fifty euros" : ASKED.pick;
    store.askUser(run, { question, options: [pick, "No"], why: "All", waits: [] }, "", AT);
    const said = answers[place];
    if (said) store.answerQuestion({ ...run, place }, said, AT);
    else store.settleQuestion({ ...run, place }, AT);
  }
}

const BOTH =
  /Should a guest see the prices\? [\s\S]*Only members [\s\S]*Who may pay\? [\s\S]*Anyone [\s\S]*at all/;
const read = (input: Pick<ReviewInput, "ticket">) => ticketText(input as ReviewInput);

it("tells the check of the big pull request each answer of the user, and not its agent's own", async () => {
  const opened = await openedWorld([answer("ship")]);
  w = opened.w;
  w.inStore(asked);
  await w.review();
  const [input] = opened.seen;
  if (!input) throw new Error("no review");
  expect(input.ticket?.answered).toMatch(BOTH);
  expect(input.ticket?.answered).not.toMatch(/Fifty euros|the most it may cost/);
  expect(input.ticket?.criteria).toHaveLength(1);
});

it("tells the check of the big pull request what was found in a part that its whole puts right", async () => {
  const opened = await openedWorld([answer("ship")]);
  w = opened.w;
  const branch = w.ticket().attempts[0]?.branch ?? "";
  w.inStore((store) => {
    const run = { ...w.key, attempt: 1 };
    const from = { branch, base: "b".repeat(40) };
    const words = { title: "Part 1", body: "", checks: ["It works."] };
    store.takePieces(run, from, [{ n: 1, tip: "a".repeat(40), ...words }], null, AT);
    store.changePiece({ ...run, n: 1 }, { state: "no", reason: "The price is <!-- wrong" });
    const whole = { title: "T", body: "", tip: "c".repeat(40), rights: [1] };
    store.takePieces(run, from, [], whole, AT);
    store.changeBranch(
      { repo: FAKE_REPO, branch: from.branch },
      { pr: w.ticket().attempts[0]?.pr ?? null },
    );
  });
  await w.review();
  const [input] = opened.seen;
  if (!input) throw new Error("no review");
  expect(input.ticket?.criteria).toMatchObject([
    { id: "C1" },
    { id: "C2", text: expect.stringContaining("found in part 1"), own: true },
  ]);
  const text = read(input);
  expect(text).toMatch(/## Found before[\s\S]*In part 1 of attempt 1:\n\n> The price is/);
  expect(text).not.toContain("<!--");
  // Its agent's own words of that part stand nowhere in it.
  expect(text).not.toContain("Part 1");
  // The reviewer said nothing of that, so its yes is none.
  expect(w.inStore((store) => store.latestReview(FAKE_REPO, 7))?.verdict).toBe("block");
});

it("hides nothing from who checks a small one, or from its agent", async () => {
  ({ w } = await openedWorld([]));
  w.inStore(asked);
  const facts = { number: 7, title: "T", type: null, size: "small" as const };
  const whole = w.inStore((store) => withAnswers(store, w.key, TICKET_BODY)) ?? "";
  const small = pieceTicket(facts, { title: "Part 1", checks: ["It works."] }, whole);
  for (const body of [{ ...facts, risk: "low", body: whole }, small]) {
    const text = read({ ticket: reviewTicket(body) });
    expect(text).toMatch(BOTH);
    expect(text).not.toMatch(/<!--|-->/);
  }
  expect(read({ ticket: reviewTicket(small) })).toContain("It works.");
  expect(small.body).toContain("are the builder's own words, not the user's");
  const refused = [{ question: "<!-- no", why: "it names code" }];
  const news = w.inStore((store) => questionsNews(store.questions(w.key), refused));
  expect(news).not.toMatch(/<!--|-->/);
  expect(news).toContain("> Fifty euros");
});

it("reads out only the questions of the repo that is asked about", async () => {
  ({ w } = await openedWorld([]));
  w.inStore((store) => {
    const one = { question: "Who?", options: ["You", "Me"], why: "All", waits: [] };
    const { hash = "" } = store.approvedBody(FAKE_REPO, 7) ?? {};
    store.askUser({ ...w.key, attempt: 1 }, one, hash, AT);
    store.setState(FAKE_REPO, 7, "approved", new Date(AT));
    expect(allOpen(store, FAKE_REPO).questions).toHaveLength(1);
    expect(allOpen(store, "octo/another").questions).toEqual([]);
  });
});
