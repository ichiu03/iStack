// Clearing this Mac of what finished tickets left (engine/src/conductor/cleanup.ts and leftovers.ts), with
// iStack on two repos that each have a ticket #7: one's ticket says nothing of what the other's left.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  type BothRepos,
  bothGoing,
  closeAll,
  FLOW,
  SOON,
} from "../../test-support/both-repos-world.ts";
import { ON, OWN, SECOND } from "../../test-support/repo-pair.ts";
import { switchReviews, TICKET } from "../../test-support/review-world.ts";
import { type CleanedLeftovers, type Leftovers, ROUTES, type Ticket } from "../src/api.ts";
import { CLOSED_MS, Cleanups } from "../src/conductor/cleanup.ts";

afterEach(closeAll);

const REPOS = [OWN, SECOND] as const;
const ONLY_HERE = "only-here.txt";
const copyOf = (b: BothRepos, repo: string) => b.file(`work/${repo}/issue-${TICKET}-1`);
const look = (b: BothRepos) =>
  new Cleanups({ runner: b.engine().runner, temp: b.file("temp") }).look();

/** Both repos' ticket was built and has its pull request, and each run left a copy with a file no one else has. */
async function bothBuilt() {
  const b = await bothGoing({
    settings: ON,
    registry: (text) => switchReviews(text, false),
  });
  for (const repo of REPOS) {
    await expect.poll(() => b.state(repo), SOON).toBe("awaiting_approval");
    await b.approve(repo);
  }
  await expect
    .poll(() => REPOS.map((repo) => b.state(repo)), SOON)
    .toEqual(["in_review", "in_review"]);
  await expect
    .poll(() => REPOS.map((repo) => existsSync(copyOf(b, repo))), SOON)
    .toEqual([false, false]);
  for (const [repo, { origin }] of [
    [OWN, b.w],
    [SECOND, b.w2],
  ] as const) {
    const at = copyOf(b, repo);
    execFileSync("git", ["clone", "-q", origin, at]);
    execFileSync("git", ["-C", at, "remote", "remove", "origin"]);
    await writeFile(join(at, ".git/config"), "[core]\n\tbare = false\n");
    await writeFile(join(at, ONLY_HERE), `Of ${repo}`);
  }
  return b;
}
/** What is on this Mac of each repo's ticket: its copy, and what its run left beside its log. */
const left = (b: BothRepos) =>
  REPOS.map((repo) => [
    existsSync(copyOf(b, repo)),
    readdirSync(b.file(`runs/${repo}`)).length > 1,
  ]);
const asked = (b: BothRepos) =>
  REPOS.map((repo) =>
    b.inStore((s) => s.keptCopies({ repo, number: TICKET })).map(({ choice }) => choice),
  );
/** The user's word on a repo's copy, as its board shows it. */
async function answer(b: BothRepos, repo: string, choice: string) {
  const [copy] = (await b.shown(repo))?.copies ?? [];
  const { attempt, print } = copy ?? {};
  return b.post(ROUTES.conductorCopy, { repo, number: TICKET, attempt, print, choice });
}

it(
  "clears what a merged ticket left, and nothing of the other repo's ticket of that number",
  FLOW,
  async () => {
    const b = await bothBuilt();
    expect(left(b)).toEqual([
      [true, true],
      [true, true],
    ]);
    b.inStore((s) => s.setState(SECOND, TICKET, "merged", b.now()));
    // From here on only the clean-up is at work, so that all GitHub is asked is its own.
    await b.engine().work.stop();
    await b.engine().others.stop();
    const before = [b.own, b.second].map(({ calls }) => calls.length);
    await look(b);
    expect(asked(b)).toEqual([[null], [null]]); // of each run's own copy
    expect(left(b)).toEqual([
      [true, true],
      [true, false],
    ]);
    // The yes to one is none to the other, though both have the same number and hold the same.
    expect((await answer(b, SECOND, "delete")).status).toBe(200);
    expect(asked(b)).toEqual([[null], ["delete"]]);
    await look(b);
    expect(left(b)).toEqual([
      [true, true],
      [false, false],
    ]);
    expect(asked(b)).toEqual([[null], []]);
    // It is asked on this Mac alone: nothing of it goes to GitHub, one's or the other's.
    expect([b.own, b.second].map(({ calls }) => calls.length)).toEqual(before);
  },
);

it("asks each repo's own GitHub whether a ticket is closed for good", FLOW, async () => {
  const b = await bothBuilt();
  const closedAt = new Date(Date.now() - CLOSED_MS - 60_000).toISOString();
  // Closed in both, as far as the store knows; iStack's own was opened again since.
  for (const [repo, { github }] of [
    [OWN, b.own],
    [SECOND, b.second],
  ] as const) {
    b.inStore((s) => {
      s.setState(repo, TICKET, "needs_user", b.now());
      const { state, created_at, updated_at, ...facts } = s.ticket(repo, TICKET) as Ticket;
      s.upsert({ ...facts, github: "closed" }, b.now());
    });
    if (repo === SECOND) Object.assign(github.issue, { state: "CLOSED", closedAt });
  }
  await look(b);
  expect(left(b)).toEqual([
    [true, true],
    [true, false],
  ]);
});

it(
  "lists all repos' old leftovers, says whose each is, and deletes only the one that is agreed to",
  FLOW,
  async () => {
    const b = await bothBuilt();
    const list = await b.get<Leftovers>(ROUTES.leftovers);
    const named = list.items.map(({ what }) => what).sort();
    expect(named).toEqual([
      `Ticket #${TICKET} of ${SECOND}, try 1: its copy of the project`,
      `Ticket #${TICKET}, try 1: its copy of the project`,
    ]);
    const yes = list.items.filter(({ what }) => what.includes(SECOND)).map(({ id }) => id);
    const shown = list.items.map(({ id }) => id);
    const { body } = await b.post(ROUTES.leftovers, { shown, yes });
    expect((body as CleanedLeftovers).deleted).toBe(1);
    expect(REPOS.map((repo) => existsSync(copyOf(b, repo)))).toEqual([true, false]);
  },
);
