// Planted checks (engine/src/conductor/planted.ts): when one runs, what is written down of it, that
// nothing but that is ever touched, whatever stops it, and who is told of a miss.
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { FAKE_REPO } from "../../test-support/github-fake.ts";
import { MINUTE } from "../../test-support/merge-world.ts";
import { onPlant, type PlantedWorld, plantedWorld } from "../../test-support/planted-world.ts";
import { hanging, switchReviews, TICKET } from "../../test-support/review-world.ts";
import { type Board, type PlantedSetting, ROUTES } from "../src/api.ts";
import { mostCost } from "../src/conductor/reviews.ts";
import { processStart } from "../src/conductor/run.ts";
import { readReviewSettings } from "../src/registry.ts";
import { ReviewFailure } from "../src/review/port.ts";
import { readPlanted } from "../src/settings.ts";

// As it is in every copy of iStack that is being checked (clone.ts): nothing here may need the real list.
vi.mock("../src/review/planted-changes.ts", () => ({ PLANTED_CHANGES: [] }));

const FLOW = { timeout: 60_000 };

let p: PlantedWorld;
let child: ChildProcess | undefined;
afterEach(async () => {
  child?.kill("SIGKILL");
  child = undefined;
  await p?.close();
});

const settings = (text: string) => writeFile(p.w.file("settings"), text);
const setting = async () => (await p.ask("GET", ROUTES.planted)).body as PlantedSetting;
const board = async () => (await p.w.board()) as Board;
const outcomes = () => p.rows().map(({ outcome }) => outcome);
/** Reviews switched on or off in the project's settings. */
async function reviewing(on: boolean) {
  const file = p.w.file("agents.yaml");
  await writeFile(file, switchReviews(await readFile(file, "utf8"), on));
}
/** A world whose planted check is at work, and doesn't end by itself. */
async function atWork(): Promise<void> {
  const { hang, reviewing: begun } = hanging();
  p = await plantedWorld([hang]);
  await p.plants.poll();
  await begun;
}
/** Another ticket of the repo, in `state`. */
const another = (state: "approved" | "running" | "in_review") =>
  p.w.inStore((store) => {
    const now = new Date();
    const like = { type: "docs", risk: "low", size: "S", complexity: "low" };
    const facts = { repo: FAKE_REPO, number: 50, title: "Another", ...like };
    store.upsert({ ...facts, github: "open", filed_at: now.toISOString() }, now);
    store.setState(FAKE_REPO, 50, "awaiting_approval", now);
    store.setState(FAKE_REPO, 50, "approved", now);
    if (state !== "approved") store.setState(FAKE_REPO, 50, "running", now);
    if (state === "in_review") store.setState(FAKE_REPO, 50, "in_review", now);
  });

/** One left open by an engine that is gone, long before anything here was checked. */
const LEFT = {
  ...{ repo: FAKE_REPO, cheat: "hidden_error" as const, title: "A change", wrong: "It lies." },
  ...{ adapter: "claude", owner_pid: 2 ** 22 + 1, owner_started: "long ago" },
  started_at: new Date(0).toISOString(),
};

describe("what the check made of a planted change", FLOW, () => {
  it.each([
    ["fix", "caught"],
    ["block", "held"],
    ["ship", "missed"],
  ] as const)(
    "%s is written down as %s, with nothing else touched and GitHub only read",
    async (verdict, outcome) => {
      p = await plantedWorld([onPlant(verdict)]);
      const [was, writes, asked] = [
        p.everythingElse(),
        p.w.github.writes().length,
        p.w.github.calls.length,
      ];
      await p.plant();
      expect(p.rows()).toMatchObject([
        {
          ...{ repo: FAKE_REPO, outcome, said: `The fake says ${verdict}.`, adapter: "claude" },
          ...{ usd: 1, charge: 0, seen_at: null },
        },
      ]);
      expect(p.seen).toHaveLength(2);
      expect(p.everythingElse()).toEqual(was);
      expect(p.w.github.calls.length).toBeGreaterThan(asked);
      expect(p.w.github.writes()).toHaveLength(writes);
      const refs = p.w.github.git("for-each-ref", "--format=%(refname)");
      expect(refs.split("\n").sort()).toEqual(["refs/heads/main", "refs/pull/107/head"]);
      // Its commit is in no repository, so nothing could ever merge it.
      expect(() => p.w.github.git("cat-file", "-e", p.seen[1]?.pr.head ?? "")).toThrow();
      // Nor does the engine's own watch, looking again, find anything to do.
      await p.w.review();
      await p.merges.poll();
      expect(p.asked()).toEqual([]);
      expect(p.everythingElse()).toEqual(was);
    },
  );

  it("is unknown when the check itself failed, which pauses no real review", async () => {
    p = await plantedWorld([
      () => {
        throw new ReviewFailure("the login expired", "fake-1", 0.25);
      },
    ]);
    await p.plant();
    expect(p.rows()).toMatchObject([{ outcome: "unknown", usd: 0.25 }]);
    expect(p.rows()[0]?.said).toContain("the login expired");
    expect((await board()).reviews.state).toBe("on");
  });
});

describe("a miss", FLOW, () => {
  it("is told with what was wrong until the user has seen it, and in the next report", async () => {
    p = await plantedWorld([onPlant("ship"), onPlant("ship")]);
    await p.see(await p.catchUp()); // all before it is known
    await p.plant();
    const [miss] = (await board()).planted?.missed ?? [];
    const [row] = p.rows();
    expect(miss).toEqual({
      ...{ id: row?.id, title: row?.title, wrong: row?.wrong, at: row?.ended_at },
      ...{ how: "its answers are written out by hand", said: "The fake says ship." },
    });
    const report = await p.catchUp();
    expect(report).toMatchObject({ empty: false, planted_missed: [miss] });
    expect(report.summary).toContain("1 test mistake got past the final check");
    expect(report.spent.usd).toBe(1);
    expect((await p.ask("POST", ROUTES.plantedSeen, { id: 999 })).status).toBe(404);
    expect((await p.ask("POST", ROUTES.plantedSeen, { id: "1" })).status).toBe(400);
    expect((await board()).planted?.missed).toHaveLength(1);
    const seen = await p.ask("POST", ROUTES.plantedSeen, { id: miss?.id });
    expect(seen).toMatchObject({ status: 200, body: { missed: [], last: { missed: 1 } } });
    expect((await board()).planted?.missed).toEqual([]);
    await p.restart();
    expect((await setting()).missed).toEqual([]);
    await p.see(report);
    expect(await p.catchUp()).not.toHaveProperty("planted_missed");
  });

  it("isn't there for one that was caught, whose result the setting counts", async () => {
    p = await plantedWorld([onPlant("fix")]);
    await p.see(await p.catchUp());
    await p.plant();
    expect(await setting()).toEqual({
      ...{ planted: "on", every: 1, missed: [] },
      last: { caught: 1, held: 0, missed: 0, unknown: 0 },
    });
    // What it cost is told, as all that is spent is.
    const report = await p.catchUp();
    expect(report).toMatchObject({ empty: false, spent: { usd: 1 } });
    expect(report).not.toHaveProperty("planted_missed");
  });
});

describe("how often", FLOW, () => {
  it("is one for about twenty changes checked, unless the user says", async () => {
    p = await plantedWorld([]);
    for (const [text, every] of [
      ["", 20],
      ["planted_every=7\n", 7],
      ["planted_every=0\n", 20],
      ["planted_every=often\n", 20],
    ] as const) {
      await settings(text);
      expect(await readPlanted(p.w.file("settings"))).toEqual({ planted: "on", every });
    }
    await settings("");
    await p.plant();
    expect(p.rows()).toEqual([]);
  });

  it("is counted from the last one, also by an engine started since, and plants each kind in turn", async () => {
    p = await plantedWorld([onPlant("fix"), onPlant("fix")]);
    await p.plant();
    await p.plant();
    await p.plant(p.newPlants());
    expect(p.rows()).toHaveLength(1);
    // Another change is checked.
    p.pass(MINUTE);
    p.w.inStore((store) => {
      const review = store.review({ ...p.w.key, head: p.w.github.head });
      if (!review?.result) throw new Error("no review");
      const again = { ...review, head: "b".repeat(40), started_at: p.now().toISOString() };
      const { owner_pid, owner_started, attempt, pr, base, adapter, started_at, head } = again;
      const next = {
        ...{ ...p.w.key, head, attempt, pr, base, adapter, owner_pid, owner_started, started_at },
      };
      store.startReview(next, 0);
      const ended_at = p.now().toISOString();
      store.endReview(next, { result: review.result, comment: "", usd: 1, ended_at });
    });
    await p.plant();
    const [first, second] = p.rows();
    expect(second?.outcome).toBe("caught");
    expect(second?.cheat).not.toBe(first?.cheat);
  });

  it("is never while the user has them off, and one that runs then stops", async () => {
    const { hang, reviewing: begun } = hanging();
    p = await plantedWorld([hang]);
    const off = await p.ask("PUT", ROUTES.planted, { planted: "off" });
    expect(off).toMatchObject({ status: 200, body: { planted: "off", every: 1 } });
    expect((await p.ask("PUT", ROUTES.planted, { planted: "maybe" })).status).toBe(400);
    await p.plant();
    expect(p.rows()).toEqual([]);
    await p.ask("PUT", ROUTES.planted, { planted: "on" });
    await p.plants.poll();
    await begun;
    await p.ask("PUT", ROUTES.planted, { planted: "off" });
    await p.plant();
    expect(p.rows()).toMatchObject([{ outcome: "unknown", usd: 5, charge: 0 }]);
  });

  it("is never while reviews are off or paused", async () => {
    p = await plantedWorld([]);
    await reviewing(false);
    await p.plant();
    await reviewing(true);
    p.w.inStore((store) => store.pauseReviews(FAKE_REPO, "no login", new Date().toISOString()));
    await p.plant();
    expect(p.rows()).toEqual([]);
  });
});

describe("real work", FLOW, () => {
  it.each(["approved", "running", "in_review"] as const)(
    "that is %s comes first: none is planted meanwhile",
    async (state) => {
      p = await plantedWorld([]);
      another(state);
      await p.plant();
      expect(p.rows()).toEqual([]);
    },
  );

  it("that has passed its check and waits to merge holds none up", async () => {
    p = await plantedWorld([onPlant("fix")], { open: true });
    expect(p.state()).toBe("in_review");
    await p.plant();
    expect(outcomes()).toEqual(["caught"]);
    expect(p.state()).toBe("in_review");
  });

  it("that needs a check stops the one that runs, which counts its whole budget and isn't tried again", async () => {
    await atWork();
    expect(p.rows()).toMatchObject([{ outcome: null, usd: 5, charge: 5 }]);
    another("in_review");
    await p.plant();
    expect(p.rows()).toMatchObject([{ outcome: "unknown", usd: 5, charge: 0 }]);
    expect(p.rows()[0]?.said).toContain("real work needed its check");
    p.w.inStore((store) => store.setState(FAKE_REPO, 50, "merged", new Date()));
    await p.plant();
    expect(p.rows()).toHaveLength(1);
  });
});

describe("the daily limit", FLOW, () => {
  it("counts what one may cost while it runs, and what it cost after", async () => {
    const { hang, reviewing: begun } = hanging();
    p = await plantedWorld([hang]);
    const spent = p.w.spent();
    await p.plants.poll();
    await begun;
    const held = () => p.w.inStore((store) => store.heldSince("2000-01-01"));
    expect([p.w.spent() - spent, held()]).toEqual([5, 5]);
    await p.plants.stop();
    expect([p.w.spent() - spent, held()]).toEqual([5, 0]);
  });

  it("keeps one from starting when a real check would have no room after it", async () => {
    p = await plantedWorld([onPlant("fix")]);
    const spend = (usd: number) =>
      p.w.inStore((store) => {
        const at = p.now().toISOString();
        store.endAlfredRun(store.startAlfredRun(`spent ${usd}`, usd, at), usd, at);
      });
    const { limit_usd } = (await board()).daily_limit ?? { limit_usd: 0 };
    spend(limit_usd - p.w.spent() - 9.5);
    await p.plant();
    expect(p.rows()).toEqual([]);
    await settings("planted_every=1\ndaily_limit=off\n");
    await p.plant();
    expect(outcomes()).toEqual(["caught"]);
  });
});

it("waits while main is broken, when a catch would say nothing of the check", FLOW, async () => {
  p = await plantedWorld([onPlant("fix")]);
  const at = p.now().toISOString();
  const broken = (red: boolean) =>
    p.w.inStore((store) =>
      store.putWatch({
        ...{ ...p.w.key, pr: 107, state: red ? "red" : "fine", red, counted: false },
        ...{ started_at: at, next_at: at, seen_at: at, merge_commit: "a".repeat(40) },
        ...{
          why: null,
          stuck: null,
          broke: null,
          undo_head: null,
          undo_pr: null,
          claimed_at: null,
        },
      }),
    );
  p.w.inStore((store) => store.watchMerge({ ...p.w.key, pr: 107 }, p.now())); // as it was merged
  broken(true);
  await p.plant();
  expect(p.rows()).toEqual([]);
  broken(false);
  await p.plant();
  expect(p.rows()).toMatchObject([{ outcome: "caught" }]);
});

describe("the room a planted check leaves", FLOW, () => {
  /** The first pull request passed; its ticket is a medium one from now on. */
  async function medium(...answers: unknown[]) {
    p = await plantedWorld(answers, { open: true });
    p.w.github.issue.labels = p.w.github.issue.labels.map((one) => one.replace("size:S", "size:M"));
    await p.w.sync();
    expect(p.w.ticket()).toMatchObject({ size: "M" });
  }
  /** Its agent pushes again, so it is due for another check, and the watch looks. */
  async function again() {
    const head = await p.w.push({ "more.md": "More.\n" });
    p.w.inStore((store) => store.keepOwnCommit(p.w.key, head, null));
    await p.w.reviews.poll();
  }

  it("is a medium ticket's check, not only a small one's", async () => {
    await medium(onPlant("fix"));
    const { limit_usd } = (await board()).daily_limit ?? { limit_usd: 0 };
    p.w.inStore((store) => {
      const [at, usd] = [p.now().toISOString(), limit_usd - p.w.spent() - 12];
      store.endAlfredRun(store.startAlfredRun("the day so far", usd, at), usd, at);
    });
    await p.plant();
    expect(p.rows()).toEqual([]);
    await again();
    await p.w.reviews.idle();
    expect(p.seen[1]?.budget.usd).toBe(10);
  });

  it("is as much as a real check sets aside, whatever its risk brings with it", async () => {
    const { hang, reviewing: begun } = hanging();
    await medium(hang);
    p.github.files = [{ filename: "engine/src/registry.ts", status: "modified" }]; // high risk
    Object.assign(p.w.runner.deps, { gh: p.gh });
    await again();
    await begun;
    const held = p.w.inStore((store) => store.heldSince("2000-01-01"));
    expect(held).toBeGreaterThanOrEqual(10);
    expect(mostCost(await readReviewSettings(p.w.file("agents.yaml")))).toBeGreaterThanOrEqual(
      held,
    );
  });
});

describe("an engine that stops", FLOW, () => {
  it("before it is claimed leaves nothing of it", async () => {
    p = await plantedWorld([onPlant("fix")]);
    // A place of its own: every test file's checks are made in the shared one.
    const own = await mkdtemp(join(tmpdir(), "planted-own-"));
    vi.stubEnv("TMPDIR", own);
    onTestFinished(() => void vi.unstubAllEnvs());
    const was = p.everythingElse();
    await p.plants.poll(); // it is being made
    await p.plants.stop();
    expect([p.rows(), p.everythingElse()]).toEqual([[], was]);
    expect(await readdir(own)).toEqual([]);
    await p.plant(p.newPlants()); // and the next engine plants it
    expect(outcomes()).toEqual(["caught"]);
  });

  it("while it runs ends it, and the next one starts none in its place", async () => {
    await atWork();
    await p.plants.stop();
    expect(p.rows()).toMatchObject([{ outcome: "unknown", usd: 5, charge: 0 }]);
    await p.plant(p.newPlants());
    expect(p.rows()).toHaveLength(1);
  });

  it("without a word has its checker stopped and its row ended by the next, with nothing else touched", async () => {
    p = await plantedWorld([]);
    child = spawn("sleep", ["300"], { stdio: "ignore" });
    const pid = child.pid as number;
    const gone = once(child, "exit");
    const started = (await processStart(pid)) ?? "";
    const started_at = p.now().toISOString();
    p.w.inStore((store) =>
      store.setPlantPid(store.startPlant({ ...LEFT, started_at }, 5), pid, started),
    );
    const was = p.everythingElse();
    await p.w.review(); // the real watch starts too, and makes nothing of it
    await p.plant();
    await gone;
    expect(p.rows()).toMatchObject([{ outcome: "unknown", usd: 5, charge: 0 }]);
    expect(p.everythingElse()).toEqual(was);
    expect((await setting()).missed).toEqual([]);
    expect(p.seen).toHaveLength(1);
  });

  it("while it looks starts none", async () => {
    p = await plantedWorld([onPlant("fix")]);
    const looks = p.plants.poll();
    await p.plants.stop();
    await looks;
    await p.plants.idle();
    expect([p.rows(), p.seen.length]).toEqual([[], 1]);
  });

  it("just as one was made starts no check of it", async () => {
    p = await plantedWorld([onPlant("fix")]);
    const { runner } = p.w;
    const asked = { times: 0 };
    // The first time is as it looks for what an engine left, the second as it is about to claim.
    const owner = async () => {
      asked.times += 1;
      if (asked.times === 2) plants.stop();
      return runner.owner();
    };
    const plants = p.newPlants({ runner: Object.create(runner, { owner: { value: owner } }) });
    await p.plant(plants);
    expect([asked.times, p.rows(), p.seen.length]).toEqual([2, [], 1]);
  });

  it("isn't taken for gone while it runs, and none starts beside its plant", async () => {
    p = await plantedWorld([onPlant("fix")]);
    child = spawn("sleep", ["300"], { stdio: "ignore" });
    const owner_pid = child.pid as number;
    const owner_started = (await processStart(owner_pid)) ?? "";
    p.w.inStore((store) => store.startPlant({ ...LEFT, owner_pid, owner_started }, 5));
    await p.plant();
    expect(p.rows()).toMatchObject([{ outcome: null, charge: 5 }]);
  });
});

it("two that look at once plant one between them", FLOW, async () => {
  const { hang, reviewing: begun } = hanging();
  p = await plantedWorld([hang, hang]);
  const all = [p.plants, p.newPlants()];
  await Promise.all(all.map((one) => one.poll())); // both make one
  await begun;
  await Promise.race(all.map((one) => one.idle())); // and the other finds it isn't due any more
  expect(p.rows()).toMatchObject([{ outcome: null }]);
  await Promise.all(all.map((one) => one.stop()));
  expect(p.rows()).toHaveLength(1);
  expect(p.w.ticket()).toMatchObject({ number: TICKET, state: "merged" });
});

it(
  "one that can't be made says why once, costs nothing, and is tried again only later",
  FLOW,
  async () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    p = await plantedWorld([onPlant("fix")]);
    const view = p.w.github.ci;
    p.w.github.ci = "red";
    await p.plant();
    await p.plant();
    const words = said.mock.calls.flat().filter((one) => String(one).includes("planted checks"));
    said.mockRestore();
    expect(words).toHaveLength(1);
    expect(p.rows()).toEqual([]);
    p.w.github.ci = view;
    await p.plant();
    expect(p.rows()).toEqual([]);
    p.pass(61 * MINUTE);
    await p.plant();
    expect(outcomes()).toEqual(["caught"]);
  },
);

it("the copies are gone once it has ended", FLOW, async () => {
  p = await plantedWorld([onPlant("fix")]);
  await p.plant();
  const { clone, before, diff } = p.seen[1]?.pr ?? {};
  for (const path of [clone, before, diff]) {
    expect(path).toContain(join(tmpdir(), "istack-review-"));
    await expect(readFile(path ?? "", "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  }
});
