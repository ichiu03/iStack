// A ticket whose pull request gets the group of fresh agents, in tests: merge-world.ts's, whose files
// are high risk unless the test says otherwise, with a GitHub that also says what changed between two
// commits. Reviewers answer what the test scripts, one answer for each time one is asked.
import { ReviewFailure } from "../engine/src/review/port.ts";
import { mergeWorld } from "./merge-world.ts";
import type { WorldOptions } from "./review-world.ts";

const modified = (filename: string) => ({ filename, status: "modified" });
/** Files `.istack/risk.yaml` doesn't rate, which a small fix may touch. */
const LOW = ["a.ts", "b.ts", "c.ts", "d.ts"].map(modified);
/** With a file it rates high, though the ticket says low. */
export const RISKY = [modified("engine/src/registry.ts"), modified("a.test.ts"), ...LOW];
/** With one it rates medium. */
export const MEDIUM = [modified("AGENTS.md"), ...LOW];
/** With none it does. */
export const PLAIN = [{ filename: "page-1.md", status: "added" }, ...LOW];

/** A change between two commits, of `lines` in each file. */
export const changed = (lines: number, ...names: string[]) => ({
  status: "ahead",
  files: names.map((filename) => ({
    ...{ filename, status: "modified", changes: lines },
    patch: `@@ -0,0 +1 @@${"\n+a".repeat(lines)}`,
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
  /** What GitHub says changed since a commit, where a test wants other than its own git; null for no answer. */
  const since = new Map<string, unknown>();
  github.answer = async (args) => {
    const from = /\/compare\/([0-9a-f]{40})\.\.\.[0-9a-f]{40}$/.exec(args.at(-1) ?? "")?.[1] ?? "";
    if (since.get(from) === null) throw new Error("dial tcp: no route to host");
    return since.get(from);
  };
  /** GitHub doesn't list the pull request's files, until it does again. */
  const offlineFiles = () => {
    github.before = async (args) => {
      if (args.at(-1)?.includes("/files")) throw new Error("HTTP 502");
    };
  };
  const onlineFiles = () => m.online();
  /** Checks the pull request, then puts its agent's fix on it, which makes it due for another check. */
  const fixed = async (name = "fixed.md") => {
    await w.review();
    const head = await w.push({ [name]: "Fixed.\n" });
    w.inStore((store) => store.keepOwnCommit(w.key, head, null));
    await w.reviews.poll();
  };
  /** The ticket is the user's, its tries used up, who asks for another look at the same commit. */
  const again = async () => {
    w.inStore((store) => {
      for (const state of ["awaiting_approval", "needs_user"] as const)
        if (store.ticket(w.key.repo, w.key.number)?.state !== state)
          store.setState(w.key.repo, w.key.number, state, m.now());
    });
    const { status } = await w.reviewAgain();
    if (status !== 200) throw new Error(`Review again answered ${status}`);
  };
  /** CI fails on the commit, which stands in for a check, then passes once it is run again. */
  const redThenGreen = async () => {
    for (const ci of ["red", "green", "green"] as const) {
      w.github.ci = ci;
      await w.review();
    }
  };
  /** Its last check is disputed, as by a fix run; or one before it, at `at`. */
  const disputed = (words: string, at?: string) =>
    w.inStore((store) => {
      const { repo, number } = w.key;
      const last = store.latestReview(repo, number);
      const { head, result: review } = last ?? {};
      if (!head || !review) throw new Error("no check to dispute");
      const attempt = store.attempts(repo, number).length;
      store.keepDispute(w.key, { attempt, head, at: at ?? last?.started_at ?? "", review, words });
    });
  return {
    ...{ ...m, disputed, again, redThenGreen, since, fixed, offlineFiles, onlineFiles },
    review: () => w.review(),
    /** The ticket as the window shows it. */
    shown: async () => (await w.board()).tickets[0],
    /** Its last review that ended with a verdict. */
    last: () => w.inStore((store) => store.latestReview(w.key.repo, w.key.number)),
  };
}

export type GroupWorld = Awaited<ReturnType<typeof groupWorld>>;
