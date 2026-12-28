// What the catch-up report says of each ticket (engine/src/conductor/catch-up.ts), case by case: what
// it couldn't read, what is stuck or paused, and what belongs in which list. Beside
// catch-up.test.ts, over the same engine (test-support/merge-world.ts).
import { chmod, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FAKE_REPO } from "../../test-support/github-fake.ts";
import { type MergeWorld, MINUTE, mergeWorld } from "../../test-support/merge-world.ts";
import { seedInReview } from "../../test-support/review-seed.ts";
import { switchReviews, TICKET } from "../../test-support/review-world.ts";
import { type CatchUp, ROUTES, type RunOutcome, type Ticket } from "../src/api.ts";
import { makeCatchUp } from "../src/conductor/catch-up.ts";
import { routingInput } from "../src/conductor/route.ts";
import { openStore, type TicketStore } from "../src/conductor/store.ts";

const FLOW = { timeout: 60_000 };

let m: MergeWorld;
afterEach(() => m.close());

async function reviewed(on: "on" | "off") {
  m = await mergeWorld();
  await m.w.review();
  await m.set(on);
}

const another = (number: number, then: (store: TicketStore) => void, repo = FAKE_REPO) =>
  m.w.inStore((store) => {
    seedInReview(store, repo, m.w.dir, number, `Ticket ${number}`);
    then(store);
  });

const numbers = (list: { number: number }[]) => list.map(({ number }) => number);
const ours = <T extends { number: number }>(list: T[]) =>
  list.find(({ number }) => number === TICKET);

/** Ends one more run of a seeded ticket, as `outcome`. */
function endRun(store: TicketStore, number: number, outcome: RunOutcome, reason: string | null) {
  const [run] = store.attempts(FAKE_REPO, number);
  if (!run) throw new Error("no run to copy");
  const next = { ...run, attempt: store.attempts(FAKE_REPO, number).length + 1 };
  store.startAttempt({ ...next, started_at: m.now().toISOString() });
  const ended_at = m.now().toISOString();
  store.endAttempt(next, { ended_at, outcome, reason, pr: null, usd: 0 });
}

const route = (reason: string) => ({
  ...{ agent: null, model: null, effort: null, minutes: null, usd: null, reason },
  routed_at: "2026-12-22",
});

describe("what it couldn't read from GitHub", FLOW, () => {
  it("still says a PR waits for the label, by the done check's notes or the last look at it", async () => {
    m = await mergeWorld();
    m.wantLabel();
    Object.assign(m.w.runner.deps, { gh: m.gh }); // so the review watch sees that guard too
    await m.w.review();
    m.offline();
    const waits = async () => (await m.catchUp()).waiting;
    const label = {
      ...{ for: "label", why: expect.stringMatching(/when iStack last looked\. Only you can/) },
      not_merged: expect.stringMatching(
        /^Not merged: the test-change guard asks for your yes, so it waits/,
      ),
    };
    expect(await waits()).toMatchObject([
      { ...label, notes: [expect.stringMatching(/^needs your test approval/)] },
    ]);

    await m.set("on");
    m.online();
    await m.merges.poll(); // keeps why
    m.offline();
    m.w.inStore((store) => {
      const review = store.latestReview(FAKE_REPO, TICKET);
      if (review) store.setReviewDone(review, true, [], "2026-12-22");
    });
    expect(await waits()).toMatchObject([label]);
  });

  it("never says checks pass that it didn't see pass", async () => {
    await reviewed("off");
    m.w.github.ci = "red";
    m.offline();
    expect((await m.catchUp()).waiting).toMatchObject([
      { for: "check", why: "Its checks and its review passed when iStack last looked." },
    ]);
  });

  it("keeps an unread report as the app quits when nothing happened since it was made", async () => {
    await reviewed("off");
    const read = await m.catchUp();
    expect(read.empty).toBe(false);
    m.offline();
    m.pass(MINUTE);
    expect(await m.catchUp("session_end")).toEqual(read);
    expect(await m.lastReport()).toEqual(read);

    m.pass(MINUTE);
    another(20, (store) => store.setState(FAKE_REPO, 20, "awaiting_approval", m.now()));
    const news = await m.catchUp("session_end");
    expect(news.id).not.toBe(read.id);
    expect(numbers(news.waiting)).toContain(20);
  });

  it("waits 5 seconds at most as a session ends", async () => {
    await reviewed("off");
    const { registryFile, settingsFile } = m.w.runner.deps;
    const input = await routingInput(registryFile, settingsFile);
    const store = openStore(m.w.file("conductor.db"));
    let asked = () => {};
    const waiting = new Promise<void>((done) => {
      asked = done;
    });
    const gh = () => {
      asked();
      return new Promise<string>(() => {});
    };
    const deps = { repo: FAKE_REPO, gh, input, registryFile, settingsFile, now: m.now };
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      let made: CatchUp | undefined;
      const making = makeCatchUp(store, "session_end", deps).then((report) => {
        made = report;
      });
      await waiting;
      vi.advanceTimersByTime(4_999);
      await new Promise((done) => setImmediate(done));
      expect(made).toBeUndefined();
      vi.advanceTimersByTime(1);
      await making;
      expect(made?.stale).toMatch(/^GitHub couldn't be read in time/);
    } finally {
      vi.useRealTimers();
      store.close();
    }
  });
});

describe("why iStack hasn't merged one that passed everything", FLOW, () => {
  it("says what came of asking GitHub, and when it tries again", async () => {
    await reviewed("on");
    const one = async () => ours((await m.catchUp()).waiting);
    const next = async () => ours((await m.catchUp()).ready)?.next;
    m.github.merge = async () => {
      throw new Error("Merge commits are not allowed on this repository.");
    };
    await m.merges.poll();
    const refused =
      /^iStack asked GitHub to merge it, but it didn't: this repository doesn't allow merge commits\. iStack tries again at \d+:\d\d\s[AP]M\.$/;
    expect([await next(), await one()]).toEqual([expect.stringMatching(refused), undefined]);
    m.offline();
    expect(await next()).toMatch(refused);
    m.online();

    // Looked at since, and held back for something else: that is why, not the refusal.
    m.github.view.isDraft = true;
    m.pass(5 * MINUTE);
    await m.merges.poll();
    m.github.view.isDraft = false;
    expect(await next()).toBe("It passed everything: iStack merges it next.");

    m.github.merge = async () => {
      throw Object.assign(new Error("Command failed: gh pr merge"), { killed: true });
    };
    m.pass(5 * MINUTE);
    await m.merges.poll();
    const pending = "iStack asked GitHub to merge it and is waiting for the answer.";
    expect([await next(), await one()]).toEqual([pending, undefined]);
    await m.set("off");
    expect(await next()).toBe(pending); // turning it off doesn't take that back
  });

  it("leaves one GitHub is still working out to iStack, unless iStack doesn't merge", async () => {
    await reviewed("on");
    m.github.view.mergeStateStatus = "UNKNOWN";
    const report = async () => {
      const { waiting, ready } = await m.catchUp();
      return [ours(waiting)?.recommended, ours(ready)?.next];
    };
    const why = "GitHub is still working out whether it can merge.";
    expect(await report()).toEqual([undefined, `Not merged: ${why}`]);
    await m.set("off");
    expect(await report()).toEqual([{ pick: "Don't merge it yet.", why }, undefined]);
  });
});

describe("while automatic reviews are paused or off", FLOW, () => {
  it("says a PR waits for the user to resume them, and that they paused", async () => {
    m = await mergeWorld([], {
      registry: (text) => text.replace(/^( {2}adapter: )\S+/m, "$1ghost"),
    });
    await m.see(await m.catchUp());
    m.pass(MINUTE);
    await m.w.review();
    const report = await m.catchUp();
    expect(report).toMatchObject({ empty: false, working: [] });
    expect(report.waiting).toMatchObject([
      {
        ...{ number: TICKET, for: "resume", not_merged: null },
        why: expect.stringMatching(/reviews are paused \(no reviewer is named ghost .*Resume them/),
      },
    ]);
    expect(report.summary).toMatch(/^1 waits for you \(1 held up\); automatic reviews paused;/);
    await m.see(report);
    m.pass(MINUTE);
    expect(await m.catchUp()).toMatchObject({ empty: true, waiting: [{ for: "resume" }] });
  });

  it("doesn't say nobody reviewed a PR that was, and says what its done check found", async () => {
    m = await mergeWorld();
    m.w.github.proofPosted = false;
    await m.w.review();
    const registry = m.w.file("agents.yaml");
    await writeFile(registry, switchReviews(await readFile(registry, "utf8"), false));
    await m.w.review();
    const said = {
      why: "CI passed. The final check passed it, but it isn't ready yet.",
      notes: ["CI's proof comment is missing from the PR"],
    };
    expect((await m.catchUp()).waiting).toMatchObject([said]);
    m.offline();
    const why =
      "CI passed when iStack last looked. The final check passed it, but it isn't ready yet.";
    expect((await m.catchUp()).waiting).toMatchObject([{ ...said, why }]);
  });

  it("says CI failed on a PR nobody reviewed", async () => {
    m = await mergeWorld([], { registry: (text) => switchReviews(text, false) });
    m.w.github.ci = "red";
    await m.w.review();
    const nobody = "Nobody reviewed it: automatic reviews are off.";
    expect((await m.catchUp()).waiting).toMatchObject([{ why: `CI failed. ${nobody}` }]);
    m.offline();
    expect((await m.catchUp()).waiting).toMatchObject([
      { why: `CI failed when iStack last looked. ${nobody}` },
    ]);
  });

  it("gives what the done check flags on a PR to check", async () => {
    m = await mergeWorld();
    m.w.github.pr.body = m.w.github.pr.body.replace("- C1 ", "- ");
    await m.w.review();
    const flag = expect.stringMatching(/^the PR names no criterion numbers/);
    expect((await m.catchUp()).waiting).toMatchObject([{ for: "check", notes: [flag] }]);
  });
});

describe("what belongs in each list", FLOW, () => {
  it("lists a stop still with the user, once, by its last time", async () => {
    m = await mergeWorld();
    const stop = (number: number) => (store: TicketStore) => {
      store.setRoute(FAKE_REPO, number, route("it broke"));
      store.setState(FAKE_REPO, number, "needs_user", m.now());
    };
    another(20, stop(20));
    another(21, stop(21));
    m.pass(MINUTE);
    m.w.inStore((store) => {
      for (const number of [20, 21]) store.setState(FAKE_REPO, number, "in_review", m.now());
      m.pass(MINUTE);
      stop(20)(store);
    });
    const at = m.w.inStore((store) => store.ticket(FAKE_REPO, 20)?.updated_at);
    const report = await m.catchUp();
    const stops = report.waiting.filter((one) => one.for === "stopped");
    expect(stops).toMatchObject([{ number: 20, at }]);
  });

  it("lists every kind of failed run, but not one that made a PR", async () => {
    m = await mergeWorld();
    const failed: RunOutcome[] = ["failed", "killed", "orphaned", "unstarted"];
    for (const [i, outcome] of ([...failed, "pr"] as RunOutcome[]).entries()) {
      another(20 + i, (store) => endRun(store, 20 + i, outcome, outcome));
    }
    const { stuck, working } = await m.catchUp();
    expect(stuck.map(({ why }) => why)).toEqual(failed.map((one) => `Opus 5.5: ${one}`));
    expect(numbers(working)).toEqual([TICKET, 24]);
  });

  it("lists a PR closed by hand as neither the user's to check nor paused", async () => {
    await reviewed("off");
    m.w.github.pr.state = "CLOSED";
    const { waiting, working } = await m.catchUp();
    expect(waiting).toEqual([]);
    expect(working).toMatchObject([
      { doing: expect.stringMatching(/^Its PR is closed on GitHub/) },
    ]);
  });

  it("says where an approved ticket and a held-up review are", async () => {
    m = await mergeWorld();
    const approve = (number: number) =>
      another(number, (store) => {
        store.setState(FAKE_REPO, number, "awaiting_approval", m.now());
        store.setState(FAKE_REPO, number, "approved", m.now());
      });
    for (const number of [20, 21, 22]) approve(number);
    m.w.inStore((store) => {
      const due_at = "2026-12-01T00:00:00.000Z";
      store.queueStart({ repo: FAKE_REPO, number: 21, id: "a", due_at });
      store.queueStart({ repo: FAKE_REPO, number: 22, id: "b", due_at });
      store.setStartWait("b", { wait: "slot", why: "claude-code is at its limit" });
    });
    another(23, (store) =>
      store.setReviewWait({ repo: FAKE_REPO, number: 23 }, "see /private/tmp/a.log"),
    );
    const { working } = await m.catchUp();
    expect(working.map(({ number, doing }) => [number, doing])).toEqual([
      [TICKET, "Its PR waits for CI and a review."],
      [20, "Approved. It starts when you press Start work."],
      [21, "Approved. It is about to start."],
      [22, "Approved. Waiting: Claude Code is at its limit."],
      [23, "Its PR's review waits: see a local file."],
    ]);
  });
});

describe("what counts as having happened", FLOW, () => {
  /** A report the user has seen, a minute ago. */
  const seen = async () => {
    const last = await m.catchUp();
    await m.see(last);
    m.pass(MINUTE);
    return last;
  };

  it("is a ticket's move, or a run's end, of this repo only", async () => {
    m = await mergeWorld();
    another(20, () => {});
    await seen();
    const other = "owner/other";
    another(30, (store) => store.setState(other, 30, "awaiting_approval", m.now()), other);
    expect((await m.catchUp()).empty).toBe(true);

    m.w.inStore((store) => endRun(store, 20, "unstarted", "it never ran"));
    expect(await m.catchUp()).toMatchObject({ empty: false, stuck: [{ number: 20 }] });
    await seen();
    m.w.inStore((store) => store.setState(FAKE_REPO, 20, "awaiting_approval", m.now()));
    expect((await m.catchUp()).empty).toBe(false);
  });

  it("is never told twice: what happened as the last report was made is in that one", async () => {
    m = await mergeWorld();
    another(20, () => {});
    const at = new Date("2027-01-01T00:00:00.000Z");
    const { registryFile, settingsFile } = m.w.runner.deps;
    const input = await routingInput(registryFile, settingsFile);
    const deps = { repo: FAKE_REPO, gh: m.gh, input, registryFile, settingsFile };
    m.w.inStore((store) => {
      const [run] = store.attempts(FAKE_REPO, 20);
      if (!run) throw new Error("no run to copy");
      store.startAttempt({ ...run, attempt: 2 });
      const end = { outcome: "failed" as const, reason: "x", pr: null, usd: 0 };
      store.endAttempt({ ...run, attempt: 2 }, { ...end, ended_at: at.toISOString() });
      store.setState(FAKE_REPO, 20, "needs_user", at);
    });
    const store = openStore(m.w.file("conductor.db"));
    const one = await makeCatchUp(store, "requested", { ...deps, now: () => at });
    expect(one).toMatchObject({ empty: false, waiting: [{ number: 20, for: "stopped" }] });
    store.seeCatchUp(FAKE_REPO, one.id, at.toISOString());
    const later = new Date(at.getTime() + MINUTE);
    const two = await makeCatchUp(store, "requested", { ...deps, now: () => later });
    store.close();
    expect(two).toMatchObject({ empty: true, stuck: [] });
  });

  it("doesn't matter when the user asks: an empty report then replaces an unread one", async () => {
    m = await mergeWorld();
    await seen();
    const quiet = await m.catchUp();
    m.pass(MINUTE);
    const asked = await m.catchUp();
    expect(asked).toMatchObject({ empty: true, reason: "requested" });
    expect(asked.id).not.toBe(quiet.id);
    expect(await m.lastReport()).toEqual(asked);
  });
});

describe("its words", FLOW, () => {
  it("name agents, models and files plainly, also for a ticket whose route is gone", async () => {
    m = await mergeWorld();
    const link = "https://github.com/owner/repo/private/x";
    const reasons = [
      "claude-code said claude-opus-5-5 broke at cwd:/private/tmp/z",
      `file:///Users/someone/x and ${link}, not src/home/a.ts`,
      `push refused: ${"x ".repeat(1990)}ghp_${"a".repeat(36)}`,
    ];
    for (const [i, reason] of reasons.entries()) {
      another(20 + i, (store) => {
        endRun(store, 20 + i, "failed", reason);
        store.clearRoute(FAKE_REPO, 20 + i);
      });
    }
    another(23, (store) => {
      store.setRoute(FAKE_REPO, 23, route("claude-code/default failed at =/var/log/x"));
      store.setState(FAKE_REPO, 23, "needs_user", m.now());
    });
    const { stuck, waiting } = await m.catchUp();
    expect(stuck.map(({ why }) => why)).toEqual([
      "Opus 5.5: Claude Code said Opus 5.5 broke at cwd:a local file",
      "Opus 5.5: a local file and https://github.com/owner/repo/private/x, not src/home/a.ts",
      "(hidden: it holds what looks like a GitHub token)",
    ]);
    expect(waiting).toMatchObject([{ number: 23, why: "Opus 5.6 failed at =a local file" }]);
  });

  it("leave a ticket's own title alone, but for this Mac's home folder and secrets", async () => {
    m = await mergeWorld();
    const title = "Parse /etc/hosts and ~/.gitconfig";
    const retitle = (number: number, text: string) =>
      another(number, (store) => {
        const now = store.ticket(FAKE_REPO, number) as Ticket;
        const { state, created_at, updated_at, ...facts } = now;
        store.upsert({ ...facts, title: text }, m.now());
      });
    retitle(20, title);
    retitle(21, `Read ${join(homedir(), "notes")}`);
    retitle(22, `Rotate ghp_${"a".repeat(36)}`);
    const { working } = await m.catchUp();
    expect(working.slice(1).map((one) => one.title)).toEqual([
      ...[title, "Read ~/notes", "(hidden: it holds what looks like a GitHub token)"],
    ]);
  });

  it("still make a report when the project's settings can't be read, and say so", async () => {
    await reviewed("off");
    another(20, (store) => endRun(store, 20, "failed", "claude-code broke"));
    const settings = /The project's settings \(agents\.yaml\) couldn't be read/;
    const check = async () => {
      const report = await m.catchUp("session_end");
      expect(report.stale).toMatch(settings);
      expect(report.stuck).toMatchObject([{ why: "Opus 5.5: Claude Code broke" }]);
      expect(report.spent.daily_limit_usd).toBeNull();
      m.pass(MINUTE);
    };
    await writeFile(m.w.file("agents.yaml"), "agents: nonsense\n");
    await check();
    await rm(m.w.file("agents.yaml"));
    another(21, () => {}); // so there is news to make another of
    await check();
  });

  it("are all an error says: no file of this Mac", async () => {
    m = await mergeWorld();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const settings = m.w.file("settings");
    await writeFile(settings, "voice=on\n");
    try {
      await chmod(settings, 0o000);
      const get = await m.ask("GET", ROUTES.autoMerge);
      const error = "iStack couldn't read that setting. The engine's log says why.";
      expect(get).toEqual({ status: 500, body: { error } });
      for (const path of [ROUTES.catchUp, ROUTES.autoMerge]) {
        const method = path === ROUTES.catchUp ? "POST" : "PUT";
        const { status, body } = await m.ask(method, path, { auto_merge: "on" });
        expect(status).toBe(500);
        expect(JSON.stringify(body)).not.toMatch(/\/|ENOENT|EACCES/);
      }
      expect(log.mock.calls.flat().map(String).join("\n")).toContain("EACCES");
    } finally {
      log.mockRestore();
      await chmod(settings, 0o600);
    }
  });
});
