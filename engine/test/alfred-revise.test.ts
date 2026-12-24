// A ticket sent back to the user, changed through Alfred: written to its issue only on their yes, and
// only over the text he read, then routed again.
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  type AlfredWorld,
  alfredWorld,
  drafts,
  issue,
  REPO,
  ticketBody,
} from "../../test-support/alfred-world.ts";
import { ROUTES } from "../src/api.ts";

const changed = ticketBody({ Goal: "The README says how to stop.", Size: "M" });
const answer = {
  ...drafts("Say how to stop"),
  drafts: [{ title: "Say how to stop", body: changed }],
};
const key = { repo: REPO, number: 7 };
let a: AlfredWorld;

beforeEach(async () => {
  a = await alfredWorld([{ answer }], { issues: [issue(7)] });
  await a.call(ROUTES.conductorSync, {});
  await a.call(ROUTES.conductorRoute, {});
  await a.call(ROUTES.conductorSendBack, key);
});
afterEach(() => a.close());

const revise = async () =>
  (await a.after(ROUTES.alfredRevise, { ...key, text: "say how to stop instead" })).now;
const onGithub = async () => (await a.github()).issues[0];
const ticket = () => a.store((store) => store.routedTicket(REPO, 7));
/** The user edits the issue on GitHub. */
const editIssue = (body: string) => a.setGithub({ issues: [issue(7, { body })] });

it("drafts the change, writes it after the yes, and brings the ticket back to Needs your yes", async () => {
  const now = await revise();
  expect(now).toMatchObject({
    ...{ phase: "drafted", revises: key },
    drafts: [{ title: "Say how to stop", number: 7, goal: "The README says how to stop." }],
  });
  expect(now.drafts[0]?.body).toBe(changed); // exactly what is written: no mark on an old issue
  expect((await a.claudeCalls())[0]?.stdin).toContain("The README says how to start.");
  expect(await onGithub()).toEqual(issue(7));
  expect(ticket()?.state).toBe("needs_user");

  expect((await a.fileIt()).now).toMatchObject({ phase: "filed", filed: [7], error: null });
  expect(await onGithub()).toMatchObject({ title: "Say how to stop", body: changed });
  expect((await onGithub())?.labels.sort()).toEqual([
    ...["complexity:low", "risk:low", "size:M", "status:triage", "type:docs"],
  ]);
  expect(ticket()).toMatchObject({
    state: "awaiting_approval",
    size: "M",
    title: "Say how to stop",
  });
  expect(a.store((store) => store.body(REPO, 7)?.text)).toBe(changed);
  expect(await a.count("issue create")).toBe(0);
});

it("never writes over an edit made on GitHub since he read it", async () => {
  await revise();
  await editIssue("What I wrote on GitHub.");
  const { now } = await a.fileIt();
  expect(now).toMatchObject({ phase: "drafted", filed: [] });
  expect(now.error).toContain("edited on GitHub since Alfred read it");
  expect((await onGithub())?.body).toBe("What I wrote on GitHub.");
  expect(ticket()?.state).toBe("needs_user");

  // Told to look again, he reads the new text, and the change made from that can be written.
  expect(await a.more("look at it again")).toMatchObject({ phase: "drafted", error: null });
  expect((await a.claudeCalls())[1]?.stdin).toContain("What I wrote on GitHub.");
  expect((await a.fileIt()).now).toMatchObject({ phase: "filed" });
});

it("drafts kept after he failed on newer text are still checked against the text they came from", async () => {
  await revise();
  await editIssue("What I wrote on GitHub.");
  await a.answer([{ answer }, { result: { is_error: true, subtype: "error_during_execution" } }]);
  const kept = await a.more("look at it again");
  expect(kept).toMatchObject({ phase: "drafted", drafts: [{ title: "Say how to stop" }] });
  expect(kept.error).toBe(
    "The drafts are as they were: Alfred stopped without an answer. Try again.",
  );
  await a.fileIt();
  expect((await onGithub())?.body).toBe("What I wrote on GitHub.");
});

it("a change that was written before something failed isn't written again", async () => {
  const { request, version } = await revise();
  // GitHub takes the edit, and then can't be read.
  const edited = async () => (await a.count("issue edit")) > 0;
  const gh = a.gh;
  const flaky = a.newAlfred({
    gh: async (args) => ((await edited()) ? Promise.reject(new Error("offline")) : gh(args)),
  });
  await flaky.file({ request, version });
  await flaky.idle();
  expect(await a.state()).toMatchObject({ phase: "drafted", filed: [7] });
  expect(ticket()?.state).toBe("needs_user");
  expect((await a.fileIt()).now).toMatchObject({ phase: "filed", filed: [7] });
  expect(await a.count("issue edit")).toBe(1);
  expect(ticket()?.state).toBe("awaiting_approval");
});

it("once the change is written, a later note on GitHub is kept and the ticket still comes back", async () => {
  await revise();
  // GitHub takes the edit, and then can't be read back.
  const { request, version } = await a.state();
  const gone = a.newAlfred({
    gh: async (args) => {
      if ((await a.count("issue edit")) > 0) throw new Error("offline");
      return a.gh(args);
    },
  });
  await gone.file({ request, version });
  await gone.idle();
  await editIssue(`${changed}\n\nMy note.`);
  expect((await a.fileIt()).now).toMatchObject({ phase: "filed", filed: [7], error: null });
  expect((await onGithub())?.body).toContain("My note.");
  expect(await a.count("issue edit")).toBe(1);
  expect(ticket()?.state).toBe("awaiting_approval");
});

/** The issue with its risk label raised by hand, its text still saying low. */
const raised = (over = {}) => {
  const labels = issue(7).labels.map((label) => label.replace("risk:low", "risk:high"));
  return a.setGithub({ issues: [issue(7, { labels, ...over })] });
};

it("a label the user set on GitHub outlives a change to the rest, and he is told of it", async () => {
  await raised();
  await revise();
  expect((await a.claudeCalls())[0]?.stdin).toContain("something else than its text for Risk.");
  expect((await a.fileIt()).now).toMatchObject({ phase: "filed", error: null });
  expect((await onGithub())?.labels.sort()).toEqual([
    ...["complexity:low", "risk:high", "size:M", "status:triage", "type:docs"],
  ]);
  expect(ticket()?.risk).toBe("high");
});

it("a label changed on GitHub since he read it is an edit: nothing is written", async () => {
  await revise();
  await raised();
  const { now } = await a.fileIt();
  expect(now).toMatchObject({ phase: "drafted", filed: [] });
  expect(now.error).toContain("Nothing was changed: #7 was edited on GitHub since Alfred read it");
  expect(await a.count("issue edit")).toBe(0);
  // Nor when an earlier try had written the text and not the labels.
  await raised({ title: "Say how to stop", body: changed });
  expect((await a.fileIt()).now.error).toContain("Its labels weren't changed");
  expect((await onGithub())?.labels).toContain("risk:high");
});

it("a try that wrote the text but not the labels is finished by the next", async () => {
  await revise();
  await a.setGithub({ issues: [issue(7, { title: "Say how to stop", body: changed })] });
  expect((await a.fileIt()).now).toMatchObject({ phase: "filed" });
  expect((await onGithub())?.labels).toContain("size:M");
});

it("never writes over a title changed on GitHub since he read it", async () => {
  await revise();
  await a.setGithub({ issues: [issue(7, { title: "My title" })] });
  expect((await a.fileIt()).now.error).toContain("edited on GitHub since Alfred read it");
  expect((await onGithub())?.title).toBe("My title");
});

it("waits for the request he is on: its drafts stay", async () => {
  const before = await a.say("something else");
  const refused = await a.call(ROUTES.alfredRevise, { ...key, text: "change it" });
  expect(refused).toMatchObject({
    status: 409,
    body: { error: expect.stringContaining("another") },
  });
  expect(await a.state()).toEqual(before);
});

it("puts a missing triage label back, as the ticket is to be routed", async () => {
  await revise();
  const labels = issue(7).labels.filter((label) => label !== "status:triage");
  await a.setGithub({ issues: [issue(7, { labels })] });
  expect((await a.fileIt()).now).toMatchObject({ phase: "filed" });
  expect((await onGithub())?.labels).toContain("status:triage");
  expect(ticket()?.state).toBe("awaiting_approval");
});

it.each([
  ["closed", { state: "CLOSED" as const }, "Issue #7 is closed on GitHub."],
  [
    "too long to rewrite",
    { body: ticketBody({ Why: "x".repeat(30_001) }) },
    "Issue #7 is too long for Alfred to rewrite. Change it on GitHub.",
  ],
])("an issue that is %s is said to be, and he isn't run", async (_what, over, error) => {
  await a.setGithub({ issues: [issue(7, over)] });
  expect(await revise()).toMatchObject({ phase: "failed", error });
  expect(await a.claudeCalls()).toEqual([]);
});

it("changes nothing once the ticket has moved on", async () => {
  await revise();
  await a.call(ROUTES.conductorRequeue, key);
  const { now } = await a.fileIt();
  expect(now.error).toBe("Nothing was changed: ticket #7 isn't waiting for you any more.");
  expect(await onGithub()).toEqual(issue(7));
});

it("takes only a ticket that was sent back, of this repo", async () => {
  const text = "change it";
  const ask = async (body: object) => (await a.call(ROUTES.alfredRevise, { text, ...body })).status;
  expect(await ask({ repo: "other/repo", number: 7 })).toBe(400);
  expect(await ask({ repo: REPO, number: 9 })).toBe(404);
  await a.call(ROUTES.conductorRequeue, key);
  expect(await ask(key)).toBe(409);
  expect(await a.claudeCalls()).toEqual([]);
});

/** He fails before he has a draft, as when Claude Code isn't signed in. */
const failFirst = async () => {
  const result = { is_error: true, subtype: "error_during_execution" };
  await a.answer([{ result, usd: 2.5 }, { answer }]);
  const now = await revise();
  expect(now).toMatchObject({ phase: "failed", revises: key });
  return now;
};

it("a change that failed is tried again on the same ticket, and files no new one", async () => {
  const before = await failFirst();
  const now = await a.more("make it smaller");
  expect(now).toMatchObject({ phase: "drafted", revises: key, drafts: [{ number: 7 }] });
  expect(now.request).not.toBe(before.request);
  expect(now.messages.map(({ text }) => text).slice(0, 2)).toEqual([
    "say how to stop instead",
    "make it smaller",
  ]);
  const { args, stdin } = (await a.claudeCalls())[1] ?? { args: [], stdin: "" };
  expect(stdin).toContain("The README says how to start."); // the ticket's own text
  expect(args[args.indexOf("--max-budget-usd") + 1]).toBe("3.00");
  expect((await a.fileIt()).now).toMatchObject({ phase: "filed", filed: [7] });
  expect(await a.count("issue create")).toBe(0);
});

it("a change that failed isn't tried again once its ticket has moved on", async () => {
  const { request } = await failFirst();
  await a.call(ROUTES.conductorRequeue, key);
  const again = await a.call(ROUTES.alfredSend, { text: "try again", request });
  expect(again.status).toBe(409);
  expect(again.body.error).toContain("only one sent back can be changed");
  expect(await a.state()).toMatchObject({ phase: "failed", request });
});

it("a change keeps the ticket's type unless he says another, though its text never has it", async () => {
  const short = changed.replace("### Type\ndocs\n\n", "");
  await a.setGithub({ issues: [issue(7, { body: short.replace("stop", "start") })] });
  const change = (type?: string) => ({
    answer: { ...answer, drafts: [{ title: "Say how to stop", type, body: short }] },
  });
  await a.answer([change()]);
  await revise();
  expect((await a.fileIt()).now).toMatchObject({ phase: "filed", error: null });
  expect((await onGithub())?.labels).toContain("type:docs");

  await a.call(ROUTES.conductorSendBack, key);
  await a.answer([change("research")]); // the last one again: his second call
  await revise();
  expect((await a.fileIt()).now).toMatchObject({ phase: "filed", error: null });
  const labels = (await onGithub())?.labels.filter((one) => one.startsWith("type:"));
  expect(labels).toEqual(["type:research"]);
});
