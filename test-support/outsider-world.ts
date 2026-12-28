// The outside reviewer in tests: a pretend one on GitHub, on a ticket whose pull request is in review
// (merge-world.ts). GitHub shows its reviews and what it left on lines as the real one does, and it says
// something only when a test has it.
import type { GivenReview, Thread } from "../engine/src/review/outside.ts";
import { type PrWorld, prWorld } from "./autopilot-world.ts";
import { MINUTE } from "./merge-world.ts";

/** Who the outside reviewer is, unless a test says otherwise: an app, as the three services are. */
export const OUTSIDER = "coderabbitai[bot]";

const authorOf = (login: string) => ({
  login: login.replace(/\[bot\]$/, ""),
  __typename: login.endsWith("[bot]") ? "Bot" : "User",
});

interface Said {
  by?: string;
  body?: string;
  head?: string;
  /** What it left on a line, in its own words. */
  line?: string;
}

/** What GitHub has of a PR's reviews; `head` and `now` say what is so as each is written. */
export function reviewsOnGitHub(head: () => string, now: () => Date) {
  const page = { hasNextPage: false, endCursor: null };
  const on = { reviews: [] as GivenReview[], threads: [] as Thread[], main: "main", into: "main" };
  return {
    on,
    /** One more review, as whoever writes it hands it in. */
    review(state: string, { by = OUTSIDER, body = "", head: of = head(), line }: Said = {}) {
      const id = `R${on.reviews.length + 1}`;
      const [author, submittedAt] = [authorOf(by), now().toISOString()];
      const made = { id, state, body, submittedAt, author, commit: { oid: of } };
      on.reviews.push(made);
      if (line !== undefined)
        on.threads.push({
          ...{ isResolved: false, isOutdated: false, path: "page-1.md", line: 1 },
          comments: { nodes: [{ author, body: line, pullRequestReview: { id } }] },
        });
      return made;
    },
    answer: () => ({
      data: {
        repository: {
          defaultBranchRef: { name: on.main },
          pullRequest: {
            ...{ headRefOid: head(), baseRefName: on.into },
            reviews: { pageInfo: page, nodes: on.reviews },
            reviewThreads: { pageInfo: page, nodes: on.threads },
          },
        },
      },
    }),
  };
}

const isPost = (args: string[]) => args.includes("--method") && args.includes("POST");

/** The ticket's pull request, with the outside reviewer named; `login` "" for nobody. */
export async function outsiderWorld(
  answers?: unknown[],
  options: Parameters<typeof prWorld>[1] = {},
  login = OUTSIDER,
) {
  const m: PrWorld = await prWorld(answers, options);
  const { w, github } = m;
  Object.assign(w.runner.deps, { gh: m.gh });
  const outsider = reviewsOnGitHub(() => w.github.head, m.now);
  /** Who GitHub knows, by login in small letters. */
  const accounts: Record<string, { login: string; type: string }> = {
    "coderabbitai[bot]": { login: OUTSIDER, type: "Bot" },
    "greptile-apps[bot]": { login: "greptile-apps[bot]", type: "Bot" },
    "someone-else": { login: "Someone-Else", type: "User" },
    "acme-inc": { login: "Acme-Inc", type: "Organization" },
    "github-actions[bot]": { login: "github-actions[bot]", type: "Bot" },
  };
  const known = (path: string) => {
    const found = accounts[decodeURIComponent(path.slice("users/".length)).toLowerCase()];
    if (!found) throw new Error("Command failed: gh api\ngh: Not Found (HTTP 404)");
    return found;
  };
  github.answer = async (args) => {
    if (args[1] === "graphql") return outsider.answer();
    if (args[1]?.startsWith("users/")) return known(args[1]);
    return args.some((arg) => arg.endsWith("/requested_reviewers")) ? {} : undefined;
  };
  const name = (typed: string) => m.ask("PUT", "/settings/outside-reviewer", { login: typed });
  if (login) await name(login);
  return {
    ...{ ...m, outsider, accounts, name },
    /** GitHub was asked for its reviews this often. */
    lookedUp: () => github.calls.filter((args) => args[1] === "graphql").length,
    /** What iStack asked it on GitHub. */
    asks: () =>
      github.calls
        .filter((args) => isPost(args))
        .flatMap((args) => args.filter((arg) => /^body=@|^reviewers/.test(arg))),
    /** Each watch looks once, a while later, and what that starts ends. */
    async look(minutes = 6) {
      m.pass(minutes * MINUTE);
      await w.review();
      await m.merges.poll();
    },
    /** The ticket's next run, started by the engine that this GitHub answers, to its end. */
    async run() {
      const { status } = await m.ask("POST", "/conductor/dispatch", w.key);
      await w.runner.idle();
      return status;
    },
    last: () => w.inStore((store) => store.latestReview(w.key.repo, w.key.number)),
    notes: () =>
      w.inStore((store) => store.latestReview(w.key.repo, w.key.number)?.notes ?? []).join("; "),
    settle: (how: "without" | "ask") =>
      m.ask("POST", how === "ask" ? "/conductor/ask-outside" : "/conductor/without-outside", w.key),
    /** The ticket as the board has it. */
    shown: async () => (await w.board()).tickets.find(({ number }) => number === w.key.number),
  };
}

export type OutsiderWorld = Awaited<ReturnType<typeof outsiderWorld>>;
