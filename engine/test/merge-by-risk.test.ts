// Which risk merges by itself, and on what: a high change only by the user, whatever its check said, and no
// change that nobody has proven. The fresh agent really runs its checks here. The worlds are
// test-support/proven-change.ts's.
import { afterEach, describe, expect, it } from "vitest";
import type { MergeWorld } from "../../test-support/merge-world.ts";
import { freshly, HELD, line, look, PASSES, scriptedly } from "../../test-support/proven-change.ts";
import { answer, TICKET } from "../../test-support/review-world.ts";

const FLOW = { timeout: 90_000 };

let m: MergeWorld;
afterEach(() => m?.close());

const onBoard = () => m.w.board().then(({ tickets: [only] }) => only);
/** A reviewer's word on it that is no pass, and where that leaves a low and a high ticket: a fix of a high
 * one is the user's to start. The last can't be read, so nobody knows (`error`). */
const NO_PASS: [string, unknown, string, string][] = [
  ["asks for a fix", answer("fix", ["major"]), "approved", "awaiting_approval"],
  ["blocks it", answer("block"), "needs_user", "needs_user"],
  ["can't be read", "no answer", "needs_user", "needs_user"],
];

describe("a high-risk change", FLOW, () => {
  it.each(["PASS", "PASS+NOTES"] as const)(
    "waits for the user after a %s, saying why, and is theirs once they merged it",
    async (word) => {
      m = await freshly(PASSES[word], "high");
      expect(m.w.github.comments[0]?.body).toContain(`### iStack review: ${word}\n`);
      expect(await look(m)).toBe(HELD);
      expect((await onBoard())?.run?.merge_wait).toBe(HELD);
      expect((await m.catchUp()).waiting).toMatchObject([
        { for: "check", risk: "high", not_merged: `Not merged: ${HELD}.` },
      ]);
      expect(await look(m)).toBe(HELD); // however often it looks
      expect(m.asked()).toEqual([]);

      m.w.github.merge(); // their yes: they merge it on GitHub
      await m.w.review();
      const ticket = await onBoard();
      expect(ticket?.state).toBe("merged");
      expect(ticket).not.toHaveProperty("why_merged");
      const { merged, shipped } = await m.catchUp();
      expect([merged, shipped.map((one) => one.number)]).toEqual([[], [TICKET]]);
      expect(m.asked()).toEqual([]);
    },
  );
});

describe("a low-risk change nobody has proven", FLOW, () => {
  it("doesn't merge when the fresh agent couldn't check a line of it", async () => {
    const unsure = line({ status: "unproven", happened: "Nothing here can show it." });
    m = await freshly({ criteria: unsure }, "low");
    await look(m);
    expect({ asked: m.asked(), state: m.state() }).toEqual({ asked: [], state: "needs_user" });
  });

  it("doesn't when iStack doesn't know its risk", async () => {
    m = await scriptedly([answer("ship")]);
    m.rate("unsure");
    expect(await look(m)).toBe("its ticket has no risk label iStack knows, so it waits for you");
    expect(m.asked()).toEqual([]);
  });

  it("doesn't on a pass of an older commit", async () => {
    m = await scriptedly([answer("ship")]);
    await m.w.push({ "more.md": "More.\n" });
    expect(await look(m)).toBe("no finished review has passed its latest commit");
    expect(m.asked()).toEqual([]);
  });

  it("doesn't with the switch off, whatever it passed", async () => {
    m = await scriptedly([answer("ship")]);
    await m.set("off");
    await look(m);
    expect({ asked: m.asked(), state: m.state() }).toEqual({ asked: [], state: "in_review" });
  });
});

describe("a change of any risk", FLOW, () => {
  it.each(NO_PASS)("isn't merged when its review %s", async (_, said, low, high) => {
    m = await scriptedly([said, said]);
    await look(m);
    expect({ asked: m.asked(), state: m.state() }).toEqual({ asked: [], state: low });
    await m.close();

    m = await scriptedly(Array(6).fill(said), "high"); // three checkers, each asked twice at most
    await look(m);
    expect({ asked: m.asked(), state: m.state() }).toEqual({ asked: [], state: high });
  });
});
