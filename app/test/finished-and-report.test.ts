// The report of what the user missed and the ticket itself say the same of how finished work was
// checked, over the engine that gives the window both.
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it } from "vitest";
import type { EvidencePage } from "../../engine/src/api.ts";
import { type MergeWorld, mergeWorld } from "../../test-support/merge-world.ts";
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
const DONE = "the definition of done";

it.each([
  [1, 1, `${PASSED}.`, `${PASSED} when iStack last looked.`],
  [1, 0, "but its definition of done isn't proven.", "wasn't proven when iStack last looked."],
  [3, 2, `but 1 of 3 parts of ${DONE} isn't proven.`, "wasn't proven when iStack last looked."],
  [3, 1, `but 2 of 3 parts of ${DONE} aren't proven.`, "weren't proven when iStack last looked."],
])("of %i parts, %i proven, they say the same", FLOW, async (count, proven, now, last) => {
  m = await mergeWorld();
  define(count, proven);
  await m.w.review();
  const said = await reportSays();
  expect(said).toContain(now);
  const ticket = await ticketSays(await m.w.evidence());
  expect(ticket).toBe(`Explain it. ${said}`); // the pull request's title first
  m.offline();
  const before = await reportSays();
  expect(before).toContain(last);
  expect(await ticketSays(null)).toBe(before);
});
