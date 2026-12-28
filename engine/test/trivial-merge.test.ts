// A change taken as trivial goes in as any other does: by itself once it is proven and never before, with
// its real files and its label judged as they are now, and with its clash settled by a run that is judged by
// what the branch changes. Real engine, real git, pretend Claude and GitHub.
import { writeFile } from "node:fs/promises";
import { afterEach, describe, expect, it } from "vitest";
import {
  CHANGES,
  type ClashWorld,
  clashWorld,
  SETTLES,
  SHARED,
} from "../../test-support/clash-world.ts";
import { FAKE_REPO } from "../../test-support/github-fake.ts";
import { HELD, safely } from "../../test-support/proven-change.ts";
import { answer } from "../../test-support/review-world.ts";

const FLOW = { timeout: 60_000 };
const SAYS_SO = `echo 'One word.' > "$box/trivial.md"\n`;
const SETTINGS = "engine/src/settings.ts";
const WITHOUT = "It went without pstack: its agent found the change trivial.";

let w: ClashWorld;
afterEach(() => w?.close());

const pr = () => w.github.of(7);
const risks = () => w.seen.map(({ ticket }) => ticket?.risk);
const last = () => w.read((store) => store.latestReview(FAKE_REPO, 7));
/** Why its PR isn't merged, as its ticket says. */
const waits = async () => (await w.shown(7))?.run?.merge_wait;
const autoMerge = (to: "on" | "off") =>
  writeFile(w.file("settings"), `daily_limit=off\nauto_merge=${to}\n`);
const saysWithout = async () =>
  expect(await w.shown(7)).toMatchObject({ without_pstack: expect.stringContaining(WITHOUT) });

/** iStack itself asks GitHub, once, to merge this very commit. */
async function expectMerged(head: string) {
  await w.looks(2);
  const asked = w.github.calls.filter(([noun, verb]) => `${noun} ${verb}` === "pr merge");
  expect(asked.map((args) => args[args.indexOf("--match-head-commit") + 1])).toEqual([head]);
  expect(w.state(7)).toBe("merged");
  await saysWithout();
}

/** Ticket 7 has its PR open, with a change taken as trivial that the fresh agent passed. */
async function passed(acts: Record<string, string> = {}, answers: unknown[] = []) {
  w = await clashWorld({ "7/1": SAYS_SO + CHANGES, ...acts }, [7], {}, answers);
  await w.finish(7);
  await saysWithout();
  await w.checks();
  expect(last()).toMatchObject({ verdict: "ship", head: pr().head });
  expect(risks()).toEqual(["low"]);
}

describe("a change taken as trivial", FLOW, () => {
  it("merges by itself once the fresh agent passed it, and says that it went without pstack", async () => {
    await passed();
    const { head } = pr();
    await expectMerged(head);
    const { shipped, merged: byIstack } = await w.report();
    expect([...shipped, ...byIstack]).toMatchObject([
      { number: 7, without_pstack: expect.stringContaining(WITHOUT) },
    ]);
    expect(w.onMain(SHARED)).toBe("one\ntwo of 7\nthree");
  });

  it.each<[string, () => unknown, () => unknown]>([
    ["the switch is off", () => autoMerge("off"), () => autoMerge("on")],
    [
      "CI failed on it",
      () => pr().ciOf.set(pr().head, "red"),
      () => pr().ciOf.set(pr().head, "green"),
    ],
  ])("waits while %s", async (_, hold, lets) => {
    await passed();
    await hold();
    for (let i = 0; i < 2; i++) {
      await w.checks();
      await w.merges.poll();
    }
    expect(w.state(7)).toBe("in_review");
    await saysWithout();
    await lets();
    await w.looks(2);
    expect(w.state(7)).toBe("merged");
  });

  it("waits for the user once its pull request really changes something high risk", async () => {
    await passed();
    await w.push(SETTINGS, "export const a = 1;\n", "One more thing", pr().branch);
    await w.looks(3);
    const why = `it changes ${SETTINGS}, which is high risk though its ticket says low`;
    expect(last()).toMatchObject({ verdict: "ship", head: pr().head });
    expect(last()?.result?.group?.why).toBe(`it is high risk: ${why}`);
    expect(await waits()).toBe(`${why}, so it waits for you`);
    expect(w.state(7)).toBe("in_review");
    await saysWithout();
  });

  it("is checked again as medium before it merges once its label says so after its pass", async () => {
    await passed({}, [answer("ship"), safely()]);
    const { issue, head } = pr();
    issue.labels = issue.labels.map((label) => label.replace(/^risk:.*/, "risk:medium"));
    await w.merges.poll();
    expect(await waits()).toBe(
      "it is medium risk, and its check hasn't shown what makes it safe, so iStack checks it again as that",
    );
    expect(w.state(7)).toBe("in_review");
    await w.checks();
    expect(risks()).toEqual(["low", "medium"]);
    expect(last()?.head).toBe(head);
    expect(last()?.result?.safety?.status).toBe("proven");
    await expectMerged(head);
  });

  it("waits for the user once its label says high after its pass", async () => {
    await passed();
    const { issue } = pr();
    issue.labels = issue.labels.map((label) => label.replace(/^risk:.*/, "risk:high"));
    await w.merges.poll();
    expect(await waits()).toBe(HELD);
    expect(w.state(7)).toBe("in_review");
    await saysWithout();
  });
});

describe("a clash of a change taken as trivial", FLOW, () => {
  /** Someone else's change of the same line merged, with high-risk code and a test beside it. */
  const clashes = async () => {
    await w.push("a.test.ts", "it('works');\n", "Test it");
    await w.push(SETTINGS, "export const a = 1;\n", "Set it");
    await w.push(SHARED, "one\ntwo of someone\nthree\n", "Say it better (#55)");
  };

  it("is still trivial to settle whatever the others changed, which isn't its own", async () => {
    await passed({ "7/2": SAYS_SO + SETTLES });
    await clashes();
    await w.looks(3);
    expect(w.runs(7)).toEqual([
      ["pr", null],
      ["pr", 107],
    ]);
    expect(w.state(7)).toBe("merged");
    await saysWithout();
  });

  it("isn't once settling it changes something high risk: nothing is pushed, and its agent settles it with pstack", async () => {
    const more = `echo 'export const b = 2;' >> ${SETTINGS}\n`;
    // The work of the refused run is back in the next one's clone, which takes the high-risk part out again.
    await passed({
      "7/2": SAYS_SO + more + SETTLES,
      "7/3": `git checkout -q newest-base -- ${SETTINGS}\n${SETTLES}`,
    });
    const { head } = pr();
    await clashes();
    await w.looks(2);
    expect(w.runs(7).at(-1)).toEqual(["not_trivial", 107]);
    expect(pr().head).toBe(head);
    await w.look();
    expect(w.runs(7).at(-1)).toEqual(["pr", 107]);
    expect(w.brief(7, 3)).toMatch(/settings\.ts, which is high risk, so do all of it with pstack/);
    expect(w.brief(7, 3)).toMatch(/> shared\.md\n> Changed on main by PR #55\./);
    expect(w.tries(7)).toBe(0);
    await w.looks(2);
    expect(await w.shown(7)).toMatchObject({
      state: "merged",
      without_pstack: expect.stringContaining("Its first version went without pstack"),
    });
  });
});
