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
import { Switches } from "./github-switches.ts";
import { seededReview, seedInReview } from "./review-seed.ts";
import { answer, BRANCH, openedWorld, PR, TICKET, type WorldOptions } from "./review-world.ts";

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
  const { w, seen } = await openedWorld(answers, { now, ...options });
  const github = {
    /** What GitHub says of merging the PR, on top of what review-world's says. */
    view: {
      ...{ isDraft: false, isCrossRepository: false, headRefName: BRANCH, baseRefName: "main" },
      mergeStateStatus: "CLEAN",
      labels: [] as { name: string }[],
    },
    /** The PR's changed files as GitHub lists them; null for what its branch really changes. */
    files: null as
      | { filename: string; previous_filename?: string; status: string; patch?: string }[]
      | null,
    /** Who put labels on it, and when. */
    events: [] as { event: string; label: { name: string }; actor: object; created_at: string }[],
    mergedAt: null as string | null,
    guard: { state: "success", description: "No existing tests or checks changed." },
    /** Which of its checks are on. */
    switches: new Switches(FAKE_REPO),
    calls: [] as string[][],
    /** Runs before each call: throws to fail it, or changes what it will find. */
    before: async (_args: string[]): Promise<unknown> => undefined,
    /** What GitHub answers a call this fake doesn't know, like one about another PR; else undefined. */
    answer: async (_args: string[]): Promise<unknown> => undefined,
    /** What GitHub does with a merge it was asked for. */
    merge: async (head: string) => {
      if (head !== w.github.head)
        throw new Error("Head branch was modified. Review and try again.");
      w.github.merge();
    },
  };
  // Also when a test merges it, as the user does: GitHub keeps when, in whole seconds.
  const merge = w.github.merge.bind(w.github);
  w.github.merge = () => {
    merge();
    github.mergedAt = `${now().toISOString().slice(0, 19)}Z`;
  };
  const STATUS: Record<string, string> = { A: "added", M: "modified", D: "removed" };
  const changed = () => {
    const lines = w.github.git("diff", "--name-status", "--no-renames", `main...${w.github.head}`);
    return lines.split("\n").flatMap((line) => {
      const [letter = "", filename] = line.split("\t");
      return filename ? [{ filename, status: STATUS[letter] ?? "changed" }] : [];
    });
  };
  const lists: Record<string, () => unknown[]> = {
    [`pulls/${PR}/files`]: () => github.files ?? changed(),
    [`issues/${PR}/events`]: () => github.events,
  };
  /** What `main` has that the commit it is compared to lacks. */
  const compared = (args: string[]) => {
    const head = /\/compare\/([0-9a-f]{40})\.\.\.main$/.exec(args.at(-1) ?? "")?.[1];
    if (!head) return undefined;
    const ahead_by = Number(w.github.git("rev-list", "--count", `${head}..main`));
    return { ahead_by, merge_base_commit: { sha: w.github.git("merge-base", head, "main") } };
  };
  /** What GitHub answers a read. */
  const read = async (args: string[]) => {
    const path = args.at(-1)?.replace(`repos/${FAKE_REPO}/`, "").replace("?per_page=100", "") ?? "";
    if (args[0] === "api" && lists[path]) return JSON.stringify([lists[path]()]);
    const said = await w.github.gh(args);
    if (args.some((arg) => arg.includes("mergeStateStatus"))) {
      return JSON.stringify({ ...JSON.parse(said), mergedAt: github.mergedAt, ...github.view });
    }
    if (!args.at(-1)?.endsWith("/status")) return said;
    return JSON.stringify({
      statuses: [{ context: "test-guard", target_url: "", ...github.guard }],
    });
  };
  /** Keeps the call, and answers what GitHub says of its checks. Those reads, with the default
   * branch's name, are kept apart: `calls` has the rest. */
  const ofChecks = (args: string[]) => {
    const asked = args.find((arg) => arg.startsWith(`repos/${FAKE_REPO}`)) ?? "";
    const path = asked.slice(`repos/${FAKE_REPO}/`.length);
    const said = args.includes("--method") ? undefined : github.switches.answer(path);
    if (said !== undefined || args.includes(".default_branch")) github.switches.asked.push(path);
    else github.calls.push(args);
    return said;
  };
  const answered = async (args: string[]) => {
    if (args[1] === `repos/${FAKE_REPO}/commits/main`) return w.github.git("rev-parse", "main");
    const found = (await github.answer(args)) ?? compared(args);
    return found === undefined ? read(args) : JSON.stringify(found);
  };
  const gh: Gh = async (args) => {
    const said = ofChecks(args);
    await github.before(args);
    if (said !== undefined) return JSON.stringify(said);
    if (args[0] === "pr" && args[1] === "merge") {
      await github.merge(args[args.indexOf("--match-head-commit") + 1] ?? "");
      return "";
    }
    return answered(args);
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
    ...{ w, seen, gh, github, merges, newMerges, ask, set, now },
    port: () => (server.address() as AddressInfo).port,
    setting: async () => (await ask("GET", ROUTES.autoMerge)).body as AutoMergeSetting,
    /** GitHub can't be reached, until it can again. */
    offline() {
      github.before = async () => {
        throw new Error("dial tcp: no route to host");
      };
    },
    online() {
      github.before = async () => undefined;
    },
    /** test-guard asks for the user's label from now on. */
    wantLabel() {
      github.guard = NEEDS_LABEL;
    },
    pass(ms: number) {
      clock.ahead += ms;
    },
    /** A person has put `tests-approved` on the PR, so that nothing waits for it. */
    userApproves() {
      const [actor, name] = [{ type: "User" }, "tests-approved"];
      github.events.push({
        ...{ event: "labeled", created_at: "2026-12-22T00:00:00Z" },
        ...{ label: { name }, actor },
      });
      github.view.labels.push({ name });
    },
    /** The ticket's issue says this risk from now on. */
    rate(risk: string) {
      const kept = w.github.issue.labels.filter((label) => !/^risk:/.test(label));
      w.github.issue.labels = [...kept, `risk:${risk}`];
    },
    /** The calls that asked GitHub for a merge. */
    asked: () => github.calls.filter(([noun, verb]) => noun === "pr" && verb === "merge"),
    row: () => w.inStore((store) => store.merge(FAKE_REPO, PR)),
    /** One more ticket is ready to merge, its PR (`number + 100`) reviewed as the first one's was. */
    readyToo: (number: number) =>
      w.inStore((store) => {
        const result = store.latestReview(FAKE_REPO, TICKET)?.result;
        if (!result) throw new Error("the first one has no review yet");
        seedInReview(store, FAKE_REPO, w.dir, number, `Ticket ${number}`);
        const claim = seededReview(FAKE_REPO, number, w.github.head);
        store.startReview({ ...claim, base: "main" }, 0);
        store.endReview(claim, { result, comment: "posted", usd: 1, ended_at: claim.started_at });
      }),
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
