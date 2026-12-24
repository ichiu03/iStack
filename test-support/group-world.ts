// A ticket whose pull request gets the group of fresh agents, in tests: merge-world.ts's, whose files
// are high risk unless the test says otherwise, with a GitHub that also says what changed between two
// commits. Reviewers answer what the test scripts, one answer for each time one is asked.
import { ReviewFailure } from "../engine/src/review/port.ts";
import { mergeWorld } from "./merge-world.ts";
import type { WorldOptions } from "./review-world.ts";

/** A file `.istack/risk.yaml` rates high, though the ticket says low. */
export const RISKY = [{ filename: "engine/src/registry.ts", status: "modified" }];
/** One it doesn't rate. */
export const PLAIN = [{ filename: "page-1.md", status: "added" }];

/** A change between two commits, of `lines` in each file. */
export const changed = (lines: number, ...names: string[]) => ({
  status: "ahead",
  files: names.map((filename) => ({
    ...{
      filename,
      status: "modified",
      changes: lines,
      patch: `@@ -0,0 +1 @@${"\n+a".repeat(lines)}`,
    },
  })),
});

/** A checker that ends without an answer, as one that ran out does; it cost $2. */
export const crashes = () => {
  throw new ReviewFailure("claude ended error_max_budget_usd", "fake-1", 2, true);
};
/** One whose claude can't review at all for now. */
export const signedOut = () => {
  throw new ReviewFailure("Not logged in", "fake-1", 0);
};

export async function groupWorld(answers: unknown[], files = RISKY, options: WorldOptions = {}) {
  const m = await mergeWorld(answers, options);
  const { w, github } = m;
  Object.assign(w.runner.deps, { gh: m.gh });
  github.files = files;
  /** What GitHub says changed between two commits, by the first; anything else fails as offline does. */
  const since = new Map<string, unknown>();
  github.answer = async (args) => {
    const from = /\/compare\/([0-9a-f]{40})\.\.\.[0-9a-f]{40}$/.exec(args.at(-1) ?? "")?.[1];
    if (from && !since.has(from)) throw new Error("dial tcp: no route to host");
    return from && since.get(from);
  };
  /** Checks the pull request, then puts its agent's fix on it, which makes it due for another check. */
  const fixed = async (name = "fixed.md") => {
    await w.review();
    const head = await w.push({ [name]: "Fixed.\n" });
    w.inStore((store) => store.keepOwnCommit(w.key, head, null));
    await w.reviews.poll();
  };
  return {
    ...{ ...m, since, fixed },
    review: () => w.review(),
    /** The ticket as the window shows it. */
    shown: async () => (await w.board()).tickets[0],
    /** Its last review that ended with a verdict. */
    last: () => w.inStore((store) => store.latestReview(w.key.repo, w.key.number)),
  };
}

export type GroupWorld = Awaited<ReturnType<typeof groupWorld>>;
