// The page and the catch-up tell one story of a ticket that one agent sees through: it isn't the user's
// while it goes on by itself, and once it is, both say why it didn't go on, and what to do first.
import { afterEach, describe, expect, it } from "vitest";
import { KEY } from "../../test-support/cant-do-world.ts";
import { approvedWorld, type OneOwnerWorld } from "../../test-support/one-owner-world.ts";
import { PR } from "../../test-support/review-world.ts";
import type { BoardWaiting } from "../src/api.ts";
import { catchUp } from "../src/conductor/catch-up.ts";
import { readPage } from "../src/conductor/page.ts";

let w: OneOwnerWorld;
afterEach(() => w.close());

/** The page, once what waits for the user on it is found to be what waits in the catch-up. */
async function page() {
  const { storeFile, registryFile, settingsFile, gh } = w.runner.deps;
  const files = { storeFile, registryFile, settingsFile };
  const source = { repo: KEY.repo, ...files, gh, now: () => w.clock.now };
  const { tickets, waiting } = await readPage(source);
  const plain = waiting.map(({ press: _, ...one }: BoardWaiting) => one);
  expect(plain).toEqual((await catchUp(source, "requested")).waiting);
  return { ticket: tickets[0], waiting };
}

describe("what needs the user, on the page and in the catch-up", { timeout: 60_000 }, () => {
  it("is never a ticket that goes on by itself: not its next try, nor its last look", async () => {
    w = await approvedWorld("nothing", "nothing", "looks");
    for (const look of [undefined, true]) {
      await w.go();
      const { ticket, waiting } = await page();
      expect(waiting).toEqual([]);
      expect(ticket).toMatchObject({ state: "approved", category: "working" });
      expect(ticket?.again?.look).toBe(look);
    }
    await w.go(); // the last look, and then it is the user's
    expect((await page()).waiting).toMatchObject([{ number: KEY.number, for: "stopped" }]);
  });

  it("isn't one that was cut short and waits to go on", async () => {
    w = await approvedWorld("limit");
    await w.go();
    const { ticket, waiting } = await page();
    expect(waiting).toEqual([]);
    expect(ticket?.again).toBeDefined();
  });

  it("says why it didn't go on by itself", async () => {
    w = await approvedWorld("nothing", "nothing");
    await w.go();
    w.github.issue = { ...w.github.issue, title: "Something else" };
    await w.sync();
    await w.go();
    const { waiting } = await page();
    const why = "It didn't go on by itself: the ticket or its labels changed since you said yes.";
    expect(waiting).toMatchObject([{ for: "yes", why: expect.stringContaining(why) }]);
    expect(w.attempts()).toHaveLength(1);
  });

  it("has a secret in its pull request looked at first, before a yes and after another try", async () => {
    w = await approvedWorld("pr", "pr");
    w.github.pr.body += `\nghp_${"a".repeat(36)}\n`;
    const first = {
      recommended: { pick: "Check the pull request for a password or a key first." },
      ...{ press: "open_pr", pr: PR, pr_link: `https://github.com/${KEY.repo}/pull/${PR}` },
    };
    await w.go();
    const [one] = (await page()).waiting;
    expect(one).toMatchObject({ for: "yes", ...first });
    await w.approve();
    await w.go();
    expect((await page()).waiting).toMatchObject([{ for: "stopped", ...first }]);
  });
});
