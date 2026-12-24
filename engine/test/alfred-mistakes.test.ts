// The user's corrections through Alfred: each is a row for docs/mistakes.md in the ticket it came with,
// and the second of a kind is a draft ticket for a check. Nothing is written before the user's yes.
import { homedir } from "node:os";
import { afterEach, expect, it } from "vitest";
import type { ClaudeTurn } from "../../test-support/alfred-claude-cli.ts";
import {
  type AlfredWorld,
  alfredWorld,
  drafts,
  issue,
  question,
  REPO,
  ticketBody,
} from "../../test-support/alfred-world.ts";
import { pushLog } from "../../test-support/mistakes-log.ts";
import { ROUTES } from "../src/api.ts";
import { readRows, rowLine } from "../src/mistakes.ts";

const OLD = {
  ...{ date: "2026-12-20", what: "A test slept for a second. In `engine/test`. Fix: wait for it." },
  ...{ by: "the user, sending back #3", check: "none yet: the first of its kind" },
};
const LABELS = ["docs", "chore"].map((type) => `type:${type}`);
const SET = ["status:triage", "risk:low", "risk:medium", "complexity:low", "complexity:medium"];
const COMMENT = "Dana at Initech hates this: no sleeping in tests!!";
const mistake = (over = {}) => ({
  ...{ what: "A new test waits with a fixed sleep.", fix: "wait for the thing itself" },
  ...{ kind: "sleeps in tests", files: ["engine/test/a.test.ts"], ticket: null, like: null },
  ...over,
});
const ROW =
  "| 2026-12-23 | A new test waits with a fixed sleep. In `engine/test/a.test.ts`. Fix: wait for the thing itself | the user, sending back #7 | none yet: the first of its kind |";
const DONE = "`docs/mistakes.md` ends with the rows under Why, word for word.";
const key = { repo: REPO, number: 7 };
const changed = (over = {}): ClaudeTurn => ({
  answer: { ...drafts("Wait for it"), mistake: mistake(over) },
});

let a: AlfredWorld;
afterEach(() => a.close());

/** Alfred on a repo whose log is `log` (null: it keeps none), with ticket #7 sent back. */
async function world(turns: ClaudeTurn[], log: string[] | null = [rowLine(OLD)]) {
  a = await alfredWorld(turns, {
    ...{ issues: [issue(7)], labels: [...LABELS, ...SET, "size:S"] },
    deps: { now: () => new Date("2026-12-23T12:00:00Z") },
  });
  if (log) await pushLog(a.w.checkout, log);
  const { conductorSync, conductorRoute, conductorSendBack } = ROUTES;
  for (const path of [conductorSync, conductorRoute, conductorSendBack]) await a.call(path, key);
}
const sendBack = async () => (await a.after(ROUTES.alfredRevise, { ...key, text: COMMENT })).now;
const writes = async () => (await a.count("issue create")) + (await a.count("issue edit"));
const issues = async () => (await a.github()).issues;

it("a ticket sent back carries the mistake to its worker as a row of the log, once the user says yes", async () => {
  await world([changed()]);
  const [draft] = (await sendBack()).drafts;
  expect(draft?.reasoning).toContain(ROW); // the user sees the whole row before their yes
  expect(draft?.done.at(-1)?.text).toBe(DONE);
  expect(await writes()).toBe(0);
  expect((await a.fileIt()).now).toMatchObject({ phase: "filed", filed: [7] });
  const [{ body = "" } = {}] = await issues();
  expect(body).toBe(draft?.body);
  expect(readRows(body)).toEqual(readRows(ROW));
  expect(body).not.toMatch(/Dana|Initech/); // never the user's own words
});

it("a changed plan is a correction too, and its row names the ticket the draft became", async () => {
  await world([{ answer: drafts("Add a test") }, changed()]);
  await a.say("add a test");
  const now = await a.more(COMMENT);
  expect(now.drafts[0]?.reasoning).toContain("the user, changing the plan for #T01");
  await a.fileIt();
  const filed = (await issues()).at(-1);
  expect(filed?.body).toContain(`the user, changing the plan for #${filed?.number} |`);
});

it('"log this" alone is one small ticket for the row, which no reader is paid to read', async () => {
  await world([{ answer: { ...drafts(), mistake: mistake({ ticket: 12 }) } }]);
  const now = await a.say(`log this: ${COMMENT}`);
  expect(now).toMatchObject({
    phase: "drafted",
    drafts: [{ title: "Log a mistake: sleeps in tests" }],
  });
  expect(now.drafts[0]?.reasoning).toContain("| the user, on #12 |");
  expect(await a.readerCalls()).toEqual([]);
  expect(await writes()).toBe(0);
  await a.fileIt();
  expect((await issues()).at(-1)?.labels).toContain("type:docs");
});

it("the row keeps to the repo's own files and this Mac out of it, on one line", async () => {
  const files = ["engine/test", "/etc/passwd", "../other", "a`b"];
  await world([changed({ what: `It read ${homedir()}/x and /tmp/y.\nA | b.`, files })]);
  const [row] = readRows((await sendBack()).drafts[0]?.body ?? "");
  expect(row?.what).toBe(
    "It read a local file and a local file A | b. In `engine/test`. Fix: wait for the thing itself",
  );
});

it("a mistake that holds a secret goes back to him, and none of it is kept", async () => {
  const token = `gh${"p"}_${"A1b2C3d4E5".repeat(4)}`;
  await world([changed({ fix: `use ${token}` }), changed()]);
  const now = await sendBack();
  expect(now.drafts[0]?.reasoning).toContain(ROW);
  expect((await a.claudeCalls())[1]?.stdin).toContain('"mistake" holds what looks like');
  expect(JSON.stringify(now)).not.toContain(token);
});

it("a repo with no log gets no row, and he isn't asked for one", async () => {
  await world([changed()], null);
  expect((await sendBack()).drafts[0]?.body).toBe(ticketBody());
  const [call] = await a.claudeCalls();
  expect(JSON.stringify(call?.args)).not.toContain("mistake is made twice");
  expect(call?.stdin).not.toContain("mistakes logged");
});

it("asks about a repeat with both cases side by side, and files a check only on the user's yes", async () => {
  await world([changed({ like: 1 })]);
  const { request } = await sendBack();
  expect((await a.claudeCalls())[0]?.stdin).toContain(OLD.what);
  await a.fileIt();
  const now = await a.state();
  expect(now).toMatchObject({ phase: "drafted", filed: [], revises: null });
  expect(now.request).not.toBe(request);
  const said = now.messages[0]?.text ?? "";
  expect(said).toContain("Changed #7.");
  expect(said).toContain(`1. 2026-12-20, the user, sending back #3: ${OLD.what}`);
  expect(said).toContain("2. 2026-12-23, the user, sending back #7: A new test waits");
  const [check] = now.drafts;
  expect(check?.title).toBe("Add a check for: sleeps in tests");
  expect(check?.reasoning).toContain(OLD.what);
  expect(check?.done[1]?.text).toContain("fails on the real mistake, as it was made in case 2");
  expect(check?.body).toContain("### Depends on\n#7");
  // Advice, and pstack's own files, are not what it changes.
  expect(check?.reasoning).toMatch(
    /Out of scope: .*AGENTS\.md.*a skill or a playbook.*vendor\/pstack/,
  );
  expect(await a.count("issue create")).toBe(0);

  expect((await a.fileIt()).now).toMatchObject({ phase: "filed" });
  expect(await a.count("issue create")).toBe(1);
  expect((await issues()).at(-1)?.labels).toContain("type:chore");
});

it("a match the user turns down leaves nothing but the row", async () => {
  await world([changed({ like: 1 })]);
  await sendBack();
  await a.fileIt();
  const { request } = await a.state();
  expect((await a.after(ROUTES.alfredCancel, { request })).now.phase).toBe("cancelled");
  expect(await a.count("issue create")).toBe(0);
  expect((await issues())[0]?.body).toContain("| the user, sending back #7 |");
});

it("a first case that isn't merged yet counts, and a number he makes up is no match", async () => {
  await world([{ answer: { ...drafts(), mistake: mistake({ like: 9 }) } }], []);
  await a.say("log this");
  await a.fileIt();
  expect((await a.state()).phase).toBe("filed"); // nothing to ask: 9 is no logged mistake
  await a.answer([{ answer: { ...drafts(), mistake: mistake({ like: 1 }) } }]);
  const now = await a.say("log this");
  expect(now.drafts[0]?.title).toBe("Add a check for: sleeps in tests");
  // Both cases, and the second's row for the same worker to log.
  expect(now.drafts[0]?.reasoning.match(/A new test waits with a fixed sleep/g)).toHaveLength(3);
});

it("what a fresh reader finds loses no correction, and he is told of it so it isn't logged twice", async () => {
  await world([changed(), { answer: question("Which test?") }, changed()]);
  await a.reader({ answer: { gaps: ["1: which test?"] } });
  expect((await sendBack()).phase).toBe("asking");
  await a.answer([{ answer: { ...drafts("Wait for it"), mistake: null } }]);
  const now = await a.more("a.test.ts");
  expect((await a.claudeCalls()).at(-1)?.stdin).toContain("Logged with these drafts already");
  expect(readRows(now.drafts[0]?.body ?? "")).toHaveLength(1);
});
