// A kind of mistake the final check found on two tickets is offered as a check, as one the user corrected twice
// is. See docs/architecture.md, "Corrections".
import { afterEach, describe, expect, it } from "vitest";
import { type AlfredWorld, alfredWorld, drafts, REPO } from "../../test-support/alfred-world.ts";
import { type MergeWorld, mergeWorld } from "../../test-support/merge-world.ts";
import { pushLog } from "../../test-support/mistakes-log.ts";
import { onPlant, plantedWorld } from "../../test-support/planted-world.ts";
import { seededReview, seedInReview } from "../../test-support/review-seed.ts";
import { answer } from "../../test-support/review-world.ts";
import { kindsFound } from "../src/alfred/found-twice.ts";
import { ROUTES } from "../src/api.ts";
import type { TicketStore } from "../src/conductor/store.ts";
import { readRows } from "../src/mistakes.ts";
import { checkSystem } from "../src/review/check-words.ts";
import type { ReviewInput } from "../src/review/port.ts";
import type { Finding, ReviewResult } from "../src/review/result.ts";

let a: AlfredWorld;
let m: { close(): Promise<unknown> } | undefined;
afterEach(async () => {
  await a?.close();
  await m?.close();
  m = undefined;
});

/** The world, closed when the test ends. */
async function opened<T extends { close(): Promise<unknown> }>(world: Promise<T>): Promise<T> {
  const open = await world;
  m = open;
  return open;
}

const KIND = "utc-day-shown-as-local";
const mistake = (title: string, more: Partial<Finding> = {}): Finding => ({
  ...{ file: "app/day.ts", line: 3, severity: "major", title, category: KIND },
  body: "What was done: x\nWhat happened: y\nWhat should have happened: The user's own day.\nCommand: z",
  ...more,
});

/** The final check sent ticket `number` back for these. */
function sentBack(
  store: TicketStore,
  { repo, dir, number }: { repo: string; dir: string; number: number },
  findings: Finding[],
  ran: ReviewResult["ran"] | null = { commands: 2, dropped: 0 },
): ReviewResult {
  seedInReview(store, repo, dir, number, `Ticket ${number}`);
  const claim = seededReview(repo, number, String(number).padStart(40, "a"));
  store.startReview({ ...claim, base: "main" }, 0);
  const result = {
    ...{ verdict: "fix", findings, criteria: [], summary: "" },
    ...{ adapter: "fresh-agent", model: "m", costUsd: 1, ...(ran && { ran }) },
  } as unknown as ReviewResult;
  const ended_at = new Date(Date.parse(claim.started_at) + number).toISOString();
  store.endReview(claim, { result, comment: "", usd: 1, ended_at });
  return result;
}

/** What a filing script asks of the repo's labels. */
const LABELS =
  "type:docs type:chore status:triage risk:low risk:medium complexity:low complexity:medium size:S";
const open = async (log = true) => {
  a = await alfredWorld([], { labels: LABELS.split(" ") });
  if (log) await pushLog(a.w.checkout, []);
};
/** What the user is shown after a request of theirs is filed. */
const filed = async () => {
  await a.answer([{ answer: drafts("A thing") }]);
  await a.say("this");
  return (await a.fileIt()).now;
};
const put = (...all: [number, Finding[]][]) =>
  a.store((store) => {
    for (const [number, findings] of all)
      sentBack(store, { repo: REPO, dir: a.w.dir, number }, findings);
  });

describe("a kind of mistake the final check found on two tickets", () => {
  it("is offered as a check, with both cases, which go in the log with it", async () => {
    await open();
    put([21, [mistake("The day is wrong.")]], [22, [mistake("So is this <b>day</b>.")]]);
    const { phase, messages, drafts: made } = await filed();
    expect(phase).toBe("drafted");
    const said = messages[0]?.text ?? "";
    expect(said).toContain("The final check may have found the same kind of mistake on two");
    expect(said).toMatch(/1\. .*on #21: The day is wrong\.[\s\S]*2\. .*on #22: So is this ‹b›day/);
    expect(made[0]?.title).toBe("Add a check for: utc day shown as local");
    expect(made[0]?.reasoning).toContain("The final check found it on two tickets");
    const rows = readRows(made[0]?.body ?? "");
    expect(rows.map(({ by }) => by)).toEqual([
      ...["the final check, on #21", "the final check, on #22"],
    ]);
    expect(rows[0]?.what).toContain("In `app/day.ts`. Fix: The user's own day.");
    await a.fileIt();
    expect(a.store((store) => store.corrections(REPO)).map(({ tickets }) => tickets)).toEqual([
      ...[[42], [42]],
    ]);
  });

  it("is asked about once, also when the user says that they aren't the same", async () => {
    await open();
    put([21, [mistake("One.")]], [22, [mistake("Two.")]]);
    await filed();
    await a.after(ROUTES.alfredCancel, { request: (await a.state()).request });
    put([23, [mistake("Three.")]]);
    expect((await filed()).phase).toBe("filed");
  });

  it.each([
    ["only one ticket had it, twice", [[21, [mistake("One."), mistake("Two.")]]]],
    [
      "the kinds differ",
      [
        [21, [mistake("One.")]],
        [22, [mistake("Two.", { category: "x" })]],
      ],
    ],
    [
      "one was small",
      [
        [21, [mistake("One.")]],
        [22, [mistake("Two.", { severity: "minor" })]],
      ],
    ],
    [
      "they are the engine's own words",
      [21, 22].map((number) => [number, [mistake("Red.", { category: "ci-failure" })]]),
    ],
    [
      "one can't be said in public",
      [
        [21, [mistake("One.")]],
        [22, [mistake("It is in /Users/someone/work.")]],
      ],
    ],
  ] as [string, [number, Finding[]][]][])("isn't offered when %s", async (_, all) => {
    await open();
    put(...all);
    expect((await filed()).phase).toBe("filed");
  });

  it.each([
    ["was only read, and no run showed it", false],
    ["is one its builder disputes", true],
  ])("isn't offered when one %s", async (_, disputed) => {
    await open();
    put([21, [mistake("One.")]]);
    a.store((store) => {
      const key = { repo: REPO, number: 22 };
      const back = { ...key, dir: a.w.dir };
      const review = sentBack(store, back, [mistake("Two.")], disputed ? undefined : null);
      const said = { attempt: 1, head: "b".repeat(40), at: "then", words: "It is right." };
      if (disputed) store.keepDispute(key, { ...said, review });
    });
    expect((await filed()).phase).toBe("filed");
  });

  it("isn't offered in a repo that keeps no log", async () => {
    await open(false);
    put([21, [mistake("One.")]], [22, [mistake("Two.")]]);
    expect((await filed()).phase).toBe("filed");
  });

  it("is named to the next checker once, the newest last", async () => {
    await open();
    const other = mistake("Other.", { category: "lost-write" });
    put([21, [mistake("One.")]], [22, [other]], [23, [mistake("Two.")]]);
    expect(a.store((store) => kindsFound(store, REPO))).toEqual(["lost-write", KIND]);
  });

  it("is told of a planted change as well, or that would show it is one", async () => {
    const before = async ({ w }: MergeWorld) => {
      const back = { repo: w.key.repo, dir: w.dir, number: 21 };
      w.inStore((store) => sentBack(store, back, [mistake("The day is wrong.")]));
    };
    const { plant, seen } = await opened(plantedWorld([onPlant("fix")], { before }));
    await plant();
    expect(seen.map(({ kinds }) => kinds)).toEqual([[KIND], [KIND]]);
  }, 60_000);

  it("is what a checker calls the same kind by, on any ticket of that repo", async () => {
    const { w, seen } = await opened(mergeWorld([answer("ship")]));
    const back = { repo: w.key.repo, dir: w.dir, number: 21 };
    w.inStore((store) => sentBack(store, back, [mistake("The day is wrong.")]));
    await w.review();
    const [input] = seen;
    expect(input?.kinds).toEqual([KIND]);
    const told = checkSystem(input as ReviewInput).replace(/\s+/g, " ");
    expect(told).toContain(`Found in this repo before: \`${KIND}\`. Take one of these`);
    expect(told).toContain("so closely that one type, lint rule or test could stop");
  }, 60_000);
});
