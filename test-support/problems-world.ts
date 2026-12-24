// The drafts made of what agents report, in tests: Alfred's fakes (alfred-world.ts), a store with a ticket
// #7 whose agent has reported problems, and the watch that makes drafts of them, which looks only when
// the test says so. Nothing touches ~/.istack or a real repo.
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { rulesPath } from "../engine/src/alfred/rules.ts";
import type { AgentDraft } from "../engine/src/api.ts";
import { ADAPTERS } from "../engine/src/conductor/workers.ts";
import type { Gh } from "../engine/src/gh.ts";
import { Problems, type ProblemsDeps } from "../engine/src/problems/problems.ts";
import type { ClaudeTurn } from "./alfred-claude-cli.ts";
import type { GhWorld } from "./alfred-gh-cli.ts";
import { fakes, issue, REPO, ticketBody } from "./alfred-world.ts";
import { seedProblem, seedRun } from "./review-seed.ts";
import { storeAt } from "./starts-world.ts";
import { REGISTRY } from "./worker-fake.ts";

export const TITLE = "Issue 7";
export const WHY = "The page it names was removed in May.";

/** What Alfred answers: a draft, unless the test says otherwise. */
export const written = (over: object = {}, sections: Partial<Record<string, string>> = {}) => ({
  ...{ what: "It names the page that is there now.", same_as: null },
  draft: {
    ...{ title: "Fix the start page", type: "docs" },
    body: ticketBody(sections).replace("### Type\ndocs\n\n", ""),
  },
  ...over,
});

export async function problemsWorld(
  answers: ClaudeTurn[],
  { deps = {}, ...github }: Partial<GhWorld> & { deps?: Partial<ProblemsDeps> } = {},
) {
  const fake = await fakes(answers, { issues: [issue(7)], ...github });
  const { w, file } = fake;
  const gh: Gh = async (args, signal) =>
    (await promisify(execFile)(join(w.bin, "gh"), args, { env: w.env, signal })).stdout;
  const clock = { now: new Date() };
  const made: Problems[] = [];
  const store = <T>(work: Parameters<typeof storeAt<T>>[1]) => storeAt(file("conductor.db"), work);
  /** The watch of one engine; `pid` is that engine's, this test's own when left out. */
  const engine = (over: Partial<ProblemsDeps> = {}) => {
    const problems = new Problems({
      ...{
        storeFile: file("conductor.db"),
        registryFile: REGISTRY,
        settingsFile: file("settings"),
      },
      ...{ repo: REPO, gh, env: w.env, url: w.origin, command: join(w.bin, "claude") },
      ...{ rulesDir: rulesPath(import.meta.dirname), engineFiles: [], agents: ADAPTERS },
      ...{ owner: async () => ({ pid: process.pid, started: "" }), starts: true },
      ...{ now: () => clock.now, ...deps, ...over },
    });
    made.push(problems);
    return problems;
  };
  const problems = engine();
  /** One look, and all that it started, to its end. */
  const look = async (one = problems) => {
    await one.poll();
    await one.idle();
    await one.poll();
    return one.look();
  };
  const first = async () => (await look()).drafts[0] as AgentDraft;
  return {
    ...{ ...fake, clock, store, engine, problems, look, first },
    /** #7's agent says the ticket can't be done as it is. */
    wrong: (why = WHY, body = issue(7).body) =>
      store((s) => seedProblem(s, { repo: REPO, number: 7, title: TITLE, body }, w.dir, why)),
    /** The agent of a ticket, whose run opened a PR, listed these other problems. */
    spots(number: number, ...drafts: { title: string; body: string }[]) {
      store((s) => {
        seedRun(s, { repo: REPO, number, title: `Issue ${number}` }, w.dir, { pr: number + 100 });
        s.setState(REPO, number, "in_review", clock.now);
        s.keepSpotted({ repo: REPO, number, attempt: 1 }, drafts);
      });
    },
    /** A ticket the user has, as synced. */
    opens(number: number, title: string, github: "open" | "closed" = "open") {
      const labels = { type: "docs", risk: "low", size: "S", complexity: "low" };
      const facts = { repo: REPO, number, title, ...labels, github };
      store((s) => s.upsert({ ...facts, filed_at: clock.now.toISOString() }, clock.now));
    },
    /** The user's yes to a draft as it now is, done to its end. */
    async yes({ id }: { id: string }, one = problems) {
      const version = one.look().drafts.find((draft) => draft.id === id)?.version;
      await one.file({ id, version });
      await one.idle();
      return one.look().drafts.find((draft) => draft.id === id);
    },
    issue: async (number: number) =>
      (await fake.github()).issues.find((one) => one.number === number),
    /** Spends dollars of today's limit, which is $200. */
    spend: (usd: number) =>
      store((s) =>
        s.endAlfredRun(s.startAlfredRun("other", usd, clock.now.toISOString()), usd, "now"),
      ),
    callFile: () => readFile(file("agent-drafts.md"), "utf8").catch(() => ""),
    async close() {
      await Promise.all(made.map((one) => one.stop()));
    },
  };
}

export type ProblemsWorld = Awaited<ReturnType<typeof problemsWorld>>;
