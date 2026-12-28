// CI that never starts, in iStack's own repo and a second one at once: the engine's own watches give both tickets to
// the user. Over one engine on two repos, with a fake GitHub (both-repos-world.ts).
import { afterEach, expect, it } from "vitest";
import {
  approveBoth,
  bothGoing,
  closeAll,
  FLOW,
  SOON,
} from "../../test-support/both-repos-world.ts";
import { OWN, SECOND } from "../../test-support/repo-pair.ts";
import { PR, TICKET } from "../../test-support/review-world.ts";

afterEach(closeAll);

it("is the user's in each repo, with that reason", FLOW, async () => {
  const b = await bothGoing();
  for (const { github } of [b.own, b.second])
    Object.assign(github, { ci: "missing", touched: "2026-12-18T00:00:00Z" });
  await approveBoth(b);
  for (const repo of [OWN, SECOND]) {
    const reason = () => b.inStore((s) => s.routedTicket(repo, TICKET))?.route?.reason;
    await expect.poll(reason, SOON).toBe(`PR #${PR} can't be checked: GitHub started no CI on it`);
    expect(b.state(repo)).toBe("needs_user");
  }
  expect(b.seen).toEqual([]);
});
