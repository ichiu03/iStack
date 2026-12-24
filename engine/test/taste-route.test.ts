// The user's pick of another answer to a question of taste, over HTTP: a change to an open pull request,
// which nothing waited for; and, once that has merged, a draft of a new ticket with Alfred, filed only on
// the user's yes and never a change to merged work.
import { afterEach, describe, expect, it } from "vitest";
import {
  type AlfredWorld,
  alfredWorld,
  drafts,
  question,
  REPO,
} from "../../test-support/alfred-world.ts";
import { FAKE_REPO } from "../../test-support/github-fake.ts";
import { type MergeWorld, mergeWorld } from "../../test-support/merge-world.ts";
import { SEEDED_AT, seedInReview } from "../../test-support/review-seed.ts";
import { TASTE } from "../../test-support/taste-file.ts";
import { type BoardTicket, ROUTES } from "../src/api.ts";
import type { TicketStore } from "../src/conductor/store.ts";

const leaveQuestion = (store: TicketStore, repo: string) =>
  store.keepTastes({ repo, number: 7, attempt: 1 }, [TASTE]);
const GREEN = { number: 7, attempt: 1, place: 0, choice: 1 };

describe("a pick while the pull request is open", () => {
  let m: MergeWorld;
  afterEach(() => m.close());
  const start = async () => {
    m = await mergeWorld();
    m.w.inStore((store) => leaveQuestion(store, FAKE_REPO));
  };
  const pick = (over: object = {}) =>
    m.ask("POST", ROUTES.conductorTaste, { repo: FAKE_REPO, ...GREEN, ...over });
  const shown = async () =>
    (await m.ask("GET", ROUTES.conductorBoard)).body.tickets[0] as BoardTicket;

  it("isn't waited for: the work is reviewed and merges by itself with the question open", async () => {
    await start();
    await m.set("on");
    await m.w.review();
    expect(await shown()).toMatchObject({ state: "in_review", taste: [{ ...TASTE, current: 0 }] });
    await m.merges.poll();
    expect(m.asked()).toHaveLength(1);
    await m.merges.poll();
    expect(await shown()).toMatchObject({ state: "merged", taste: [{ ...TASTE, current: 0 }] });
  });

  it("starts the change in a moment, and until it is made nothing merges by itself", async () => {
    await start();
    await m.set("on");
    await m.w.review();
    const picked = await pick();
    expect(picked).toMatchObject({ status: 200, body: { start: { state: "undo" } } });
    await m.merges.poll();
    expect(m.asked()).toEqual([]);
    expect(await shown()).toMatchObject({
      ...{ state: "approved", start: { state: "undo" } },
      taste: [{ picked: 1, went: "queued" }],
    });
    await m.ask("POST", ROUTES.conductorUnapprove, { repo: FAKE_REPO, number: 7 });
    await m.merges.poll();
    expect(m.asked()).toHaveLength(1);
  });

  it("is refused for a closed pull request, and for what names no question or answer", async () => {
    await start();
    for (const over of [{ choice: "1" }, { place: null }, { attempt: 1.5 }, { choice: 7 }]) {
      expect((await pick(over)).status).toBe(400);
    }
    expect((await pick({ place: 4 })).status).toBe(404);
    expect((await pick({ choice: 0 })).status).toBe(409);
    m.w.github.pr.state = "CLOSED";
    expect(await pick()).toMatchObject({ status: 409, body: { error: /closed without merging/ } });
    expect(m.state()).toBe("in_review");
  });
});

describe("a pick once the pull request has merged", () => {
  let a: AlfredWorld;
  afterEach(() => a.close());
  const start = async (...answers: Parameters<typeof alfredWorld>[0]) => {
    a = await alfredWorld(answers);
    a.store((store) => {
      seedInReview(store, REPO, a.w.dir, 7, "Save button");
      leaveQuestion(store, REPO);
      store.setState(REPO, 7, "merged", SEEDED_AT);
    });
  };
  const pick = () => a.after(ROUTES.conductorTaste, { repo: REPO, ...GREEN });
  const left = () => a.store((store) => store.tastes(REPO, 7)[0]);

  it("is a draft of a new ticket, filed only on the user's yes, and leaves merged work alone", async () => {
    await start();
    const { answered, now } = await pick();
    expect(answered.status).toBe(200);
    expect(now).toMatchObject({
      phase: "drafted",
      drafts: [{ title: 'Change "Blue" to "Green"' }],
    });
    expect(left()).toMatchObject({ current: 0, picked: 1, went: "drafted" });
    expect(a.store((store) => store.ticket(REPO, 7)?.state)).toBe("merged");
    expect((await a.github()).issues).toEqual([]);
    expect(await a.claudeCalls()).toEqual([]); // no agent wrote it
    expect((await a.fileIt()).now).toMatchObject({ phase: "filed", error: null });
    const [issue, ...more] = (await a.github()).issues;
    expect(more).toEqual([]);
    expect(issue?.labels).toEqual(
      expect.arrayContaining(["type:feature", "risk:low", "size:S", "complexity:low"]),
    );
    for (const words of [TASTE.question, 'Decided: "Green"', "#7", "#107"]) {
      expect(issue?.body).toContain(words);
    }
  });

  it("takes the risk its work turned out to have, and promises no way back there isn't", async () => {
    await start();
    a.store((store) => {
      store.raiseRisk({ repo: REPO, number: 7 }, "It changes how people sign in.");
      store.setOneWay(REPO, 107, "it deletes the old settings");
    });
    await pick();
    expect((await a.fileIt()).now).toMatchObject({ phase: "filed", error: null });
    const [issue] = (await a.github()).issues;
    expect(issue?.labels).toContain("risk:high");
    expect(issue?.body).toContain("Can't be undone");
    expect(issue?.body).not.toContain("Can be undone");
  });

  it("can be changed with Alfred before it is filed, as any draft of his", async () => {
    await start({ answer: drafts("Another title") });
    await pick();
    expect(await a.more("Call it another title.")).toMatchObject({
      ...{ phase: "drafted", drafts: [{ title: "Another title" }] },
    });
    expect((await a.claudeCalls())[0]?.stdin).toContain(JSON.stringify('Change "Blue" to "Green"'));
  });

  it("waits while Alfred is on another request, and takes nothing of it", async () => {
    await start({ answer: question("Which one?") });
    const asked = await a.say("something else");
    const { answered, now } = await pick();
    expect(answered).toMatchObject({ status: 409, body: { error: /finish or cancel that one/ } });
    expect(now).toEqual(asked);
    expect(left()).toMatchObject({ picked: null, went: null });
  });
});
