// A cancel of a change that comes after he is done with it: it ends nothing, so it takes nothing away
// from what comes next, an answer to his question or the filing under way.
import { existsSync } from "node:fs";
import { afterEach, expect, it } from "vitest";
import {
  type AlfredWorld,
  alfredWorld,
  drafts,
  question,
  REPO,
} from "../../test-support/alfred-world.ts";
import { ROUTES } from "../src/api.ts";

let a: AlfredWorld;
afterEach(() => a.close());

const row = () => a.store((store) => store.alfredRequest(REPO));
const cancelLate = async () => {
  const { request } = await a.state();
  return a.call(ROUTES.alfredCancel, { request, changing: true });
};

/** An Alfred who was asked to change his drafts and answered with a question. */
async function askedAboutChange(): Promise<void> {
  a = await alfredWorld([
    ...[{ answer: drafts("One") }, { answer: question("Which part?") }],
    { answer: drafts("Two") },
  ]);
  await a.say("a thing");
  expect(await a.more("make it smaller")).toMatchObject({ phase: "asking" });
}

it("a cancel of a change he has finished by asking leaves his question open to an answer", async () => {
  await askedAboutChange();
  const before = row();
  expect(existsSync(before?.dir ?? "")).toBe(true);
  expect(await cancelLate()).toMatchObject({ status: 200, body: { phase: "asking" } });
  expect(row()).toEqual(before);
  expect(existsSync(before?.dir ?? "")).toBe(true);
  const now = await a.more("the title");
  expect(now).toMatchObject({ phase: "drafted", error: null, drafts: [{ title: "Two" }] });
  expect(now.messages.map(({ text }) => text)).toContain("the title");
  expect(existsSync(before?.dir ?? "")).toBe(false);
});

it("an answer gets a new folder when the kept one is gone", async () => {
  await askedAboutChange();
  a.store((store) => {
    const now = store.alfredRequest(REPO);
    if (now) store.putAlfredRequest({ ...now, dir: null }, "");
  });
  expect(row()).toMatchObject({ dir: null, copy: expect.any(String) });
  expect(await a.more("the title")).toMatchObject({ phase: "drafted", error: null });
});

it("a cancel of a change leaves the folder of a filing under way", async () => {
  a = await alfredWorld([{ answer: drafts("One") }], { hang: "issue create" });
  const { request, version } = await a.say("a thing");
  await a.call(ROUTES.alfredFile, { request, version });
  await expect.poll(() => a.count("issue create"), { timeout: 20_000 }).toBe(1);
  const before = row();
  expect(existsSync(before?.dir ?? "")).toBe(true);
  expect(await cancelLate()).toMatchObject({ status: 200, body: { phase: "filing" } });
  expect(existsSync(before?.dir ?? "")).toBe(true);
  expect(row()).toEqual(before);
});
