// Agents' name tags: the list the user edits, over HTTP; the name each run and review is given as it
// starts, on the real store; and that it stays in the window: never in what a worker, a reviewer,
// GitHub or the ledger gets.
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FAKE_REPO, issue } from "../../test-support/github-fake.ts";
import {
  answer,
  fixClaude,
  hanging,
  openedWorld,
  PR_BODY,
  reviewWorld,
  scripted,
  TICKET,
} from "../../test-support/review-world.ts";
import { type StartsWorld, startsWorld } from "../../test-support/starts-world.ts";
import { DOCS_TICKET } from "../../test-support/worker-fake.ts";
import {
  type BoardTicket,
  MOST_NAMES,
  NAME_LENGTH,
  ROUTES,
  STARTING_NAMES,
  UNDO_MS,
} from "../src/api.ts";
import { claimReview } from "../src/conductor/verdict.ts";
import { cleanNames, pickName } from "../src/names.ts";

let close = async () => {};
afterEach(async () => {
  vi.restoreAllMocks();
  await close();
});

/** The first name that will do is picked, so one that shouldn't is picked every time. */
const alwaysFirst = () => vi.spyOn(Math, "random").mockReturnValue(0);

async function withTickets(...numbers: number[]): Promise<StartsWorld> {
  const w = await startsWorld(...numbers.map((number) => issue(number, DOCS_TICKET)));
  close = w.close;
  return w;
}

const STARTING = { names: [...STARTING_NAMES], starting: true };

describe("the list of names over HTTP", () => {
  const world = async () => {
    const w = await withTickets();
    const put = (names: unknown) => w.send("PUT", ROUTES.names, { names });
    const saved = async (...typed: string[]) => (await put(typed)).body.names;
    return { w, put, saved, get: () => w.get(ROUTES.names) };
  };

  it("starts as short plain names, Bob and Ricky among them and Alfred not", async () => {
    const { get } = await world();
    expect(await get()).toEqual(STARTING);
    expect(STARTING_NAMES).toHaveLength(20);
    expect(STARTING_NAMES).toEqual(expect.arrayContaining(["Bob", "Ricky"]));
    expect(STARTING_NAMES).not.toContain("Alfred");
  });

  it("saves the whole list in the settings file, keeping its other lines", async () => {
    const { w, put, get } = await world();
    await writeFile(w.file("settings"), "voice=on\nnames=Old\nlook=arcade\n");
    const both = { names: ["Bob", "Mary Jane"], starting: false };
    expect(await put(["Bob", "Mary Jane"])).toEqual({ status: 200, body: both });
    expect(await get()).toEqual(both);
    expect(await readFile(w.file("settings"), "utf8")).toBe(
      "voice=on\nlook=arcade\nnames=Bob,Mary Jane\n",
    );
  });

  it("puts the starting names back for an empty list", async () => {
    const { put, get } = await world();
    await put(["Zed"]);
    expect(await put([])).toEqual({ status: 200, body: STARTING });
    expect(await get()).toEqual(STARTING);
    await put(["Zed"]);
    expect((await put(["  ", "\u200b"])).body).toEqual(STARTING);
  });

  it("trims, drops blanks and repeats whatever the case, and parts names at a comma", async () => {
    const { saved } = await world();
    expect(await saved("  Bob ", "", "bob", "Mary   Jane", "BOB", "Zoë", "Zoe\u0308")).toEqual([
      ...["Bob", "Mary Jane", "Zoë"],
    ]);
    expect(await saved("Ann, Ben,,Cy")).toEqual(["Ann", "Ben", "Cy"]);
  });

  it("strips control and invisible characters, so a name can't add a setting", async () => {
    const { w, saved } = await world();
    const typed = ["B\u200bo\u202eb", "\u001b[31mRed\u0007", "Eve\nvoice=on", "Kim\u3164"];
    expect(await saved(...typed)).toEqual(["Bob", "[31mRed", "Eve", "voice=on", "Kim"]);
    const lines = (await readFile(w.file("settings"), "utf8")).split("\n");
    expect(lines).toEqual([expect.stringMatching(/^names=/), ""]);
  });

  it("says plainly what is wrong, and changes nothing", async () => {
    const { put, get } = await world();
    await put(["Zed"]);
    const refused = async (names: unknown) => {
      const { status, body } = await put(names);
      expect(status).toBe(400);
      expect((await get()) as object).toEqual({ names: ["Zed"], starting: false });
      return body.error;
    };
    const longest = "é".repeat(NAME_LENGTH);
    expect(await refused(["Bob", `${longest}x`])).toBe(
      `"${longest}…" is too long: a name has at most ${NAME_LENGTH} characters`,
    );
    expect(await refused(["Bob", "ALF\u200bRED"])).toBe("Alfred keeps his name to himself");
    const many = Array.from({ length: MOST_NAMES + 1 }, (_, i) => `N${i}`);
    expect(await refused(many)).toBe(
      `that makes ${MOST_NAMES + 1} names, and the list holds at most ${MOST_NAMES}`,
    );
    for (const bad of [undefined, "Bob", { 0: "Bob" }, ["Bob", 7]]) {
      expect(await refused(bad)).toBe("names must be a list of names");
    }
    expect((await put([longest, ...many.slice(2)])).status).toBe(200); // at both limits
  });

  it("passes over what a hand-edited file shouldn't hold", async () => {
    const { w, get } = await world();
    const names = [" Ann ", "Alfred", "x".repeat(NAME_LENGTH + 1), "ann", "Ben"];
    await writeFile(w.file("settings"), `names=${names.join(",")}\n`);
    expect(await get()).toEqual({ names: ["Ann", "Ben"], starting: false });
    await writeFile(w.file("settings"), "names=Alfred\n");
    expect(await get()).toEqual(STARTING);
  });
});

describe("picking a name", () => {
  const picks = (...of: Parameters<typeof pickName>) =>
    [...new Set(Array.from({ length: 200 }, () => pickName(...of)))].sort();

  it("is at random among those nobody at work has, new to the ticket while one is", () => {
    const list = ["Ann", "Ben", "Cy"];
    expect(picks(list, [], [])).toEqual(["Ann", "Ben", "Cy"]);
    expect(picks(list, ["ann"], [])).toEqual(["Ben", "Cy"]);
    expect(picks(list, ["Ann"], ["Ben"])).toEqual(["Cy"]);
    expect(picks(list, ["Ann"], ["Ben", "Cy"])).toEqual(["Ben", "Cy"]);
  });

  it("numbers a name only once all are taken, with the lowest number that is free", () => {
    expect(picks(["Ann", "Ben"], ["Ann", "Ben"], ["Ann"])).toEqual(["Ann 2", "Ben 2"]);
    expect(picks(["Ann", "Ben"], ["Ann", "Ben", "Ann 2"], [])).toEqual(["Ben 2"]);
    expect(picks(["Ann"], ["Ann", "Ann 2"], [])).toEqual(["Ann 3"]);
    expect(picks([], [], [])).toEqual([null]);
  });

  it("never gives two at work the same name, however many there are", () => {
    const list = cleanNames(["Ann", "Ben", "Ben 2"]);
    const taken: string[] = [];
    for (let i = 0; i < 40; i++) taken.push(pickName(list, taken, []) as string);
    expect(cleanNames(taken)).toHaveLength(40);
  });
});

describe("a run's name", () => {
  const names = (w: StartsWorld, ...list: string[]) =>
    writeFile(w.file("settings"), `names=${list.join(",")}\n`);
  const start = async (w: StartsWorld, number: number) => {
    await w.approve(number);
    w.pass(UNDO_MS);
    await w.poll();
    return (await w.shown(number)).builder;
  };

  it("differs from everyone's at work, numbered once all are taken, and is free after", async () => {
    const w = await withTickets(7, 8, 9);
    await names(w, "Zed");
    expect(await start(w, 7)).toEqual({ name: "Zed", working: true });
    expect(await start(w, 8)).toEqual({ name: "Zed 2", working: true });
    await w.end(7);
    expect((await w.shown(7)).builder).toEqual({ name: "Zed", working: false });
    expect(await start(w, 9)).toEqual({ name: "Zed", working: true });
  });

  it("stays through an engine restart and an edit of the list; the user's own Run has one", async () => {
    const w = await withTickets(7);
    await names(w, "Zed");
    await w.approve(7, {});
    expect((await w.shown(7)).builder).toBeUndefined();
    expect((await w.run(7)).status).toBe(200);
    await names(w, "Ann");
    await w.poll(w.newEngine().starts); // another engine, on the same store
    expect((await w.shown(7)).builder).toEqual({ name: "Zed", working: true });
  });

  it("is a new one for a retry, and none is shown for the run that failed", async () => {
    const w = await withTickets(7);
    await names(w, "Ann", "Ben");
    alwaysFirst();
    const first = await start(w, 7);
    await w.end(7, "it broke");
    expect((await w.shown(7)).builder).toBeUndefined(); // it built nothing
    if (w.state(7) === "needs_user") {
      await w.post(ROUTES.conductorRequeue, { repo: FAKE_REPO, number: 7 });
      await w.sync();
    }
    const second = await start(w, 7);
    expect([first?.name, second?.name]).toEqual(["Ann", "Ben"]);
  });

  it("isn't a reviewer's at work, nor a reviewer's that of a run at work", async () => {
    const w = await withTickets(7, 8, 9);
    await names(w, "Zed");
    const now = new Date();
    const review = (number: number) => {
      const of = { repo: FAKE_REPO, number, head: "a".repeat(40), attempt: 1, pr: 100 + number };
      const by = { adapter: "claude", owner_pid: process.pid, owner_started: "now" };
      return w.inStore((store) => {
        store.setState(FAKE_REPO, number, "in_review", now);
        const terms = { usd: 1, cap: null, hard: 1, names: ["Zed"] };
        const row = { ...of, ...by, started_at: now.toISOString() };
        expect(claimReview(store, row, terms, now)).toBe("claimed");
        return store.agentName(of);
      });
    };
    expect(review(7)).toBe("Zed");
    expect(await start(w, 8)).toEqual({ name: "Zed 2", working: true });
    expect(review(9)).toBe("Zed 3");
  });

  it("is given in the step that starts the run: when it can't be, no run is recorded", async () => {
    const w = await withTickets(7);
    await w.approve(7, {});
    const db = new DatabaseSync(w.file("conductor.db"));
    db.exec(`CREATE TRIGGER no_names BEFORE INSERT ON agent_names
      BEGIN SELECT RAISE(ABORT, 'no names today'); END`);
    db.close();
    expect((await w.run(7)).status).toBeGreaterThanOrEqual(400);
    expect(w.attempts(7)).toEqual([]);
    expect(w.state(7)).toBe("approved");
    expect(w.runs).toEqual([]);
  });

  it("is none for a run from before agents had names", async () => {
    const w = await withTickets(7);
    await start(w, 7);
    await w.end(7);
    expect((await w.shown(7)).builder?.name).toBeTruthy();
    w.inStore((store) => store.nameAgent({ repo: FAKE_REPO, number: 7, attempt: 1 }, []));
    expect(await w.shown(7)).toMatchObject({ state: "in_review", pr: 107 });
    expect((await w.shown(7)).builder).toBeUndefined();
  });
});

describe("a review's name", { timeout: 60_000 }, () => {
  const opened = async (...answers: unknown[]) => {
    const { w } = await openedWorld(answers);
    close = w.close;
    const shown = async () =>
      (await w.board()).tickets.find((one) => one.number === TICKET) as BoardTicket;
    return { w, shown };
  };

  it("isn't its builder's, and shows while it reviews; one stopped leaves none", async () => {
    alwaysFirst();
    const { hang, reviewing } = hanging();
    const { w, shown } = await opened(hang);
    expect((await shown()).reviewer).toBeUndefined();
    await w.reviews.poll();
    await reviewing;
    const { builder, reviewer } = await shown();
    expect(builder).toMatchObject({ working: false });
    expect(reviewer).toMatchObject({ working: true });
    expect(STARTING_NAMES).toContain(reviewer?.name);
    expect(reviewer?.name).not.toBe(builder?.name);
    await w.reviews.stop();
    expect((await shown()).reviewer).toBeUndefined();
  });

  it("stays with its verdict until new commits, or a review by CI alone, take its place", async () => {
    const { w, shown } = await opened(answer("ship"));
    await w.review();
    const { reviewer, builder } = await shown();
    expect(reviewer).toMatchObject({ working: false });
    await writeFile(w.file("settings"), "names=Zed\n");
    expect(await shown()).toMatchObject({ reviewer, builder });
    await w.push({ "more.md": "more\n" });
    w.github.ci = "pending";
    await w.review();
    expect((await shown()).reviewer).toBeUndefined(); // nobody has seen that commit
    w.github.ci = "red"; // which asks for a fix without a reviewer
    await w.review();
    expect(await shown()).toMatchObject({ state: "awaiting_approval", builder });
    expect((await shown()).reviewer).toBeUndefined();
  });

  it("is none for a reviewer that didn't finish", async () => {
    const { w, shown } = await opened({ ...answer("ship"), verdict: "no idea" });
    await w.review();
    expect(await shown()).toMatchObject({ state: "needs_user" });
    expect((await shown()).reviewer).toBeUndefined();
  });

  it("stays in the window: no worker, reviewer, branch, commit, GitHub or ledger gets one", async () => {
    const { hang, reviewing } = hanging();
    const { seen, reviewer } = scripted("claude", [answer("fix", ["major"]), hang]);
    // The fix goes through the real Claude Code adapter, so its branch, commit and PR are real too.
    const w = await reviewWorld({ reviewers: [reviewer], realFixes: true });
    close = w.close;
    await fixClaude(w, PR_BODY);
    const claude = await readFile(join(w.bin, "claude"), "utf8");
    const keeping = claude.replace(
      "cat > /dev/null",
      `{ env; echo "$@"; cat; } > '${w.file("told")}'`,
    );
    expect(keeping).not.toBe(claude);
    await writeFile(join(w.bin, "claude"), keeping);
    await writeFile(w.file("settings"), "names=Zebedee\n");
    const tags = async () => {
      const shown = (await w.board()).tickets[0];
      return [shown?.builder?.name, shown?.reviewer?.name];
    };
    await w.sync();
    expect(await w.run()).toEqual([200, 200]);
    await w.review();
    expect(await tags()).toEqual(["Zebedee", "Zebedee"]);
    expect(await w.run()).toEqual([200, 200]); // the fix
    await w.reviews.poll();
    await reviewing;
    expect(await tags()).toEqual(["Zebedee", "Zebedee"]);
    const pushed = w.github.git("log", "--all", "--format=%D %an %ae %cn %B", "-p");
    expect(pushed).toContain("Fix what the review found");
    const reached = {
      ...{ worker: w.runs, claude: await readFile(w.file("told"), "utf8"), pushed, reviewer: seen },
      ...{ github: [w.github.calls, w.github.pr, w.github.comments] },
      ledger: await readFile(w.file("ledger.jsonl"), "utf8"),
    };
    expect([w.runs.length, seen.length]).toEqual([1, 2]); // and the fix, by the real adapter
    for (const [who, got] of Object.entries(reached)) {
      expect(JSON.stringify(got), who).toMatch(/#7|issue-7|istack\/7|"ticket/);
      expect(JSON.stringify(got), who).not.toContain("Zebedee");
    }
  });
});
