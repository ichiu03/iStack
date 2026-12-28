// Several finished PRs at once, in tests: merge-world's, #107, and others like it on the same GitHub and in
// the same bare repo, each with its own branch, page and ticket. The engine's own merging and review watch
// go over them all, and each review they start is one check.
import { Merges } from "../engine/src/conductor/merges.ts";
import { Reviews } from "../engine/src/conductor/reviews.ts";
import { Runner } from "../engine/src/conductor/run.ts";
import type { Gh } from "../engine/src/gh.ts";
import { FAKE_REPO } from "./github-fake.ts";
import { MINUTE, mergeWorld } from "./merge-world.ts";
import { seedInReview } from "./review-seed.ts";
import { answer, ReviewGithub, scripted, TICKET_BODY } from "./review-world.ts";

/** The PR or ticket a gh call is about, by its number, or its comment's; a ticket's PR is the ticket's number and 100. */
const NUMBER =
  /^(?:pr (?:view|diff|merge|edit)|issue view) (\d+) |\/(?:pulls|issues)\/(\d+)|\/comments\/(\d+)\d{3} /;

export type QueueWorld = Awaited<ReturnType<typeof queueWorld>>;

export async function queueWorld(numbers: number[]) {
  const m = await mergeWorld([]);
  const { w } = m;
  const others = numbers.map((number) => {
    const github = new ReviewGithub(w.github.origin, w.file("no-prs.json"), number);
    github.issue.body = TICKET_BODY;
    return github;
  });
  const all = [w.github, ...others];
  /** The PRs merged, in that order, each with whether all of `main` was in what had passed. */
  const merged: { pr: number; newest: boolean }[] = [];
  /** The PRs whose branch GitHub was asked to bring up to date, in that order. */
  const updated: number[] = [];
  const mergedAt = new Map<number, string>();
  const hooks = {
    /** Runs before each call: throws to fail it. */
    before: async (_args: string[]): Promise<unknown> => undefined,
    /** What GitHub says of a PR besides, by its ticket, such as that it is a draft. */
    view: new Map<number, object>(),
  };

  const about = (args: string[]): ReviewGithub => {
    const said = NUMBER.exec(`${args.join(" ")} `);
    const number = Number(said?.[1] ?? said?.[2] ?? said?.[3] ?? 0);
    const sha = /[0-9a-f]{40}/.exec(args.join(" "))?.[0];
    const found = number
      ? all.find(({ ticket }) => ticket === number % 100)
      : all.find((one) => one.head === sha);
    return found ?? w.github;
  };
  const merge = (github: ReviewGithub, args: string[]) => {
    const { head, ticket } = github;
    if (args[args.indexOf("--match-head-commit") + 1] !== head)
      throw new Error("Head branch was modified. Review and try again.");
    const newest = github.git("merge-base", head, "main") === github.git("rev-parse", "main");
    merged.push({ pr: ticket + 100, newest });
    github.merge();
    mergedAt.set(ticket, `${m.now().toISOString().slice(0, 19)}Z`);
    return "";
  };
  /** What GitHub says of merging a PR, on top of what review-world's says. */
  const mergeable = ({ ticket }: ReviewGithub) => ({
    ...{ isDraft: false, isCrossRepository: false, mergeStateStatus: "CLEAN", labels: [] },
    ...{ headRefName: `istack/${ticket}/claude-code/1`, mergedAt: mergedAt.get(ticket) ?? null },
    ...hooks.view.get(ticket),
  });
  const gh: Gh = async (args) => {
    await hooks.before(args);
    const path = args.find((arg) => arg.startsWith(`repos/${FAKE_REPO}/`)) ?? "";
    const checks = m.github.switches.answer(path.slice(`repos/${FAKE_REPO}/`.length));
    if (checks !== undefined) return JSON.stringify(checks);
    const github = about(args);
    if (args[0] === "pr" && args[1] === "merge") return merge(github, args);
    if (args.some((one) => one.endsWith("/update-branch"))) updated.push(github.ticket + 100);
    const said = await github.gh(args);
    if (!args.some((one) => one.includes("mergeStateStatus"))) return said;
    return JSON.stringify({ ...JSON.parse(said), ...mergeable(github) });
  };

  const runner = new Runner({ ...w.runner.deps, gh });
  const claude = scripted(
    "claude",
    Array.from({ length: 50 }, () => answer("ship")),
  );
  const reviews = new Reviews({ runner, repo: FAKE_REPO, reviewers: [claude.reviewer] });
  const merges = new Merges({ runner, repo: FAKE_REPO });

  const main = w.github.git("rev-parse", "main");
  w.inStore((store) => {
    for (const github of others) {
      const { ticket } = github;
      github.git("update-ref", `refs/heads/istack/${ticket}/claude-code/1`, main);
      github.commit({ [`page-of-${ticket}.md`]: "The page.\n" });
      github.issue.title = `Ticket ${ticket}`;
      seedInReview(store, FAKE_REPO, w.dir, ticket, github.issue.title);
      store.setBody(FAKE_REPO, ticket, TICKET_BODY);
      store.approveBody(FAKE_REPO, ticket);
    }
    for (const { ticket, head } of all)
      store.keepOwnCommit({ repo: FAKE_REPO, number: ticket }, head, 1);
  });
  await m.set("on");

  /** Every review that can start, to its end. */
  const review = async () => {
    for (let seen = -1; seen < claude.seen.length; ) {
      seen = claude.seen.length;
      await reviews.poll();
      await reviews.idle();
    }
  };
  return {
    ...{ m, w, gh, runner, reviews, merges, hooks, merged, updated, review },
    of: (ticket: number) => all.find((one) => one.ticket === ticket) as ReviewGithub,
    /** The PR each check was of, in that order. */
    checks: () => claude.seen.map(({ pr }) => pr.number),
    why: (pr: number) => w.inStore((store) => store.merge(FAKE_REPO, pr)?.why ?? null),
    /** One look at all that is due, on a `main` that passes its own checks after each merge. */
    async look() {
      m.pass(5 * MINUTE);
      w.inStore((store) => {
        for (const row of store.mainWatches(FAKE_REPO)) store.putWatch({ ...row, state: "fine" });
      });
      await merges.poll();
    },
    async close() {
      await merges.stop();
      await reviews.stop();
      await m.close();
    },
  };
}
