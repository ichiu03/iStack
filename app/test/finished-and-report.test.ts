// The report of what the user missed and the ticket itself say the same of how finished work was
// checked, over the engine that gives the window both.
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it } from "vitest";
import type { EvidencePage } from "../../engine/src/api.ts";
import { type MergeWorld, mergeWorld } from "../../test-support/merge-world.ts";
import { answer } from "../../test-support/review-world.ts";
import { finished } from "../src/window/core-finished.ts";
import { firstState, proofKey } from "../src/window/core-state.ts";

const FLOW = { timeout: 60_000 };

let m: MergeWorld;
afterEach(() => m.close());

/** What the ticket says, with `page` as its proof, or before GitHub has answered. */
async function ticketSays(page: EvidencePage | null) {
  const board = await m.w.board();
  const [ticket] = board.tickets;
  if (!ticket) throw new Error("no ticket");
  const state = { ...firstState(), board };
  if (page) state.proofs.set(proofKey(ticket) ?? "", { state: "read", page, error: null, at: 0 });
  return finished(ticket, state);
}

/** Has the approved ticket list `count` parts, of which its pull request proves the first `proven`. */
function define(count: number, proven: number) {
  const parts = Array.from({ length: count }, (_, i) => i + 1);
  const listed = parts.map((n) => `- [ ] Part ${n}. Check: \`pnpm test\``).join("\n");
  const db = new DatabaseSync(m.w.file("conductor.db"));
  const set = "approved_text = replace(text, :was, :now), text = replace(text, :was, :now)";
  db.prepare(`UPDATE bodies SET ${set}`).run({
    was: "- [ ] The page explains it. Check: `pnpm test`",
    now: listed,
  });
  db.close();
  const rows = parts.map((n) => `- C${n} ${n > proven ? "it is covered" : "`pnpm test`"}`);
  const { pr } = m.w.github;
  pr.body = pr.body.replace(/^- C1 .*/m, rows.join("\n"));
}

const reportSays = async () => (await m.catchUp()).waiting[0]?.why ?? "nothing";

const PASSED = "Its checks and its review passed";

it("of 1 parts, 1 proven, they say the same", FLOW, async () => {
  m = await mergeWorld();
  define(1, 1);
  await m.w.review();
  const said = await reportSays();
  expect(said).toContain(`${PASSED}.`);
  const ticket = await ticketSays(await m.w.evidence());
  expect(ticket).toBe(`Explain it. ${said}`); // the pull request's title first
  m.offline();
  const before = await reportSays();
  expect(before).toContain(`${PASSED} when iStack last looked.`);
  expect(await ticketSays(null)).toBe(before);
});

it.each([
  [1, 0, "C1 is"],
  [3, 2, "C3 is"],
  [3, 1, "C2 and C3 are"],
])(
  "of %i parts, %i proven, both stop it for the user and name the rest",
  FLOW,
  async (count, proven, open) => {
    m = await mergeWorld();
    define(count, proven);
    await m.w.review();
    const board = await m.w.board();
    const [ticket] = board.tickets;
    expect(ticket).toMatchObject({ category: "needs_yes", state: "needs_user" });
    expect(await ticketSays(await m.w.evidence())).toBeNull(); // it isn't finished work
    for (const said of [await reportSays(), ticket?.route?.reason ?? ""]) {
      expect(said).toContain(`${open} unproven: its row names no test file`);
    }
  },
);

it(
  "name every part nobody proved, what makes it safe first, when there are many",
  FLOW,
  async () => {
    const safety = {
      status: "unproven" as const,
      fact: "One engine.",
      why: "a second may run. ".repeat(20),
    };
    m = await mergeWorld([answer("ship", [], { safety })]);
    define(5, 0);
    await m.w.review();
    const [ticket] = (await m.w.board()).tickets;
    for (const said of [await reportSays(), ticket?.route?.reason ?? ""]) {
      expect(said).toMatch(
        /what makes it safe is unproven: a second .*; C1 to C5 are unproven: its row/,
      );
    }
  },
);
