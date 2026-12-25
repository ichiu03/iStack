// iStack working on two repos at once (engine/src/repo-work.ts and other-repos.ts), from the ticket to the
// merge: one engine over two pretend GitHubs whose tickets and pull requests have the same numbers.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  type BothRepos,
  bothGoing,
  closeAll,
  FLOW,
  looksOf,
  mergedAll,
  SOON,
} from "../../test-support/both-repos-world.ts";
import { ON, OWN, SECOND } from "../../test-support/repo-pair.ts";
import { seededReview, seedInReview } from "../../test-support/review-seed.ts";
import { answer, PR, TICKET } from "../../test-support/review-world.ts";
import { Reviews } from "../src/conductor/reviews.ts";
import { Starts } from "../src/conductor/starts.ts";

afterEach(closeAll);

const states = (b: BothRepos) => [b.state(OWN), b.state(SECOND)];
/** Both repos' ticket has come, and the user has said yes to it. */
async function bothApproved(b: BothRepos) {
  await expect.poll(() => states(b), SOON).toEqual(["awaiting_approval", "awaiting_approval"]);
  for (const repo of [OWN, SECOND]) expect(await b.approve(repo)).toMatchObject({ status: 200 });
}

it(
  "does one ticket of each at once, from the yes to the merge, with everything kept apart",
  FLOW,
  async () => {
    const b = await bothGoing({ held: true });
    await bothApproved(b);
    await expect.poll(b.working, SOON).toEqual([OWN, SECOND]);
    expect([b.state(OWN), b.state(SECOND)]).toEqual(["running", "running"]);
    // Each agent stands in a copy of its own repo, with that repo's own rules.
    const rules = (repo: string) => `The rules of ${repo}.\n`;
    for (const repo of [OWN, SECOND]) {
      const [{ worktree = "" } = {}] = b.attempts(repo);
      expect(await readFile(join(worktree, "AGENTS.md"), "utf8")).toBe(rules(repo));
    }
    await b.go();
    await mergedAll(b, [OWN, SECOND]);
    for (const { repo, github, calls } of [b.own, b.second]) {
      // Its pull request was looked at once, by its own rules.
      const looks = b.seen.filter(({ pr }) => pr.repo === repo);
      expect(looks.map(({ pr, rules }) => [pr.number, rules.agents])).toEqual([[PR, rules(repo)]]);
      expect(b.attempts(repo)).toMatchObject([{ outcome: "pr", pr: PR }]);
      expect(b.inStore((s) => s.latestReview(repo, TICKET))).toMatchObject({ verdict: "ship" });
      // It was merged once, on its own GitHub, where main has it now beside that repo's own rules.
      expect(b.inStore((s) => s.merge(repo, PR))).toMatchObject({ state: "merged" });
      expect(calls.filter((args) => args.join(" ").startsWith("pr merge"))).toHaveLength(1);
      expect(github.git("show", `main:change-${TICKET}.md`)).toBe("a change");
      expect(`${github.git("show", "main:AGENTS.md")}\n`).toBe(rules(repo));
    }
    // Neither's name got to the other's GitHub, the text of its pull request, its agent or who checked it.
    const briefs = await b.w.calls();
    for (const [{ repo, calls }, other] of [
      [b.own, SECOND],
      [b.second, OWN],
    ] as const) {
      const bodies = calls.map((args) => args[args.indexOf("--body-file") + 1] ?? "");
      const files = bodies.filter((file) => file.endsWith(".md"));
      expect(files).not.toEqual([]);
      const its = [
        ...calls.flat(),
        ...(await Promise.all(files.map((file) => readFile(file, "utf8")))),
        ...briefs.filter(({ cwd }) => cwd.includes(`/${repo}/`)).map(({ brief }) => brief),
        ...b.seen.filter(({ pr }) => pr.repo === repo).map((input) => JSON.stringify(input)),
      ];
      expect(its.filter((text) => text.includes(other))).toEqual([]);
    }
    // A row each in the one ledger, the other repo's by name.
    const lines = (await readFile(b.file("ledger.jsonl"), "utf8")).trimEnd().split("\n");
    const rows = lines.map((line) => JSON.parse(line));
    expect(rows.map(({ repo, ticket, pr }) => [repo ?? OWN, ticket, pr]).sort()).toEqual([
      [SECOND, TICKET, PR],
      [OWN, TICKET, PR],
    ]);
  },
);

it("rates each repo's change by that repo's own risk rules", FLOW, async () => {
  const b = await bothGoing();
  b.second.rules = b.second.rules.replace("secrets/**", "**"); // so all of it is high risk there
  await bothApproved(b);
  // One look and it is merged in iStack's own; several fresh agents and then the user in the other.
  await mergedAll(b, [OWN]);
  await expect.poll(() => b.state(SECOND), SOON).toBe("needs_user");
  expect((await b.shown(SECOND))?.checkers?.title).toContain(
    `because it is high risk: it changes change-${TICKET}.md, which is high risk`,
  );
  expect(b.seen.filter(({ pr }) => pr.repo === OWN)).toHaveLength(1);
});

it("has one review going over both, while the settings allow one at a time", FLOW, async () => {
  const looks = looksOf(Reviews);
  let letGo = () => {};
  const going = new Promise<void>((done) => {
    letGo = done;
  });
  const review = async () => {
    await going;
    return answer("ship");
  };
  const b = await bothGoing({ review });
  await bothApproved(b);
  await expect.poll(() => states(b), SOON).toEqual(["in_review", "in_review"]);
  await expect.poll(() => b.seen.length, SOON).toBe(1);
  await looks();
  expect(b.seen).toHaveLength(1);
  expect(b.inStore((s) => s.openReviews())).toHaveLength(1);
  letGo();
  await expect.poll(() => b.seen.map(({ pr }) => pr.repo).sort(), SOON).toEqual([SECOND, OWN]);
  await mergedAll(b, [OWN, SECOND]);
});

it(
  "counts both repos' dollars toward the one daily limit, and stops both at it",
  FLOW,
  async () => {
    const looks = looksOf(Starts);
    const b = await bothGoing();
    // Neither has reached it alone: $200 a day, of which each spent just over half.
    b.inStore((store) => {
      for (const repo of [OWN, SECOND]) {
        seedInReview(store, repo, b.w.dir, 8, "An earlier one");
        const claim = {
          ...seededReview(repo, 8, "a".repeat(40)),
          started_at: b.now().toISOString(),
        };
        store.startReview(claim, 0);
        const ended_at = b.now().toISOString();
        store.discardReview(claim, { usd: 101, failed: false, stopped: true, ended_at });
        store.setState(repo, 8, "merged", b.now());
      }
    });
    await bothApproved(b);
    await looks();
    expect(states(b)).toEqual(["approved", "approved"]);
    for (const repo of [OWN, SECOND])
      expect((await b.shown(repo))?.start).toMatchObject({ state: "daily_limit" });
    await b.settings(`${ON}daily_limit=off\n`);
    await expect.poll(() => states(b), SOON).toEqual(["in_review", "in_review"]);
  },
);
