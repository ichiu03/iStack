// The catch-up report (engine/src/conductor/catch-up.ts): made only when asked for, from the engine's
// records and GitHub, in plain words, and kept until the user has seen it. Over the engine's routes, a
// real store and a fake gh (test-support/merge-world.ts).
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { FAKE_REPO } from "../../test-support/github-fake.ts";
import { homeIs } from "../../test-support/home.ts";
import {
  type MergeWorld,
  MINUTE,
  mergeWorld,
  NEEDS_LABEL,
} from "../../test-support/merge-world.ts";
import { seedInReview } from "../../test-support/review-seed.ts";
import { answer, PR, switchReviews, TICKET } from "../../test-support/review-world.ts";
import { storeAt } from "../../test-support/starts-world.ts";
import { type CatchUp, ROUTES } from "../src/api.ts";
import { makeCatchUp } from "../src/conductor/catch-up.ts";
import { routingInput } from "../src/conductor/route.ts";
import { MIGRATIONS, openStore, type TicketStore } from "../src/conductor/store.ts";

const FLOW = { timeout: 60_000 };
const SITE = `https://github.com/${FAKE_REPO}`;
/** The ticket every world has, as a report names it. */
const OURS = {
  ...{ number: TICKET, link: `${SITE}/issues/${TICKET}` },
  ...{ pr: PR, pr_link: `${SITE}/pull/${PR}` },
};

let m: MergeWorld;
afterEach(() => m.close());

/** The ticket reviewed, its PR ready, and the setting as given. */
async function reviewed(on: "on" | "off", over: Parameters<typeof answer>[2] = {}) {
  m = await mergeWorld([answer("ship", ["minor"], over)]);
  await m.w.review();
  await m.set(on);
}

/** Another ticket that a run opened a PR for, then whatever `then` does to it. */
const another = (number: number, then: (store: TicketStore) => void) =>
  m.w.inStore((store) => {
    seedInReview(store, FAKE_REPO, m.w.dir, number, `Ticket ${number}`);
    then(store);
  });

describe("the report", FLOW, () => {
  it("is made only when asked for: merging makes none", async () => {
    await reviewed("on");
    await m.merges.poll();
    expect(m.state()).toBe("merged");
    m.pass(MINUTE);
    await m.merges.poll();
    expect(await m.lastReport()).toBeNull();
  });

  it("says what iStack merged by itself, and what it went by", async () => {
    await reviewed("on");
    await m.merges.poll();
    const calls = m.w.runs.length;
    const report = await m.catchUp();
    expect(report).toMatchObject({ reason: "requested", since: null, seen: false, empty: false });
    expect(report.merged).toHaveLength(1);
    const [merged] = report.merged;
    expect(merged).toMatchObject({ ...OURS, risk: "low", notes: [] });
    expect(merged?.done).toMatchObject([
      { id: "C1", text: "The page explains it.", status: "proven" },
    ]);
    expect(merged?.done[0]?.proof[0]).toMatchObject({ name: "pnpm test", ok: true });
    expect(merged?.review).toEqual({
      ...{ verdict: "ship", summary: "The fake says ship." },
      findings: [{ severity: "minor", title: "Problem 1" }],
    });
    expect(report.summary).toBe("Nothing waits for you; 1 merged by iStack; $3.00 spent.");
    expect(report.spent).toMatchObject({ usd: 3, today_usd: 3, daily_limit_usd: 200 });
    expect(report.shipped).toEqual([]);
    expect(report.stale).toBeNull();
    expect(m.w.runs).toHaveLength(calls); // it ran no agent
  });

  it("says a merge was the user's when it was", async () => {
    await reviewed("off");
    m.w.github.merge();
    await m.w.review();
    const report = await m.catchUp();
    expect(report.merged).toEqual([]);
    expect(report.shipped).toMatchObject([OURS]);
    expect(report.summary).toBe("Nothing waits for you; 1 merged by you; $3.00 spent.");
  });

  it("says what waits for the user, and why each wasn't merged", async () => {
    await reviewed("off");
    const waits = async () => (await m.catchUp()).waiting;
    const off = "Merging by itself is off, so it waits for you to merge it.";
    const why = "Its checks and its review passed.";
    expect(await waits()).toEqual([
      expect.objectContaining({ ...OURS, for: "check", why, not_merged: off }),
    ]);
    await m.set("on");
    const next = await m.catchUp();
    expect(next.waiting).toEqual([]); // nothing for the user to do
    expect(next.ready).toMatchObject([
      { ...OURS, why, next: "It passed everything: iStack merges it next." },
    ]);
    m.github.view.isDraft = true;
    expect(await waits()).toMatchObject([{ not_merged: "Not merged: it is a draft." }]);
    m.github.view.isDraft = false;
    m.github.guard = NEEDS_LABEL;
    const label =
      "the test-change guard asks for your yes, so it waits for your tests-approved label";
    expect(await waits()).toMatchObject([{ for: "label", not_merged: `Not merged: ${label}.` }]);
    m.w.inStore((store) => store.pauseReviews(FAKE_REPO, "it broke", "2026-12-22"));
    m.github.guard = { state: "success", description: "" };
    expect(await waits()).toMatchObject([{ for: "check", not_merged: (await m.setting()).held }]);
    m.w.inStore((store) => store.resumeReviews(FAKE_REPO));

    // CI failing since leaves it with the user, as nobody works on it.
    m.w.github.ci = "red";
    const { waiting, working } = await m.catchUp();
    expect(working).toEqual([]);
    expect(waiting).toMatchObject([
      {
        ...{ ...OURS, for: "check", recommended: { pick: "Don't merge it yet." } },
        not_merged: expect.stringContaining("the done check didn't pass: CI hasn't passed"),
      },
    ]);
    m.w.github.pr.state = "MERGED";
    expect((await m.catchUp()).working[0]?.doing).toMatch(/^Its PR is merged on GitHub/);
  });

  it("says a PR is unreviewed when reviews are off", async () => {
    m = await mergeWorld([], { registry: (text) => switchReviews(text, false) });
    await m.w.review();
    await m.set("on");
    const [waiting] = (await m.catchUp()).waiting;
    expect(waiting).toMatchObject({
      ...OURS,
      for: "check",
      why: expect.stringMatching(/^CI passed/),
    });
    expect(waiting?.not_merged).toMatch(/^Automatic reviews are off/);
  });

  it.each([
    ["", homedir()],
    [", in a home folder with a space in its name", "/Users/Ann Lee"],
  ])(
    "says what stopped, failed, waits for a yes and is going, with no raw names, paths or secrets%s",
    async (_, home) => {
      await reviewed("off");
      homeIs(home);
      const token = `ghp_${"a".repeat(36)}`;
      const log = join(homedir(), "work", "run.log");
      const at = m.now().toISOString();
      another(20, (store) => {
        const from = { agent: null, model: null, effort: null, minutes: null, usd: null };
        const reason = `claude-code/default failed; see ${log} and /private/tmp/x/y.log`;
        store.setRoute(FAKE_REPO, 20, { ...from, reason, routed_at: at });
        store.setState(FAKE_REPO, 20, "needs_user", m.now());
      });
      another(21, (store) => store.setState(FAKE_REPO, 21, "awaiting_approval", m.now()));
      const reasons = [`claude-opus-5-5 couldn't write ${log}`, `push refused: ${token}`];
      for (const [i, reason] of reasons.entries()) {
        another(22 + i, (store) => {
          for (const state of ["awaiting_approval", "approved", "running"] as const) {
            store.setState(FAKE_REPO, 22 + i, state, m.now());
          }
          const [run] = store.attempts(FAKE_REPO, 22 + i);
          if (!run) throw new Error("no run to copy");
          const next = { ...run, attempt: 2, started_at: at };
          store.startAttempt(next);
          const end = {
            ended_at: m.now().toISOString(),
            outcome: "failed" as const,
            pr: null,
            usd: 2,
          };
          store.endAttempt(next, { ...end, reason });
        });
      }

      const report = await m.catchUp();
      const of = <T extends { number: number }>(list: T[], number: number) =>
        list.filter((one) => one.number === number);
      const broke = "Opus 5.6 failed; see a local file and a local file";
      expect(of(report.waiting, 20)).toMatchObject([
        { for: "stopped", why: broke, not_merged: null },
      ]);
      expect(of(report.waiting, 21)).toMatchObject([{ for: "yes", not_merged: null }]);
      expect(report.stuck.map(({ number, why, doing }) => [number, why, doing])).toEqual([
        [22, "Opus 5.5: Opus 5.5 couldn't write a local file", "A run is going."],
        [23, "(hidden: it holds what looks like a GitHub token)", "A run is going."],
      ]);
      expect(report.summary).toBe(
        "3 wait for you (1 finished, 1 stopped, 1 for your yes); 2 got stuck; $11.00 spent.",
      );
      const said = JSON.stringify(report);
      for (const raw of [
        "claude-code",
        "claude-opus",
        token,
        homedir(),
        "Lee",
        "/private/",
        m.w.dir,
      ]) {
        expect(said).not.toContain(raw);
      }
    },
  );
});

it("a store from before it keeps what each ticket had come to", async () => {
  m = await mergeWorld();
  const file = m.w.file("old.db");
  const old = new DatabaseSync(file);
  for (const migration of MIGRATIONS.slice(0, 7)) old.exec(migration);
  const put = old.prepare(
    `INSERT INTO tickets (repo, number, title, state, github, filed_at, created_at, updated_at)
      VALUES (?, ?, 'x', ?, 'open', '2026-12-01', '2026-12-01', '2026-12-02')`,
  );
  put.run(FAKE_REPO, 1, "merged");
  put.run(FAKE_REPO, 2, "new");
  old.exec("PRAGMA user_version = 7");
  old.close();
  const moves = storeAt(file, (store) => store.moves(FAKE_REPO, null, "2026-12-22"));
  expect(moves).toEqual([{ repo: FAKE_REPO, number: 1, state: "merged", at: "2026-12-02" }]);
}, 60_000);

describe("when it is made again", FLOW, () => {
  it("covers what happened since the last one the user has seen, across a restart", async () => {
    await reviewed("on");
    await m.merges.poll();
    const one = await m.catchUp("session_end");
    await m.restart();
    expect(await m.lastReport()).toEqual(one);

    // Not seen: the next still tells of the merge.
    m.pass(MINUTE);
    const two = await m.catchUp();
    expect(two.merged).toHaveLength(1);
    expect(two.since).toBeNull();
    expect(await m.see(two)).toEqual({ ...two, seen: true });
    await m.restart();
    expect((await m.lastReport())?.seen).toBe(true);

    m.pass(MINUTE);
    const three = await m.catchUp();
    expect(three).toMatchObject({ since: two.made_at, empty: true, merged: [], seen: false });
    expect(three.summary).toBe("Nothing happened since your last report.");
    expect(three.spent.usd).toBe(0);
  });

  it("an empty report at a session's end never replaces one the user hasn't seen", async () => {
    m = await mergeWorld();
    const first = await m.catchUp();
    await m.see(first);
    const quiet = await m.catchUp("session_end");
    expect(quiet).toMatchObject({ empty: true, reason: "session_end" });
    expect(quiet.summary).toBe("Nothing happened since your last report; 1 in progress.");
    m.pass(MINUTE);
    expect(await m.catchUp("session_end")).toEqual(quiet);
    expect(await m.lastReport()).toEqual(quiet);

    // Something happened: that one does, and covers the unread one's time too.
    m.pass(MINUTE);
    await m.w.review();
    const news = await m.catchUp("session_end");
    expect(news).toMatchObject({ empty: false, since: first.made_at });
    expect(await m.lastReport()).toEqual(news);
  });

  it("refuses a reason or an id it doesn't know, making and marking nothing", async () => {
    m = await mergeWorld();
    const bad = await m.ask("POST", ROUTES.catchUp, { reason: "merged" });
    expect(bad).toEqual({
      ...{ status: 400, body: { error: "reason must be requested or session_end" } },
    });
    expect((await m.ask("POST", ROUTES.catchUpSeen, { id: "none" })).status).toBe(404);
    expect((await m.ask("POST", ROUTES.catchUpSeen, {})).status).toBe(400);
    expect(await m.lastReport()).toBeNull();
  });
});

describe("without GitHub", FLOW, () => {
  it("still makes one from its own records, and says some of it may be old", async () => {
    await reviewed("on");
    m.github.before = async () => {
      throw new Error(`Command failed: gh pr view 107\n${homedir()}/.config/gh: no network`);
    };
    await m.merges.poll();
    const report = await m.catchUp();
    expect(report.stale).toMatch(/^GitHub couldn't be read in time/);
    const why = "Not merged: GitHub couldn't be reached, or didn't say why it refused.";
    expect(report.waiting).toMatchObject([{ ...OURS, for: "check", not_merged: why }]);
  });

  it("waits for GitHub only so long", async () => {
    await reviewed("on");
    const { registryFile, settingsFile } = m.w.runner.deps;
    const input = await routingInput(registryFile, settingsFile);
    const kept = openStore(m.w.file("conductor.db"));
    const gh = () => new Promise<string>(() => {});
    const deps = { repo: FAKE_REPO, gh, input, registryFile, settingsFile, now: m.now };
    const report: CatchUp = await makeCatchUp(kept, "session_end", { ...deps, githubMs: 20 });
    kept.close();
    expect(report.stale).not.toBeNull();
    expect(report.waiting).toMatchObject([
      { not_merged: "iStack hasn't checked it on GitHub yet." },
    ]);
  });
});
