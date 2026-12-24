// The window gets the existing tests an issue names before the user says yes to it, from the very text that
// yes is for: on a waiting ticket, whoever wrote its line, and on Alfred's drafts.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { alfredWorld, ticketBody } from "../../test-support/alfred-world.ts";
import { FAKE_REPO, issue } from "../../test-support/github-fake.ts";
import { startsWorld } from "../../test-support/starts-world.ts";
import { DOCS_TICKET } from "../../test-support/worker-fake.ts";
import { namedTests } from "../src/conductor/named-tests.ts";

const A = "engine/test/a.test.ts";
const B = "e2e/b.spec.ts";
const ONE = `**Changes tests:** \`${A}\`: it counts now`;
const BOTH = `${ONE}; \`${B}\`:\nthe button moved`;
const SHOWN = [
  { path: A, why: "it counts now" },
  { path: B, why: "the button moved" },
];

let close = async () => {};
afterEach(() => close());

const fixture = await readFile(join(import.meta.dirname, "fixtures/ticket-short.md"), "utf8");
const ticket = (line: string) => ({
  ...issue(7, DOCS_TICKET),
  body: fixture.replace("Can be undone.", `Can be undone.\n${line}`),
});

it("a waiting ticket shows them as its issue has them now, and those are what a yes okays", async () => {
  const w = await startsWorld(ticket(ONE));
  close = w.close;
  expect((await w.shown(7)).tests).toEqual(SHOWN.slice(0, 1));
  // Someone adds one on GitHub after it was filed: it is on show before the yes that covers it.
  w.github.issues = [ticket(BOTH)];
  await w.sync();
  expect((await w.shown(7)).tests).toEqual(SHOWN);
  expect((await w.approve(7)).status).toBe(200);
  const approved = w.inStore((store) => store.approvedBody(FAKE_REPO, 7)?.text);
  expect(namedTests(approved)).toEqual([A, B]);
  // And what they said yes to stays on show, whatever the issue says since.
  w.github.issues = [ticket("")];
  await w.sync();
  expect(await w.shown(7)).toMatchObject({ state: "approved", tests: SHOWN });
});

it("a waiting ticket says when its line can't be read, and has none without one", async () => {
  const w = await startsWorld(ticket(BOTH.replace("; ", ", ")));
  close = w.close;
  expect((await w.shown(7)).tests).toBeNull();
  w.github.issues = [ticket("")];
  await w.sync();
  expect(await w.shown(7)).not.toHaveProperty("tests");
});

it("they are plain text, and cut to a length, since anyone may have written them", async () => {
  const w = await startsWorld(ticket(`${ONE}\u202e\u001b[31m ${"x".repeat(9000)}`));
  close = w.close;
  const [one] = (await w.shown(7)).tests ?? [];
  expect(one?.why).toMatch(/^it counts now {2}\[31m x+…$/);
  expect(one?.why).toHaveLength(4000);
});

it("a line that is all marks and spaces is read at once", async () => {
  const w = await startsWorld(ticket(`${"* ".repeat(15_000)}\n${"\n".repeat(15_000)}`));
  close = w.close;
  // Characters `^` takes for the start of a line, which the marks before the line may be too.
  for (const mark of ["\u2028", "\u2029", "\r"]) {
    const started = performance.now();
    expect(namedTests(ticket(mark.repeat(60_000)).body)).toEqual([]);
    expect(performance.now() - started).toBeLessThan(1000);
  }
  const long = [`${ONE} ${"/".repeat(30_000)}`, `${ONE} ${"a/".repeat(15_000)}`];
  for (const line of long) expect(namedTests(ticket(line).body)).toEqual([A]);
  expect(await w.shown(7)).not.toHaveProperty("tests");
});

it("Alfred's drafts show them", async () => {
  const body = (reason: string) => `${ticketBody()}\n\n### Risk reason\nDocs.\n${reason}`;
  const drafts = [BOTH, ""].map((reason) => ({ title: "Say how to start", body: body(reason) }));
  const answer = { say: "Two tickets.", question: null, drafts };
  const a = await alfredWorld([{ answer }], { files: [A, B] });
  close = a.close;
  const { phase, drafts: shown } = await a.say("count in the title");
  expect(phase).toBe("drafted");
  expect(shown[0]?.tests).toEqual(SHOWN);
  expect(shown[1]).not.toHaveProperty("tests");
});
