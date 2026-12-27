// A second repo whose name in the settings isn't GitHub's: in another case, or renamed since. The user is told
// before its first run and when that comes later, and what is under way goes on to its end. Over one engine on two
// repos, with a fake GitHub (both-repos-world.ts).
import { afterEach, expect, it, vi } from "vitest";
import {
  type BothRepos,
  bothGoing,
  closeAll,
  FLOW,
  mergedAll,
  SOON,
} from "../../test-support/both-repos-world.ts";
import { ON, OWN, SECOND } from "../../test-support/repo-pair.ts";
import { wrongWith } from "../src/wrong-with.ts";

afterEach(closeAll);

const wrong = async (b: BothRepos) => (await b.repos()).repos[1]?.wrong;
const says = (name: string) => `GitHub calls it ${name}: write it so in the settings file`;

it(
  "is told before its first run, and goes on once the settings are right, with no restart",
  FLOW,
  async () => {
    const b = await bothGoing({ settings: "repo.Octo/Second=on\n" });
    await expect.poll(() => wrong(b), SOON).toBe(says(SECOND));
    expect(b.inStore((s) => s.tickets().filter(({ repo }) => repo !== OWN))).toEqual([]);
    await b.settings(ON);
    await expect.poll(() => b.state(SECOND), SOON).toBe("awaiting_approval");
    expect((await b.repos()).repos[1]).toMatchObject({ repo: SECOND, wrong: null });
  },
);

it(
  "is told when it is renamed later: no run starts, and what is under way ends",
  FLOW,
  async () => {
    const b = await bothGoing({ held: true, settings: `${ON}auto_merge=on\n` });
    await expect.poll(() => b.state(SECOND), SOON).toBe("awaiting_approval");
    await b.approve(SECOND);
    await expect.poll(b.working, SOON).toEqual([SECOND]);
    b.second.called = "Octo/Second";
    b.pass(3 * 60_000);
    await expect.poll(() => wrong(b), SOON).toBe(says("Octo/Second"));
    expect(await b.engine().others.named(SECOND)?.work.noRun?.()).toBe(says("Octo/Second"));
    await b.go();
    await mergedAll(b, [SECOND]);
    await b.settings("repo.Octo/Second=on\nauto_merge=on\n");
    await expect.poll(() => wrong(b), SOON).toBeNull();
  },
);

it("is asked of its name only where the settings are at fault, not of a step that failed", async () => {
  const gh = vi.fn(async () => JSON.stringify({ full_name: "octo/third" }));
  expect(await wrongWith(gh, SECOND, SECOND)).toBe(says("octo/third"));
  expect(await wrongWith(gh, SECOND)).toBeNull();
});
