// Merging by itself in tests, on a ticket whose PR is in review (review-world.ts): a GitHub that also
// knows how to merge and what it thinks of merging, an engine that merges (Merges) and serves its
// routes over it, and a clock the test moves on. Nothing polls unless a test starts it.
import type { AddressInfo } from "node:net";
import {
  type AutoMergeSetting,
  type CatchUp,
  type CatchUpAnswer,
  ROUTES,
} from "../engine/src/api.ts";
import { Merges } from "../engine/src/conductor/merges.ts";
import { Runner } from "../engine/src/conductor/run.ts";
import type { Gh } from "../engine/src/gh.ts";
import { startEngine } from "../engine/src/server.ts";
import { FAKE_REPO } from "./github-fake.ts";
import { answer, BRANCH, openedWorld, PR, type WorldOptions } from "./review-world.ts";

export const MINUTE = 60_000;

/** test-guard's status when the PR changes a test nobody approved (ci/test-guard.ts). */
export const NEEDS_LABEL = {
  state: "failure",
  description: "Changes 1 existing test or check: add the tests-approved label to pass this check.",
};

/** The ticket's PR open and its run's review given `answers`; `ship` unless the test says otherwise. */
export async function mergeWorld(
  answers: unknown[] = [answer("ship")],
  options: WorldOptions = {},
) {
  const clock = { ahead: 0 };
  const now = () => new Date(Date.now() + clock.ahead);
  const { w } = await openedWorld(answers, { now, ...options });
  const github = {
    /** What GitHub says of merging the PR, on top of what review-world's says. */
    view: {
      ...{ isDraft: false, isCrossRepository: false, headRefName: BRANCH, baseRefName: "main" },
      mergeStateStatus: "CLEAN",
    },
    guard: { state: "success", description: "No existing tests or checks changed." },
    calls: [] as string[][],
    /** Runs before each call: throws to fail it, or changes what it will find. */
    before: async (_args: string[]): Promise<unknown> => undefined,
    /** What GitHub does with a merge it was asked for. */
    merge: async (head: string) => {
      if (head !== w.github.head)
        throw new Error("Head branch was modified. Review and try again.");
      w.github.merge();
    },
  };
  const gh: Gh = async (args) => {
    github.calls.push(args);
    await github.before(args);
    if (args[0] === "pr" && args[1] === "merge") {
      await github.merge(args[args.indexOf("--match-head-commit") + 1] ?? "");
      return "";
    }
    const said = await w.github.gh(args);
    if (args.some((arg) => arg.includes("mergeStateStatus"))) {
      return JSON.stringify({ ...JSON.parse(said), ...github.view });
    }
    if (!args.at(-1)?.endsWith("/status")) return said;
    return JSON.stringify({
      statuses: [{ context: "test-guard", target_url: "", ...github.guard }],
    });
  };
  const newMerges = (deps: Partial<{ gh: Gh; pollMs: number }> = {}) => {
    const runner = new Runner({ ...w.runner.deps, gh: deps.gh ?? gh });
    return new Merges({ runner, repo: FAKE_REPO, pollMs: deps.pollMs });
  };
  const merges = newMerges();
  const places = { workDir: w.file("work"), runsDir: w.file("runs") };
  const newServer = () =>
    startEngine({
      ...{ registryFile: w.file("agents.yaml"), settingsFile: w.file("settings"), gh, port: 0 },
      ...{ ledgerFile: w.file("ledger.jsonl"), ticketsFile: w.file("conductor.db") },
      ...{ repo: FAKE_REPO, build: "test", dispatch: { runner: w.runner, places } },
    });
  let server = await newServer();
  const shut = () => new Promise<void>((done) => server.close(() => done()));
  const ask = async (method: string, path: string, body?: object) => {
    const { port } = server.address() as AddressInfo;
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      ...(body && {
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    });
    return { status: res.status, body: await res.json() };
  };
  const set = async (auto_merge: string) => ask("PUT", ROUTES.autoMerge, { auto_merge });
  const report = async (method: string, path: string, body?: object) =>
    ((await ask(method, path, body)).body as CatchUpAnswer).report;

  return {
    ...{ w, github, merges, newMerges, ask, set, now },
    port: () => (server.address() as AddressInfo).port,
    setting: async () => (await ask("GET", ROUTES.autoMerge)).body as AutoMergeSetting,
    pass(ms: number) {
      clock.ahead += ms;
    },
    /** The calls that asked GitHub for a merge. */
    asked: () => github.calls.filter(([noun, verb]) => noun === "pr" && verb === "merge"),
    row: () => w.inStore((store) => store.merge(FAKE_REPO, PR)),
    state: () => w.ticket().state,
    /** Makes a report, as the user or the quitting app does. */
    catchUp: async (reason?: string) =>
      (await report("POST", ROUTES.catchUp, reason ? { reason } : {})) as CatchUp,
    lastReport: () => report("GET", ROUTES.catchUp),
    see: ({ id }: CatchUp) => report("POST", ROUTES.catchUpSeen, { id }),
    /** Stops the server and starts another on the same files, as a restart does. */
    async restart() {
      await shut();
      server = await newServer();
    },
    async close() {
      await merges.stop();
      await shut();
      await w.close();
    },
  };
}

export type MergeWorld = Awaited<ReturnType<typeof mergeWorld>>;
