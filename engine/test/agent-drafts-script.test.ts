// What the /alfred skill runs as a call opens (agent-drafts.sh), against a real engine's drafts: it prints
// them even while iStack is closed, and files or drops one only through iStack.
import { execFile } from "node:child_process";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { issue, REPO } from "../../test-support/alfred-world.ts";
import { type ProblemsWorld, problemsWorld, written } from "../../test-support/problems-world.ts";
import { skillIn } from "../../test-support/skill-script.ts";
import { REGISTRY } from "../../test-support/worker-fake.ts";
import { ROUTES } from "../src/api.ts";
import { startEngine } from "../src/server.ts";

let x: ProblemsWorld;
let server: Awaited<ReturnType<typeof startEngine>> | undefined;
const closed = () =>
  new Promise<void>((done) => (server ? server.close(() => done()) : done())).then(() => {
    server = undefined;
  });
afterEach(async () => {
  await closed();
  await x.close();
});

/** The engine's, or one nothing listens on. */
const port = () => (server ? (server.address() as AddressInfo).port : 1);

/** Runs the script as a call does, against the engine that is up, if any: its code and all it said. */
async function script(...args: string[]) {
  const skill = await skillIn(REPO);
  const env = {
    ...process.env,
    ISTACK_SETTINGS: x.file("settings"),
    ISTACK_ENGINE_PORT: `${port()}`,
  };
  return new Promise<{ code: number; said: string }>((done) =>
    execFile(join(skill, "agent-drafts.sh"), args, { env }, (error, out, err) =>
      done({ code: error ? Number(error.code) : 0, said: `${out}${err}`.trim() }),
    ),
  );
}

/** One draft for #7, and an engine that answers for it. */
async function open() {
  x = await problemsWorld([{ answer: written() }]);
  x.wrong();
  const draft = await x.first();
  server = await startEngine({
    ...{ port: 0, build: "test", registryFile: REGISTRY, settingsFile: x.file("settings") },
    ...{ ledgerFile: x.file("ledger.jsonl"), ticketsFile: x.file("conductor.db") },
    ...{ gh: async () => "", repo: REPO, problems: x.problems },
  });
  return draft;
}

it("prints what waits, also while iStack is closed, and then says that it files nothing", async () => {
  const { id, version } = await open();
  const said = (await script()).said;
  for (const part of [`## ${id}`, `Version: ${version}`, "#7", "> Fix the start page"])
    expect(said).toContain(part);
  await closed();
  expect((await script()).said).toBe(said);
  expect(await script("--yes", id, version ?? "")).toEqual({
    ...{ code: 1, said: "iStack isn't open, so nothing was done. Open it, then do this again." },
  });
  expect(await x.count("issue edit")).toBe(0);
});

it("files the draft that got the yes, and says what came of it", async () => {
  const { id, version } = await open();
  expect(await script("--yes", id, "0123456789abcdef")).toEqual({
    ...{ code: 1, said: "Not done: this draft changed since you saw it: read it again" },
  });
  expect(await script("--yes", id, version ?? "")).toEqual({
    ...{ code: 0, said: "#7 reads this way now, and starts again." },
  });
  await x.look();
  expect((await script()).said).toBe("no drafts from agents waiting");
});

it("drops one, and has Alfred try again on one with only the agent's words", async () => {
  const { id } = await open();
  expect((await script("--again", id)).said).toContain("Not done: "); // there is a draft
  expect(await script("--drop", id)).toEqual({ code: 0, said: "Dropped." });
  expect((await x.look()).drafts).toEqual([]);
  x.spots(8, { title: "Search is slow", body: "" });
  await x.answer([{ answer: written({ draft: null, what: "I can't tell." }) }]);
  const raw = await x.first();
  expect(raw.state).toBe("raw");
  await x.answer([{ answer: written() }]);
  expect(await script("--again", raw.id)).toEqual({
    ...{ code: 0, said: "Alfred tries again. Run this again without arguments in a few minutes." },
  });
  expect(await x.first()).toMatchObject({ id: raw.id, state: "ready" });
});

it("marks one that a ticket covers already as seen", async () => {
  await open();
  x.opens(9, "Search");
  x.spots(8, { title: "Search is slow", body: "" });
  await x.setGithub({ issues: [issue(7), issue(9)] });
  await x.answer([{ answer: written({ same_as: "#9", draft: null }) }]);
  const known = (await x.look()).drafts[1];
  expect(known).toMatchObject({ state: "known" });
  expect(await script("--seen", known?.id ?? "")).toEqual({ code: 0, said: "Noted as seen." });
  expect((await x.look()).drafts).toHaveLength(1);
});

it("the engine's routes answer with the drafts, and with why not in plain words", async () => {
  const { id, version } = await open();
  const base = `http://127.0.0.1:${port()}`;
  const post = async (path: string, body: object) => {
    const headers = { "content-type": "application/json" };
    const res = await fetch(base + path, { method: "POST", headers, body: JSON.stringify(body) });
    return [res.status, await res.json()] as const;
  };
  expect(await (await fetch(base + ROUTES.drafts)).json()).toEqual(x.problems.look());
  const none = { id: "0".repeat(36), version };
  expect((await post(ROUTES.draftFile, none))[0]).toBe(404);
  expect((await post(ROUTES.draftFile, { id }))[0]).toBe(400);
  expect((await post(ROUTES.draftRetry, { id }))[0]).toBe(409); // there is a draft
  const [status, now] = await post(ROUTES.draftDrop, { id });
  expect([status, now]).toEqual([200, { drafts: [] }]);
  expect((await post(ROUTES.draftFile, { id, version }))[0]).toBe(409);
});

it("does nothing without a draft's id", async () => {
  x = await problemsWorld([]);
  for (const args of [["--yes"], ["--drop", "all"], ["--file"], ["--yes", "0".repeat(36)]])
    expect((await script(...args)).code).toBe(2);
});
