// Filing what Alfred drafted, against a fake GitHub: only on the user's yes, for the version they
// saw, and never twice, whatever fails part-way.
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type AlfredWorld,
  alfredWorld,
  drafts,
  issue,
  REPO,
  ticketBody,
} from "../../test-support/alfred-world.ts";
import { ROUTES } from "../src/api.ts";
import { runGh } from "../src/gh.ts";

let a: AlfredWorld;
afterEach(() => a.close());

/** GitHub makes the first issue without saying so, and can't be asked about it after. */
const lostAnswer = { fail: { create: 1, after: true }, refuse: "issue list" };
const stored = () =>
  a.store((store) => store.tickets().map(({ number, state }) => [number, state]));
/** Two drafts, the first naming the second. */
const linked = {
  ...drafts("One", "Two"),
  drafts: [
    { title: "One", body: ticketBody({ "Depends on": "#T02" }) },
    { title: "Two", body: ticketBody() },
  ],
};
const titles = async () => (await a.github()).issues.map(({ title }) => title);

describe("filing", () => {
  it("files the drafts as shown, then syncs and routes them to Needs your yes", async () => {
    a = await alfredWorld([{ answer: drafts("One", "Two") }]);
    const shown = await a.say("two things");
    const { answered, now } = await a.fileIt();
    expect(answered).toMatchObject({ status: 200, body: { phase: "filing" } });
    expect(now).toMatchObject({ phase: "filed", filed: [41, 42], error: null });
    const { issues } = await a.github();
    expect(issues.map(({ title, body }) => ({ title, body: body.trimEnd() }))).toEqual(
      shown.drafts.map(({ title, body }) => ({ title, body })),
    );
    expect(issues[0]?.labels).toEqual([
      ...["type:docs", "risk:low", "complexity:low", "size:S", "status:triage"],
    ]);
    const states = a.store((store) => store.tickets().map(({ number, state }) => [number, state]));
    expect(states).toEqual([
      [41, "awaiting_approval"],
      [42, "awaiting_approval"],
    ]);
    // Every call names the repo, so the folder gh runs in never matters.
    const calls = (await a.ghCalls()).filter(({ args }) => args[0] !== "api");
    expect(new Set(calls.map(({ repo }) => repo))).toEqual(new Set([REPO]));
  });

  it("links drafts that name each other", async () => {
    const [one, two] = [ticketBody({ "Depends on": "#T02" }), ticketBody({ "Depends on": "#T01" })];
    const answer = drafts("One", "Two");
    a = await alfredWorld([
      {
        answer: {
          ...answer,
          drafts: [
            { title: "One", body: one },
            { title: "Two", body: two },
          ],
        },
      },
    ]);
    await a.say("two things");
    await a.fileIt();
    const { issues } = await a.github();
    expect(issues[0]?.body).toContain("### Depends on\n#42");
    expect(issues[1]?.body).toContain("### Depends on\n#41");
  });

  it("two presses at once, and one more after, file once", async () => {
    a = await alfredWorld([{ answer: drafts("One") }]);
    const { request, version } = await a.say("a thing");
    const press = () => a.call(ROUTES.alfredFile, { request, version });
    const both = await Promise.all([press(), press()]);
    expect(both.map(({ status, body }) => [status, body.phase])).toEqual([
      [200, "filing"],
      [200, "filing"],
    ]);
    await a.alfred.idle();
    expect((await press()).body).toMatchObject({ phase: "filed", filed: [41] });
    await a.alfred.idle();
    expect(await a.count("issue create")).toBe(1);
  });

  it("two engines on one store file once", async () => {
    a = await alfredWorld([{ answer: drafts("One") }]);
    const { request, version } = await a.say("a thing");
    const other = a.newAlfred();
    await Promise.all([a.alfred.file({ request, version }), other.file({ request, version })]);
    await Promise.all([a.alfred.idle(), other.idle()]);
    expect(await titles()).toEqual(["One"]);
  });

  it("files only the version the user saw", async () => {
    a = await alfredWorld([{ answer: drafts("One") }, { answer: drafts("Other") }]);
    const { request, version } = await a.say("a thing");
    const changed = await a.more("call it Other");
    expect(changed).toMatchObject({ phase: "drafted", drafts: [{ title: "Other" }] });
    expect(changed.version).not.toBe(version);
    const old = await a.call(ROUTES.alfredFile, { request, version });
    expect(old).toMatchObject({ status: 409, body: { error: expect.stringContaining("changed") } });
    expect(await titles()).toEqual([]);
  });

  it("after a failure part-way, filing again files only the rest, and keeps the user's edits", async () => {
    const linked = { title: "One", body: ticketBody({ "Depends on": "#T02" }) };
    const answer = { ...drafts("One", "Two"), drafts: [linked, drafts("Two").drafts[0]] };
    a = await alfredWorld([{ answer }], { fail: { create: 2 } });
    await a.say("two things");
    const { now: part } = await a.fileIt();
    expect(part).toMatchObject({ phase: "drafted", filed: [41] });
    expect(part.error).toBe(
      "Filed #41, but not the rest: GitHub didn't take it, or couldn't be reached. Press File it again: nothing is filed twice.",
    );
    // No more changes: another draft of a filed ticket would be a duplicate.
    const { request } = part;
    const change = await a.call(ROUTES.alfredSend, { text: "rename it", request });
    expect(change).toMatchObject({ status: 409, body: { error: expect.stringContaining("#41") } });

    const { issues } = await a.github();
    const mine = "\r\n\r\nMy own note.";
    await a.setGithub({ issues: issues.map((one) => ({ ...one, body: one.body + mine })) });
    expect((await a.fileIt()).now).toMatchObject({ phase: "filed", filed: [41, 42] });
    const after = (await a.github()).issues;
    expect(after.map(({ title }) => title)).toEqual(["One", "Two"]);
    expect(after[0]?.body).toContain("### Depends on\n#42");
    expect(after[0]?.body).toContain("My own note.");
  });

  it("an issue GitHub made without saying so isn't filed again", async () => {
    a = await alfredWorld([{ answer: drafts("One", "Two") }], lostAnswer);
    await a.say("two things");
    const { now: lost } = await a.fileIt();
    expect(lost).toMatchObject({ phase: "drafted", filed: [] });
    expect(await titles()).toEqual(["One"]);
    await a.setGithub({ refuse: undefined });
    expect((await a.fileIt()).now).toMatchObject({ phase: "filed", filed: [41, 42] });
    expect(await titles()).toEqual(["One", "Two"]);
  });

  it("drafts can't be changed once GitHub has one of them, even if it never said so", async () => {
    a = await alfredWorld([{ answer: drafts("One") }], lostAnswer);
    const shown = await a.say("a thing");
    await a.fileIt();
    await a.setGithub({ refuse: undefined });
    const now = await a.more("call it Other");
    expect(now).toMatchObject({ phase: "drafted", filed: [41], version: shown.version });
    expect(now.error).toContain("#41 is filed already");
    expect(await a.claudeCalls()).toHaveLength(1);
    expect((await a.fileIt()).now).toMatchObject({ phase: "filed", filed: [41] });
    expect(await titles()).toEqual(["One"]);
  });

  it("when GitHub can't say what is there already, nothing more is filed", async () => {
    a = await alfredWorld([{ answer: drafts("One") }], lostAnswer);
    const { request, version } = await a.say("a thing");
    await a.fileIt();
    const other = a.newAlfred({ gh: async () => Promise.reject(new Error("offline")) });
    await other.file({ request, version });
    await other.idle();
    expect(await a.state()).toMatchObject({
      phase: "drafted",
      error: expect.stringContaining("nothing more was filed"),
    });
    expect(await titles()).toEqual(["One"]);
  });
});

describe("after a filing that failed", () => {
  it("one GitHub made without saying so counts as filed, and is routed", async () => {
    a = await alfredWorld([{ answer: drafts("One") }], { fail: { create: 1, after: true } });
    await a.say("a thing");
    expect((await a.fileIt()).now).toMatchObject({ phase: "filed", filed: [41], error: null });
    expect(stored()).toEqual([[41, "awaiting_approval"]]);
  });

  it("what was filed is named and routed at once, without the rest", async () => {
    a = await alfredWorld([{ answer: linked }], { fail: { create: 2, after: true } });
    await a.say("two things");
    const { now } = await a.fileIt();
    expect(now).toMatchObject({ phase: "drafted", filed: [41, 42] });
    expect(now.error).toContain("Filed #41, #42, but not linked to each other: ");
    expect(stored()).toEqual([
      [41, "awaiting_approval"],
      [42, "awaiting_approval"],
    ]);
    expect((await a.fileIt()).now).toMatchObject({ phase: "filed", error: null });
    expect((await a.github()).issues[0]?.body).toContain("### Depends on\n#42");
  });

  it("when GitHub can't say, it says a ticket may be there, and cancelling looks again", async () => {
    a = await alfredWorld([{ answer: drafts("One") }], lostAnswer);
    const { request } = await a.say("a thing");
    expect((await a.fileIt()).now.error).toBe(
      "This may have been filed: GitHub couldn't be asked. Press File it again: nothing is filed twice.",
    );
    await a.setGithub({ refuse: undefined });
    const { answered, now } = await a.after(ROUTES.alfredCancel, { request });
    expect(answered).toMatchObject({ status: 200, body: { phase: "cancelled" } });
    expect(now).toMatchObject({ phase: "cancelled", filed: [41], error: null });
    expect(stored()).toEqual([[41, "awaiting_approval"]]);
  });

  it("cancelled while GitHub still can't say, it warns that a ticket may be there", async () => {
    a = await alfredWorld([{ answer: drafts("One") }], lostAnswer);
    const { request } = await a.say("a thing");
    await a.fileIt();
    const { now } = await a.after(ROUTES.alfredCancel, { request });
    expect(now).toMatchObject({ phase: "cancelled", filed: [] });
    expect(now.error).toContain("may be on GitHub already");
    expect(await a.say("another thing")).toMatchObject({ phase: "drafted", filed: [] });
  });

  it("an edit that takes a filed issue's sections away doesn't keep the rest from filing", async () => {
    a = await alfredWorld([{ answer: linked }], { fail: { create: 2 } });
    await a.say("two things");
    await a.fileIt();
    const mine = "I rewrote this. See #T09.";
    const { issues } = await a.github();
    await a.setGithub({ issues: issues.map((one) => ({ ...one, body: mine })) });
    const { now } = await a.fileIt();
    expect(now).toMatchObject({ phase: "filed", filed: [41, 42], error: null });
    expect((await a.github()).issues[0]?.body).toBe(mine);
  });

  it.each(["closed", "deleted"])(
    "a filed issue the user %s doesn't hold up the rest",
    async (how) => {
      const other = issue(50);
      a = await alfredWorld([{ answer: linked }], { issues: [other], fail: { create: 2 } });
      await a.say("two things");
      expect((await a.fileIt()).now).toMatchObject({ phase: "drafted", filed: [51] });
      // 60 keeps GitHub's next number clear of the deleted one's.
      const issues = (await a.github()).issues.concat(issue(60));
      await a.setGithub({
        issues:
          how === "closed"
            ? issues.map((one) => ({ ...one, state: one.number === 51 ? "CLOSED" : one.state }))
            : issues.filter(({ number }) => number !== 51),
      });
      expect((await a.fileIt()).now).toMatchObject({
        phase: "filed",
        filed: [51, 61],
        error: null,
      });
      expect(stored()).toContainEqual([61, "awaiting_approval"]);
    },
  );
});

it("linking keeps what the user wrote on GitHub while the rest was filed", async () => {
  a = await alfredWorld([{ answer: linked }], { meanwhile: "\n\nMy own note." });
  await a.say("two things");
  expect((await a.fileIt()).now).toMatchObject({ phase: "filed", filed: [41, 42] });
  const body = (await a.github()).issues[0]?.body;
  expect(body).toContain("### Depends on\n#42");
  expect(body).toContain("My own note.");
});

describe("before filing", () => {
  const key = `ghp_${"a1".repeat(18)}`;

  it("a draft with a secret in it goes back to Alfred, and is never shown", async () => {
    const leak = { title: "One", body: ticketBody({ Why: `The token is ${key}.` }) };
    a = await alfredWorld([
      { answer: { ...drafts("One"), drafts: [leak] } },
      { answer: drafts("One") },
    ]);
    const now = await a.say("a thing");
    expect(now).toMatchObject({ phase: "drafted", usd: 0.5 });
    expect(JSON.stringify(now)).not.toContain(key);
    expect((await a.claudeCalls())[1]?.stdin).toContain("what looks like a GitHub token");
  });

  it("filing scans the drafts again", async () => {
    a = await alfredWorld([{ answer: drafts("One") }]);
    await a.say("a thing");
    a.store((store) => {
      const request = store.alfredRequest(REPO);
      if (request) store.putAlfredRequest({ ...request, drafts: [{ title: key, body: "" }] }, "");
    });
    const { now } = await a.fileIt();
    expect(now).toMatchObject({ phase: "drafted", filed: [] });
    expect(now.error).toBe("Nothing was filed: a draft holds what looks like a GitHub token.");
    expect(await titles()).toEqual([]);
  });

  it("what the script would refuse goes back to Alfred: here, a risky path rated low", async () => {
    const risky = ticketBody({ "Files likely touched": "`ci/run.ts`" });
    a = await alfredWorld([
      { answer: { ...drafts("One"), drafts: [{ title: "One", body: risky }] } },
      {
        answer: {
          ...drafts("One"),
          drafts: [{ title: "One", body: risky.replace("low", "high") }],
        },
      },
    ]);
    const now = await a.say("a thing");
    expect(now).toMatchObject({ phase: "drafted", error: null });
    const [, again] = await a.claudeCalls();
    expect(again?.stdin).toContain(
      "Put this right: drafts/01-ticket.md: 'ci/run.ts' matches 'ci/**'",
    );
    expect(await a.count("issue")).toBe(0);
  });

  it("drafts that fail the checks twice end the request in plain words", async () => {
    const answer = { ...drafts("One"), drafts: [{ title: "One", body: "no sections" }] };
    a = await alfredWorld([{ answer }]);
    const now = await a.say("a thing");
    expect(now).toMatchObject({ phase: "failed", drafts: [], version: null });
    expect(now.error).toBe(
      "Alfred couldn't write tickets that pass the checks. Say it another way.",
    );
    expect(await a.claudeCalls()).toHaveLength(2);
  });

  it("a label the repo lost is named", async () => {
    a = await alfredWorld([{ answer: drafts("One") }]);
    await a.say("a thing");
    const { labels } = await a.github();
    await a.setGithub({ labels: labels.filter((label) => label !== "size:S") });
    expect((await a.fileIt()).now.error).toContain("doesn't have the labels size:S;");
  });
});

it("gh may print far more than Node's 1 MB: every issue with its body", async () => {
  a = await alfredWorld([]);
  const cli = `#!/bin/sh\nexec '${process.execPath}' -e 'process.stdout.write("x".repeat(3e6))'\n`;
  await writeFile(join(a.w.bin, "gh"), cli, { mode: 0o755 });
  vi.stubEnv("PATH", `${a.w.bin}:${process.env.PATH}`);
  const gh = runGh();
  vi.unstubAllEnvs();
  expect(await gh(["issue", "list"])).toHaveLength(3e6);
});
