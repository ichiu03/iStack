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
