// What one repo's set must not take from another's, or write on it, with iStack at work on two: the minutes the
// user looked, tries, the Mac while a check runs, the user's no to merges, and what they were told.
import { writeFile } from "node:fs/promises";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import {
  type BothOptions,
  type BothRepos,
  bothGoing,
  closeAll,
  FLOW,
  mergedAll,
  SOON,
} from "../../test-support/both-repos-world.ts";
import { issue } from "../../test-support/github-fake.ts";
import { sqlOn } from "../../test-support/one-owner-world.ts";
import { closeWorlds, part, ranWorld, WHOLE } from "../../test-support/piece-world.ts";
import { onPlant, plantedWorld } from "../../test-support/planted-world.ts";
import { ON, OWN, SECOND } from "../../test-support/repo-pair.ts";
import { answer, PR, TICKET } from "../../test-support/review-world.ts";
import { roughWorld } from "../../test-support/rough-world.ts";
import { runsWith, startsWorld } from "../../test-support/starts-world.ts";
import { DOCS_TICKET } from "../../test-support/worker-fake.ts";
import { type AutopilotView, EFFORTS, ROUTES } from "../src/api.ts";
import { launch } from "../src/conductor/launch.ts";
import { ReviewMinutes } from "../src/conductor/review-minutes.ts";
import { openStore } from "../src/conductor/store.ts";
import { foldAttempts, readLedger } from "../src/ledger/ledger.ts";
import { OtherRepos } from "../src/other-repos.ts";
import { wrongWith } from "../src/wrong-with.ts";

afterEach(() => {
  vi.unstubAllEnvs();
});
afterEach(closeWorlds);
afterEach(closeAll);

/** Both at work, each with its ticket waiting for a yes. */
async function world(options: BothOptions = {}) {
  const b = await bothGoing(options);
  for (const repo of [OWN, SECOND])
    await expect.poll(() => b.state(repo), SOON).toBe("awaiting_approval");
  return b;
}
const rowsOf = async (b: BothRepos) =>
  foldAttempts(await readLedger(b.file("ledger.jsonl"))).map((row) => [
    row.repo ?? OWN,
    row.review_minutes,
  ]);

it("the minutes the user looked at a change go on its own repo's row", FLOW, async () => {
  const minutes = vi.spyOn(ReviewMinutes.prototype, "poll");
  const b = await world();
  // iStack's own row comes first, so that a look that takes both for one finds that.
  for (const repo of [OWN, SECOND]) {
    await b.approve(repo);
    await mergedAll(b, [repo]);
  }
  const look = { repo: SECOND, number: TICKET, visit: "v", pr: PR, waits: "check", ms: 120_000 };
  expect(await b.post(ROUTES.conductorLooked, look)).toMatchObject({ status: 200 });
  // The engine's own watches, looking now.
  for (const watch of new Set(minutes.mock.contexts as ReviewMinutes[])) await watch.poll();
  expect((await rowsOf(b)).sort()).toEqual([
    [SECOND, 2],
    [OWN, null],
  ]);
});

it(
  "a run that ends while GitHub refuses its repo loses no try, and no other starts till that is put right",
  FLOW,
  async () => {
    const b = await world({ held: true });
    await b.approve(SECOND);
    await expect.poll(b.working, SOON).toEqual([SECOND]);
    b.second.trouble = "refused";
    await b.go();
    await expect.poll(() => b.attempts(SECOND)[0]?.outcome, SOON).toBe("outside");
    await expect.poll(() => b.state(SECOND), SOON).toBe("approved"); // to go on by itself
    b.pass(3 * 60_000);
    await expect.poll(async () => (await b.repos()).repos[1]?.wrong, SOON).toBeTruthy();
    b.pass(60 * 60_000);
    await expect
      .poll(async () => (await b.shown(SECOND))?.start, SOON)
      .toMatchObject({ why: expect.stringContaining("doesn't show octo/second") });
    expect([b.state(SECOND), b.attempts(SECOND).length]).toEqual(["approved", 1]);
  },
);

it("a run whose own work is refused has failed, whatever its files are called", async () => {
  const w = await startsWorld(issue(7, DOCS_TICKET));
  onTestFinished(() => w.close());
  runsWith(w.runner, {
    pr: () => Promise.reject(new Error("it changes .github/workflows/timeout.yml")),
  });
  await w.start(7);
  await w.end(7);
  expect(w.attempts(7)).toMatchObject([
    { outcome: "failed", reason: "couldn't open its PR: it changes .github/workflows/timeout.yml" },
  ]);
});

it("a small pull request loses no try while GitHub refuses its repo", FLOW, async () => {
  const w = await ranWorld([`${part(1)}${WHOLE}`]);
  await w.look();
  expect(w.rows()).toMatchObject([{ state: "open", tries: 0 }]);
  vi.stubEnv("ISTACK_OWN_REPO", "octo/istack"); // as the other repo of an engine on two
  const { deps } = w.engine.runner;
  const { gh } = deps;
  deps.gh = async () => {
    throw new Error("gh: Not Found (HTTP 404)");
  };
  await w.look(3);
  expect(w.rows()).toMatchObject([{ state: "open", tries: 0 }]);
  // As before of a repo that is there, whose pull request alone GitHub doesn't show.
  deps.gh = async (args, ...rest) => {
    if (args.join(" ") === `api repos/${OWN}`) return "{}";
    if (args[0] === "api" && /commits\?per_page=1|pnpm-lock/.test(args[1] ?? "")) return "[]";
    if (args[0] === "pr") throw new Error("gh: Not Found (HTTP 404)");
    return gh(args, ...rest);
  };
  await w.look();
  expect(w.rows()).toMatchObject([{ state: "open", tries: 1 }]);
});

/** #90 of the other repo in the store, in that state. */
const theirs = (p: Awaited<ReturnType<typeof plantedWorld>>, state: "in_review" | "approved") =>
  p.w.inStore((s) => {
    const facts = { title: "Theirs", type: null, risk: null, size: null, complexity: null };
    const at = { github: "open" as const, filed_at: new Date().toISOString() };
    s.upsert({ ...facts, ...at, repo: SECOND, number: 90 }, new Date());
    sqlOn(p.w.file("conductor.db"), `UPDATE tickets SET state = '${state}' WHERE number = 90`);
  });

it("plants nothing while the other repo's work wants a check, unless that one is off", async () => {
  for (const state of ["in_review", "approved"] as const) {
    const p = await plantedWorld([onPlant("fix")]);
    onTestFinished(() => p.close());
    theirs(p, state);
    await writeFile(p.w.file("settings"), `planted_every=1\n${ON}`);
    await p.plant();
    expect(p.rows()).toEqual([]);
    await writeFile(p.w.file("settings"), `planted_every=1\nrepo.${SECOND}=off\n`);
    await p.plant();
    expect(p.rows()).toMatchObject([{ outcome: "caught" }]);
  }
});

it("a planted check that runs gives way to the other repo's change", async () => {
  const asked = Promise.withResolvers<void>();
  const over = Promise.withResolvers<unknown>();
  const reviewer = {
    name: "claude",
    review: async (input: { pr: { title: string }; signal: AbortSignal }) => {
      if (!input.pr.title.startsWith("Count"))
        return { raw: answer("ship"), model: "m", costUsd: 1 };
      input.signal.addEventListener("abort", () => over.resolve(null));
      asked.resolve();
      await over.promise;
      throw new Error("stopped");
    },
  };
  const p = await plantedWorld([], { reviewers: [reviewer as never] });
  onTestFinished(() => p.close());
  await writeFile(p.w.file("settings"), `planted_every=1\n${ON}`);
  await p.plants.poll();
  await asked.promise;
  await p.plants.poll();
  expect(p.rows()).toMatchObject([{ ended_at: null }]);
  theirs(p, "in_review");
  await p.plants.poll();
  await p.plants.idle();
  expect(p.rows()).toMatchObject([{ outcome: "unknown" }]);
});

it("plants nothing in a repo that went off while the change was made", async () => {
  const p = await plantedWorld([onPlant("fix")]);
  onTestFinished(() => p.close());
  let asks = 0;
  await p.plant(p.newPlants({ holds: async () => (asks++ ? "it is off" : null) }));
  expect([asks, p.rows()]).toEqual([2, []]);
});

it("starts no run in a repo that went off while GitHub was asked about its ticket", async () => {
  const w = await startsWorld(issue(7, DOCS_TICKET));
  onTestFinished(() => w.close());
  const { runner } = w;
  const places = { workDir: w.file("work"), runsDir: w.file("runs") };
  let asks = 0;
  const holds = async () => (asks++ ? "it is off" : null);
  const store = openStore(w.file("conductor.db"));
  onTestFinished(() => store.close());
  await expect(
    launch(store, { repo: OWN, number: 7 }, { ...runner.deps, runner, places, holds }),
  ).rejects.toThrow("it is off");
  expect(asks).toBe(2);
});

it(
  "a no to merges reaches a repo whose line can't be read since the engine started",
  FLOW,
  async () => {
    const b = await world({ held: true });
    await b.approve(SECOND);
    const { offer } = await b.get<AutopilotView>(ROUTES.autopilot, SECOND);
    const yes = { repo: SECOND, version: offer?.version, bed: false };
    expect(await b.post(ROUTES.autopilotOn, yes)).toMatchObject({ status: 200 });
    await b.settings("repo.octo=on\nauto_merge=on\n");
    await b.restart();
    expect((await b.repos()).repos).toHaveLength(1);
    expect(b.inStore((s) => s.autopilot(SECOND)?.merges)).toBe(true);
    expect(await b.ask("PUT", ROUTES.autoMerge, { auto_merge: "off" })).toMatchObject({
      status: 200,
    });
    expect(b.inStore((s) => s.autopilot(SECOND)?.merges)).toBe(false);
  },
);

it("another effort for the builder reaches such a repo too", FLOW, async () => {
  const b = await world();
  const effort = () => b.inStore((s) => s.routedTicket(SECOND, TICKET)?.route?.effort);
  const other = EFFORTS.find((one) => one !== effort());
  await b.settings("repo.octo=on\n");
  await b.restart();
  const said = await b.ask("PUT", ROUTES.roles, { role: "builder", effort: other });
  expect(said).toMatchObject({ status: 200 });
  expect(effort()).toBe(other);
});

it("says the same of the repos whichever of them the request names", FLOW, async () => {
  const b = await world();
  const all = (await b.repos()).repos;
  expect(all.map(({ repo, own }) => [repo, own])).toEqual([
    [OWN, true],
    [SECOND, false],
  ]);
  expect((await b.ask("GET", `${ROUTES.repos}?repo=${SECOND}`)).body.repos).toEqual(all);
});

it("refuses what is asked of a repo while the settings can't be read", FLOW, async () => {
  const b = await world();
  await b.settings("repo.octo=on\n");
  expect(await b.ask("GET", `${ROUTES.conductorBoard}?repo=${SECOND}`)).toEqual({
    status: 409,
    body: {
      error: expect.stringMatching(
        /^line 1 of the settings file.*, so nothing new starts on octo\/second$/,
      ),
    },
  });
});

it(
  "takes GitHub's limit on asking for no answer about the repo, and asks no more often",
  FLOW,
  async () => {
    const limited = async () => {
      throw new Error("gh: API rate limit exceeded for user ID 1. (HTTP 403)");
    };
    await expect(wrongWith(limited, SECOND)).rejects.toThrow("rate limit");
    const b = await world();
    const asked = vi.spyOn(b.second, "gh");
    const looks = () =>
      asked.mock.calls.filter(([args]) => args.join(" ") === `api repos/${SECOND}`);
    b.second.trouble = "refused";
    b.pass(3 * 60_000);
    await expect.poll(async () => (await b.repos()).repos[1]?.wrong, SOON).toBeTruthy();
    asked.mockImplementation(limited);
    const before = looks().length;
    b.pass(31_000);
    await expect.poll(() => looks().length, SOON).toBe(before + 1);
    b.pass(31_000);
    const { calls } = vi.spyOn(OtherRepos.prototype, "poll").mock;
    await expect.poll(() => calls.length, SOON).toBeGreaterThan(3);
    expect(looks()).toHaveLength(before + 1);
  },
);

it("what was told of one repo's autopilot leaves the other's to be told", async () => {
  const w = await startsWorld(issue(7, DOCS_TICKET));
  onTestFinished(() => w.close());
  const on_at = w.clock.now.toISOString();
  w.inStore((s) => {
    for (const repo of [SECOND, OWN]) {
      s.startAutopilot({ id: repo, repo, on_at, bed: false, words: null }, []);
      s.endAutopilot(repo, "user", w.clock.now);
    }
    s.setTold(OWN);
  });
  expect(w.inStore((s) => [s.untold(OWN), s.untold(SECOND)])).toEqual([undefined, SECOND]);
});

it("the window can't say anything of another repo's rough version", async () => {
  const x = await roughWorld();
  onTestFinished(() => x.close());
  const id = await x.ask();
  await x.look();
  const second = x.engine({ repo: SECOND, own: OWN });
  expect(() => second.say("stop", { id })).toThrow("there is no such rough version");
  expect(x.rough.look().rough).toMatchObject([{ id, state: "done" }]);
});
