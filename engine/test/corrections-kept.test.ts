// What becomes of the rows iStack keeps of the user's corrections: none is offered twice unasked, loses its
// match, counts as logged when it isn't, or is lost with an engine that dies. See docs/architecture.md,
// "Corrections".
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ClaudeTurn } from "../../test-support/alfred-claude-cli.ts";
import { type AlfredWorld, alfredWorld, drafts, REPO } from "../../test-support/alfred-world.ts";
import { KEY } from "../../test-support/cant-do-world.ts";
import { type CloudWorld, cloudWorld } from "../../test-support/cloud-world.ts";
import { pushLog } from "../../test-support/mistakes-log.ts";
import type { Correction } from "../src/alfred/correction-rows.ts";
import { ROUTES } from "../src/api.ts";
import { readRows, rowLine } from "../src/mistakes.ts";

let a: AlfredWorld;
let cloud: CloudWorld | undefined;
afterEach(async () => {
  await a?.close();
  await cloud?.close();
  cloud = undefined;
});

const one = (what: string, more: Partial<Correction> = {}): Correction => {
  const about = { fix: "do it right", kind: "a kind", files: [], ticket: 3, like: null };
  return { date: "2026-12-22", by: "the user, on #3", what, ...about, ...more };
};
/** The same as he says it, as number `entry` of the request's list. */
const said = (entry: number | null, what: string, like: number | null = null) => ({
  ...{ entry, what, like, fix: "do it right", kind: "a kind", files: [], ticket: 3 },
});
const only = (more: object): ClaudeTurn => ({ answer: { ...drafts(), mistakes: [], ...more } });
const upTo = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => `Mistake ${from + i}.`);
const whats = (body = "") =>
  readRows(body).map(({ what }) => what.replace(" Fix: do it right", ""));

const open = async (log: string[] = []) => {
  a = await alfredWorld([], { labels: ["docs", "chore"].map((type) => `type:${type}`) });
  const { labels } = await a.github();
  const more = ["status:triage", "risk:low", "risk:medium", "complexity:low", "complexity:medium"];
  await a.setGithub({ labels: [...labels, ...more, "size:S"] });
  await pushLog(a.w.checkout, log);
};
const keep = (...all: Correction[]) =>
  a.store((store) => {
    for (const each of all) store.putCorrection(REPO, each);
  });
const kept = () => a.store((store) => store.corrections(REPO));
const yes = async () => (await a.fileIt()).now;
const cancel = async () => a.after(ROUTES.alfredCancel, { request: (await a.state()).request });
/** The user says something, and he answers with `turn`. */
const says = async (turn: ClaudeTurn, more = false) => {
  await a.answer([turn]);
  return more ? a.more("this") : a.say("this");
};
/** What the user is shown after a request with these drafts is filed. */
const filed = async (more: object = {}) => {
  await says({ answer: { ...drafts("A thing"), ...more } });
  return yes();
};
/** GitHub's side of ticket `number` changes, and iStack hears of it. */
const onGithub = async (number: number, change: object) => {
  const { issues } = await a.github();
  await a.setGithub({
    issues: issues.map((each) => (each.number === number ? { ...each, ...change } : each)),
  });
  expect((await a.call(ROUTES.conductorSync, {})).status).toBe(200);
};

describe("an offer of the log's ticket", () => {
  it("made unasked has only rows that weren't offered yet", async () => {
    await open();
    keep(...upTo(1, 10).map((what) => one(what)));
    expect(whats((await filed()).drafts[0]?.body)).toEqual(upTo(1, 10));
    await cancel();
    keep(...upTo(11, 21).map((what) => one(what)));
    expect(whats((await filed()).drafts[0]?.body)).toEqual(upTo(11, 20));
    await cancel();
    expect((await filed()).phase).toBe("filed");
  });

  it('after "log this" has what the user just said, however many wait', async () => {
    await open();
    keep(...upTo(1, 10).map((what) => one(what, { offered: true })));
    const { drafts: log } = await filed({ log: true, mistakes: [said(null, "This one.")] });
    expect(whats(log[0]?.body)).toEqual([...upTo(2, 10), "This one."]);
  });
});

describe("a match with a row of the same request", () => {
  it("stays when he rewords either, and goes with the one it is with", async () => {
    await open();
    keep(one("First."));
    await says(only({ mistakes: [said(null, "Second.", 1)] }));
    // He is shown no number for it, as the first is in this request now.
    await says(
      only({ mistakes: [said(1, "First, reworded."), said(2, "Second, reworded.")] }),
      true,
    );
    const check = await yes();
    expect(check.drafts[0]?.title).toBe("Add a check for: a kind");
    expect(check.messages[0]?.text).toMatch(
      /1\. .*First, reworded\.[\s\S]*2\. .*Second, reworded\./,
    );
    await cancel();

    keep(one("Third."));
    await says(only({ log: true, mistakes: [said(null, "Fourth.", 3)] }));
    await says(only({ mistakes: [said(2, "Fourth.")] }), true);
    expect((await yes()).phase).toBe("filed");
    expect(kept().at(-1)).toMatchObject({ what: "Fourth.", like: null });
  });
});

describe("a check's ticket that he changes", () => {
  const LOGGED = "The row of case 1 in `docs/mistakes.md` has #T01 in its Check column.";
  const ADDED = "The table in `docs/mistakes.md` ends with the rows under Why, word for word.";
  const body = (why: string) =>
    [
      ...["### Goal\nA lint rule catches it.", `### Why\n${why}`],
      ...["### Done criteria\n- [ ] A lint rule catches it. Check: `pnpm lint`"],
      ...["### Files likely touched\n`README.md`", "### Risk\nlow", "### Complexity\nlow"],
      "### Size\nS",
    ].join("\n\n");
  const lint = (why = "It was made twice.", more = {}) => ({
    answer: {
      ...drafts(),
      drafts: [{ title: "Lint it", type: "chore", body: body(why) }],
      ...more,
    },
  });
  const offered = async () => {
    await open([rowLine({ date: "2026-12-20", what: "Old.", by: "the user", check: "none yet" })]);
    return filed({ mistakes: [said(null, "Second.", 1)] });
  };

  it("asks for the strongest thing that stops the mistake, and to see the mistake refused", async () => {
    const { drafts: made } = await offered();
    const [first, second] = made[0]?.done.map(({ text, check }) => `${text} ${check}`) ?? [];
    expect(first).toMatch(
      /first of these that works: 1\. code .*2\. types .*3\. a lint .*4\. a test/,
    );
    expect(first).toContain("for each before it, why that can't work");
    expect(second).toContain("the compiler, lint or a test refuses that");
  });

  it("has its row and the log's criteria back, and is said to hold no more than it does", async () => {
    await offered();
    const now = await says(lint(), true);
    expect(now.messages.at(-1)?.text).toBe("Here is what I drafted.");
    expect(now.drafts[0]?.title).toBe("Lint it");
    expect(whats(now.drafts[0]?.body)).toEqual(["Second."]);
    expect(now.drafts[0]?.reasoning).toContain("Second.");
    expect(now.drafts[0]?.done.map(({ text }) => text)).toEqual([
      ...["A lint rule catches it.", ADDED, LOGGED],
    ]);
    // Written by him as well, they are there once.
    const same = { title: "Lint it", type: "chore", body: now.drafts[0]?.body ?? "" };
    const twice = await says({ answer: { ...drafts(), drafts: [same] } }, true);
    expect(twice.drafts[0]?.done).toEqual(now.drafts[0]?.done);
    expect(whats(twice.drafts[0]?.body)).toEqual(["Second."]);
    await yes();
    const issue = (await a.github()).issues.at(-1);
    expect(readRows(issue?.body ?? "").map(({ check }) => check)).toEqual(["#42"]);
    expect(kept()[0]?.tickets).toEqual([42]);
  });

  it("has a row in other words, or none, when the user wants that, for good", async () => {
    await offered();
    const other = await says(lint(undefined, { mistakes: [said(1, "Reworded.")] }), true);
    expect(whats(other.drafts[0]?.body)).toEqual(["Reworded."]);
    const none = await says(lint(undefined, { mistakes: [] }), true);
    expect(none.drafts[0]?.done.map(({ text }) => text)).toEqual([
      "A lint rule catches it.",
      LOGGED,
    ]);
    expect(kept()).toEqual([]);
  });

  it("goes back to him when it would hide a row from the user", async () => {
    await offered();
    const left = `${body("").replace("### Why\n\n\n", "")}\n\n### Why\nTwice:\n\`\`\`\nsleep(1)`;
    const fence = {
      answer: { ...drafts(), drafts: [{ title: "Lint it", type: "chore", body: left }] },
    };
    for (const hiding of [fence, lint("x".repeat(3_990))]) {
      // The fake answers its nth call with the nth of these.
      const before = (await a.claudeCalls()).map(() => lint());
      await a.answer([...before, hiding, lint()]);
      expect((await a.more("change it")).phase).toBe("drafted");
      const calls = await a.claudeCalls();
      expect(calls).toHaveLength(before.length + 2);
      expect(calls.at(-1)?.stdin).toContain("aren't shown whole");
      expect(calls.at(-1)?.stdin).toContain("Ticket 1 is for a check");
    }
  });
});

describe("a log ticket that ends outside iStack", () => {
  const logs = async () => {
    await open();
    await says(only({ mistakes: [said(null, "The  first.")] }));
    expect((await yes()).filed).toEqual([41]);
  };

  it("merged there has its rows in the file, and they aren't offered again", async () => {
    await logs();
    const [row] = readRows((await a.github()).issues[0]?.body ?? "");
    if (!row) throw new Error("no row");
    await onGithub(41, { state: "CLOSED" });
    await rm(path.join(a.w.checkout, "docs"), { recursive: true });
    await pushLog(a.w.checkout, [rowLine(row)]);
    const next = await filed({ log: true, mistakes: [said(null, "Second.")] });
    expect(whats(next.drafts[0]?.body)).toEqual(["Second."]);
  });

  it("without its label is still open: its rows don't wait, and the next one waits for it", async () => {
    await logs();
    await onGithub(41, { labels: ["type:docs"] });
    const next = await filed({ log: true, mistakes: [said(null, "Second.")] });
    expect(whats(next.drafts[0]?.body)).toEqual(["Second."]);
    expect(next.drafts[0]?.body).toContain("### Depends on\n#41");
  });
});

describe("a request cancelled after a filing that failed", () => {
  const LOST = { fail: { create: 1, after: true }, refuse: "issue list" };
  /** Its engine dies as it looks up what GitHub has of it. */
  const dies = (change: object) =>
    a.store((store) => {
      const now = store.alfredRequest(REPO);
      if (!now) throw new Error("no request");
      const gone = { owner_pid: 2 ** 30, owner_started: "long ago", work: "its last" };
      store.putAlfredRequest({ ...now, phase: "cancelled", ...gone, ...change }, "");
    });
  const failed = async () => {
    await open();
    await a.setGithub(LOST);
    await says({
      answer: { ...drafts("A"), mistakes: [{ ...said(null, "First."), ticket: null }] },
    });
    expect((await yes()).phase).toBe("drafted");
    expect(kept()).toEqual([]);
  };

  it("keeps its corrections when the engine is killed then, once", async () => {
    await failed();
    dies({ filed: { "01": 41 } });
    await a.newAlfred().start();
    dies({ work: null, dir: path.join(tmpdir(), "istack-alfred-gone") }); // only its folder is left
    await a.newAlfred().start();
    expect(kept().map(({ what, by }) => [what, by])).toEqual([
      ["First.", "the user, changing the plan for #41"],
    ]);
  });

  it("keeps them when GitHub never says which ticket it made, and names none", async () => {
    await failed();
    await cancel();
    expect(kept().map(({ by }) => by)).toEqual(["the user, telling Alfred"]);
    for (const { id } of kept()) a.store((store) => store.dropCorrection(id));
    dies({});
    await a.newAlfred().start();
    expect(kept().map(({ by }) => by)).toEqual(["the user, telling Alfred"]);
  });
});

it("past mistakes reach a run on GitHub's machines, in its sealed parcel only", async () => {
  cloud = await cloudWorld({ plan: ["pr"] });
  const { github, w } = cloud;
  github.issue.body = `${github.issue.body}\n\nChange \`src/page.ts\`.`;
  const what = "FILE-ROW: `src/page.ts` was cut off.";
  await pushLog(w.checkout, [rowLine({ date: "2026-12-20", what, by: "the user", check: "" })]);
  cloud.read((store) =>
    store.putCorrection(KEY.repo, one("KEPT-ROW.", { files: ["src/page.ts"] })),
  );
  await cloud.sync();
  await cloud.approve();
  await cloud.go();
  const [run] = cloud.runs();
  if (!run) throw new Error("no run");
  for (const row of ["FILE-ROW", "KEPT-ROW"]) {
    expect(cloud.asked(run).request.brief).toContain(row);
    expect((await cloud.calls())[0]?.brief).toContain(row);
    expect(cloud.public()).not.toContain(row);
  }
}, 60_000);
