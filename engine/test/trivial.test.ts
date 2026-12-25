// A change its agent calls trivial goes without pstack only when iStack agrees, by what the branch really
// changes and before anything is pushed. One it doesn't agree with is done again by the same agent with
// pstack whole, once a ticket, whatever the engine does in between. Real engine, real git, pretend Claude and GitHub.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IDS } from "../../app/src/window/view.ts";
import { KEY } from "../../test-support/cant-do-world.ts";
import type { Change } from "../../test-support/fake-resuming-claude.ts";
import { issue } from "../../test-support/github-fake.ts";
import {
  approvedWorld,
  asLeftByADeadEngine,
  type OneOwnerWorld,
  oneOwnerWorld,
  sqlOn,
} from "../../test-support/one-owner-world.ts";
import { seededReview } from "../../test-support/review-seed.ts";
import { answer, PR } from "../../test-support/review-world.ts";
import { drawnTicket } from "../../test-support/ticket-drawn.ts";
import { DOCS_TICKET } from "../../test-support/worker-fake.ts";
import { pickTaste } from "../src/conductor/taste.ts";
import type { Gh } from "../src/gh.ts";
import type { ReviewResult } from "../src/review/result.ts";

let w: OneOwnerWorld;
afterEach(() => w.close());

const FLOW = { timeout: 60_000 };
const PAGE = { "page.md": "The page.\n" };
const SETTINGS = "engine/src/settings.ts";
const RISKY = { [SETTINGS]: "export const a = 1;\n" };
const HIGH_LABELS = DOCS_TICKET.map((one) => (one.startsWith("risk:") ? "risk:high" : one));
const WHY = "One word in a page: “the“ was there twice.";
const trivial = (files: Change["files"], more: Partial<Change> = {}): Change => ({
  ...{ files, trivial: WHY },
  ...more,
});
const start = async (...plan: Parameters<typeof approvedWorld>) => {
  w = await approvedWorld(...plan);
};

const outcomes = () => w.attempts().map(({ outcome }) => outcome);
const claims = () => w.read((store) => store.trivials(KEY.repo, KEY.number));
const failedTries = () => w.read((store) => store.failedTries(KEY.repo, KEY.number));
/** The branches on GitHub, but the default one. */
const pushed = () =>
  execFileSync("git", ["-C", w.w.origin, "for-each-ref", "--format=%(refname:short)", "refs/heads"])
    .toString()
    .split("\n")
    .filter((one) => one && one !== "main");
const opened = () => w.ghCalls.filter(([noun, verb]) => `${noun} ${verb}` === "pr create").length;
const flat = (text = "") => text.replace(/\s+/g, " ");
/** What the call `nth` was told, on one line. */
const told = async (nth: number) => flat((await w.calls())[nth - 1]?.brief);
const refusal = (why: string) =>
  `iStack didn't take this ticket's change as trivial, because ${why}, so do all of it with pstack whole`;
const HIGH = `it changes ${SETTINGS}, which is high risk`;

/** The run before was refused for `why`, with nothing of it on GitHub, and the ticket goes on by itself. */
function expectRefused(why: string) {
  expect(w.attempts().at(-1)).toMatchObject({
    ...{ outcome: "not_trivial", pr: null },
    reason: `Its agent called the change trivial, but ${why}, so it has to be done with pstack whole`,
  });
  expect(claims().at(-1)).toMatchObject({ refused: why });
  expect([pushed(), opened(), failedTries()]).toEqual([[], 0, 0]);
  expect(w.state()).toBe("approved");
}

/** The next run is the same agent's, in the same conversation, and hands its work in as any other. */
async function expectDoneWithPstack(why: string, nth = 2) {
  const [first] = w.attempts();
  const call = (await w.calls())[nth - 1];
  expect(call?.args).toContain("--resume");
  expect(await told(nth)).toContain(refusal(why));
  expect(await told(nth)).not.toContain("If the whole change is trivial");
  expect(w.attempts().at(-1)).toMatchObject({ outcome: "pr", agent: first?.agent });
  expect(failedTries()).toBe(0);
  expect(w.state()).toBe("in_review");
}

describe("a change its agent calls trivial", FLOW, () => {
  it("goes in as any other when iStack finds nothing against that, and says that it went without pstack", async () => {
    await start(trivial(PAGE));
    await w.go();
    expect(outcomes()).toEqual(["pr"]);
    const shown = await w.shown();
    expect(shown).toMatchObject({ state: "in_review", risk: "low" });
    expect(shown.without_pstack).toBe(
      "It went without pstack: its agent found the change trivial. Its checks are the same as any other's. The agent's reason: “One word in a page: \"the\" was there twice.”",
    );
    expect(shown.decisions).toEqual({
      ...{ kept: false, note: "It went without pstack, so it kept none." },
    });
    expect(claims()).toMatchObject([{ attempt: 1, refused: null }]);
    expect(pushed()).toEqual(["istack/7/claude-code/1"]);
  });

  it("counts only when its file says so, not the text of the pull request", async () => {
    await start({ files: PAGE, body: "## What and why\nI took it as trivial: one word.\n" });
    await w.go();
    expect(await told(1)).toContain("Nothing you write elsewhere says so");
    expect(outcomes()).toEqual(["pr"]);
    expect(claims()).toEqual([]);
    const shown = await w.shown();
    expect(shown.without_pstack).toBeUndefined();
    expect(shown.decisions?.note).toBe("The run left none.");
  });

  it("isn't said by a file with nothing in it", async () => {
    await start(trivial(RISKY, { trivial: " \n\u200b" }));
    await w.go();
    expect(await told(1)).toContain("any text in that file does");
    expect(outcomes()).toEqual(["pr"]);
    expect(claims()).toEqual([]);
  });

  const BINARY = "a\0b";
  it.each<[string, Change["files"], string]>([
    ["a file is high risk", RISKY, HIGH],
    [
      "an existing test changed",
      { "a.test.ts": "it.skip();\n" },
      "it changes a.test.ts, which is a test or judges the work",
    ],
    [
      "an existing test went",
      { "a.test.ts": null },
      "it deletes a.test.ts, which is a test or judges the work",
    ],
    [
      "a check that judges tests changed",
      { "package.json": "{}\n" },
      "it changes package.json, which is a test or judges the work",
    ],
    [
      "it silences a check",
      { "app/src/a.ts": "// biome-ignore lint: x\n" },
      "it adds what can silence a check to app/src/a.ts",
    ],
    [
      "it changes something in .github",
      { ".github/ISSUE_TEMPLATE/ticket.md": "A word.\n" },
      "it changes .github/ISSUE_TEMPLATE/ticket.md, and what is in .github is only yours to change",
    ],
    [
      "it can't be undone",
      { "clean.sh": 'rm -rf "$HOME/Documents"\n' },
      "it can't be undone (clean.sh deletes data)",
    ],
    [
      "what changed can't be read",
      { "page.bin": BINARY },
      "iStack can't read all of what it changes",
    ],
    [
      "git can't list what changed, as a file became a link",
      { "package.json": "-> AGENTS.md" },
      "iStack can't read all of what it changes",
    ],
    ["it brings in a link", { "notes.md": "-> AGENTS.md" }, "it brings in a link at notes.md"],
  ])("is refused when %s", async (_, files, why) => {
    w = await oneOwnerWorld(trivial(files), "pr");
    await w.merges("a.test.ts", "Add a test");
    await w.approve();
    await w.go();
    expectRefused(why);
    expect((await w.shown()).again).toMatchObject({
      try: 1,
      why: expect.stringContaining(`but ${why}, so it has to be done with pstack whole.`),
    });
    await w.go();
    await expectDoneWithPstack(why);
  });

  it.each<[string, Partial<Change>, string]>([
    [
      "brings in a submodule",
      { inCommit: { lib: null } },
      "iStack can't read all of what it changes",
    ],
    [
      "adds a file that takes the place of a test on a disk that ignores case",
      { inCommit: { "A.test.ts": "x\n" } },
      "it adds A.test.ts, which is a test or judges the work",
    ],
  ])("is refused when it %s", async (_, more, why) => {
    w = await oneOwnerWorld(trivial(PAGE, more), "pr");
    await w.merges("a.test.ts", "Add a test");
    await w.approve();
    await w.go();
    expectRefused(why);
  });

  it("may bring in a picture or a font, which counts as read", async () => {
    await start(trivial({ "icon.png": BINARY, "text.woff2": BINARY }));
    await w.go();
    expect(outcomes()).toEqual(["pr"]);
    expect(claims()).toMatchObject([{ refused: null }]);
  });

  it("says why, and that it didn't finish, once the user edited its ticket after it was refused", async () => {
    await start("nothing", trivial(RISKY));
    await w.go(2);
    expect(outcomes()).toEqual(["failed", "not_trivial"]);
    w.github.issue = { ...w.github.issue, body: "The page, and what it is for." };
    await w.sync();
    await w.go();
    expect(w.attempts()).toHaveLength(2);
    const shown = await w.shown();
    expect(shown).toMatchObject({
      state: "awaiting_approval",
      last_try: { outcome: "not_trivial", failures: 1, saved: true },
    });
    expect(shown.last_try?.why).toBe(
      `Its agent called the change trivial, but ${HIGH}, so it has to be done with pstack whole. What it had done is saved for the next try.`,
    );
    const { text } = drawnTicket("midnight", w.clock.now.getTime(), shown.state, shown);
    expect(text(IDS.because).join()).toContain(`Didn't finish. ${shown.last_try?.why}`);
  });

  it("is refused when its ticket is high risk by its label, whatever it changes", async () => {
    w = await oneOwnerWorld("plans", trivial(PAGE), "pr");
    w.github.issue = issue(7, HIGH_LABELS);
    await w.sync();
    await w.approve();
    await w.go();
    await w.approve();
    await w.go();
    const why = "its ticket is labelled high risk";
    expectRefused(why);
    await w.go();
    await expectDoneWithPstack(why, 3);
  });

  it("is refused when its ticket says that it can't be undone", async () => {
    w = await oneOwnerWorld(trivial(PAGE), "pr");
    w.github.issue = { ...w.github.issue, body: "**Door:** one-way: the old page is gone." };
    await w.sync();
    await w.approve();
    await w.go();
    expectRefused("it can't be undone (its ticket says so)");
  });
});

describe("once it was refused", FLOW, () => {
  it("costs what it cost, and nothing it says of that later is heard", async () => {
    // What it did is back in its clone, so the second adds to it.
    await start(trivial(RISKY), trivial({ [SETTINGS]: "export const a = 2;\n" }));
    await w.go(2);
    expect(outcomes()).toEqual(["not_trivial", "pr"]);
    expect(claims()).toHaveLength(1);
    expect((await w.shown()).without_pstack).toBeUndefined();
    const [one, two] = w.ledger();
    expect(one.usd).toBeGreaterThan(0);
    expect(w.read((s) => s.spentSince("2000-01-01"))).toBeCloseTo(one.usd + two.usd, 6);
    expect(await w.log(2)).toContain("that isn't heard: one of it was refused before");
  });

  it("is told so in the whole brief when its conversation is gone", async () => {
    await start(trivial(RISKY), "pr");
    await w.go();
    await w.runner.conversations.drop(KEY);
    await w.go();
    expect((await w.calls())[1]?.args).not.toContain("--resume");
    const brief = await told(2);
    expect(brief).toContain(refusal(HIGH));
    expect(brief).toContain("This one spawn is required, on a ticket of any size: here");
    expect(brief).not.toContain("If the whole change is trivial");
  });

  it.each<[string, () => void]>([
    ["before its end was kept", () => asLeftByADeadEngine(w.file("conductor.db"), 1)],
    ["before its ticket went on", () => asLeftByADeadEngine(w.file("conductor.db"), 1, true)],
    ["before its next run began", () => {}],
  ])("goes on with pstack when the engine stopped %s", async (_, stops) => {
    await start(trivial(RISKY), trivial(PAGE));
    await w.go();
    if (stops) stops();
    const { runner, starts } = w.newEngine();
    await runner.recover();
    expect([pushed(), failedTries(), w.state()]).toEqual([[], 0, "approved"]);
    w.pass(60_000);
    await starts.poll();
    await starts.idle();
    await runner.idle();
    await starts.stop();
    await expectDoneWithPstack(HIGH);
    expect(claims()).toHaveLength(1);
  });

  it("goes on with pstack when the engine stopped as the next run was going", async () => {
    await start(trivial(RISKY), "hangs", trivial(PAGE));
    await w.go();
    w.pass(60_000);
    await w.starts.poll();
    await vi.waitFor(() => expect(w.attempts()[1]?.usd).toBeGreaterThan(0), { timeout: 20_000 });
    await w.runner.stopAll();
    await w.runner.idle();
    expect(outcomes()).toEqual(["not_trivial", "orphaned"]);
    await w.go();
    expect(outcomes()).toEqual(["not_trivial", "orphaned", "pr"]);
    expect(await told(3)).toContain(refusal(HIGH));
    expect(claims()).toHaveLength(1);
  });
});

it("one that was taken is still said to be when the engine stopped with its pull request open", async () => {
  await start(trivial(PAGE));
  await w.go();
  sqlOn(w.file("conductor.db"), "DELETE FROM decision_logs");
  asLeftByADeadEngine(w.file("conductor.db"), 1);
  await w.newEngine().runner.recover();
  expect(w.attempts()).toMatchObject([{ pr: PR }]);
  expect((await w.shown()).without_pstack).toContain("It went without pstack");
}, 60_000);

describe("a run that changes a pull request already there", FLOW, () => {
  /** A fresh agent asks for a fix of the pull request, and the user says yes to it if it waits. */
  async function sentBack() {
    const { head } = w.github;
    const at = w.clock.now.toISOString();
    const result = { ...answer("fix", ["major"]), adapter: "claude" } as unknown as ReviewResult;
    w.read((store) => {
      const review = { ...seededReview(KEY.repo, KEY.number, head), pr: PR, started_at: at };
      store.startReview(review, 0);
      store.endReview(review, { result, comment: "", usd: 1, ended_at: at });
      store.setState(KEY.repo, KEY.number, "awaiting_approval", w.clock.now);
    });
    await w.approve();
    return head;
  }

  /** Someone else's commit of a file on the pull request's branch. */
  function theirCommit(path: string) {
    const { git } = w;
    const branch = w.attempts()[0]?.branch;
    const file = join(w.w.checkout, path);
    git("fetch", "-q", "origin");
    git("checkout", "-q", "-B", "theirs", `origin/${branch}`);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "Theirs.\n");
    git("add", ".");
    git("commit", "-qm", "Their own change");
    git("push", "-q", "origin", `HEAD:refs/heads/${branch}`);
  }

  /** Someone else's commit arrives as the next run hands in: before iStack looks for one, or right after. */
  function overtake(when: "before" | "after") {
    const { gh } = w.github;
    let left = 1;
    const overtaken: Gh = async (args) => {
      const now = args.includes("state,headRefOid") && left-- > 0;
      if (now && when === "before") theirCommit("theirs.md");
      const said = await gh(args);
      if (now && when === "after") theirCommit("theirs.md");
      return said;
    };
    Object.assign(w.runner.deps, { gh: overtaken });
  }

  it("goes by iStack's answer, not by what its agent said, for what it skips", async () => {
    await start(
      trivial(PAGE),
      trivial({ "page.md": "The pages.\n" }, { trivial: "Still a word." }),
    );
    await w.go();
    await sentBack();
    await w.go();
    expect(await told(2)).toContain(
      "iStack took this ticket's change as trivial. If all of it still is",
    );
    expect(outcomes()).toEqual(["pr", "pr"]);
    expect(claims()).toMatchObject([{ refused: null }, { refused: null }]);
    expect((await w.shown()).without_pstack).toContain("“Still a word.”"); // of all it changes now
  });

  const LATER =
    "Its first version went without pstack: its agent found the change trivial. What came later was made with it. Its checks are the same as any other's. The agent's reason: “";

  it.each<[string, ("pr" | Change)[], string]>([
    ["only its first version, when a later run did its part with it", ["pr"], LATER],
    [
      "the same, when a later run was refused and did it all with it",
      [trivial(RISKY), "pr"],
      LATER,
    ],
  ])("says of its work without pstack: %s", async (_, later, said) => {
    await start(trivial(PAGE), ...later);
    await w.go();
    await sentBack();
    await w.go(later.length);
    expect(w.attempts().at(-1)).toMatchObject({ attempt: later.length + 1, outcome: "pr" });
    expect(await w.shown()).toMatchObject({ without_pstack: expect.stringContaining(said) });
  });

  it("says that only part of its work went without pstack when an earlier run made its own with it", async () => {
    await start("pr", trivial({ "page.md": "The page.\n" }));
    await w.go();
    await sentBack();
    await w.go();
    expect(await w.shown()).toMatchObject({
      without_pstack: expect.stringContaining(
        "Part of it went without pstack: its agent found the change trivial. The rest was made with it. ",
      ),
    });
  });

  it("isn't said to be without pstack by a run that others' commits overtook, nor is the next run told so", async () => {
    await start("pr", trivial(PAGE), "pr");
    await w.go();
    await sentBack();
    overtake("before");
    await w.go();
    expect(w.attempts()[1]).toMatchObject({ outcome: "superseded", pr: PR });
    expect(claims()).toMatchObject([{ attempt: 2, refused: null }]);
    expect((await w.shown()).without_pstack).toBeUndefined();
    await sentBack();
    await w.go();
    expect(await told(3)).not.toContain("iStack took this ticket's change as trivial");
    expect((await w.shown()).without_pstack).toBeUndefined();
  });

  it("is still said to be all without pstack when a run with it couldn't push, as others' commits came first", async () => {
    await start(trivial(PAGE), "pr");
    await w.go();
    await sentBack();
    overtake("after");
    await w.go();
    expect(w.attempts()[1]).toMatchObject({ outcome: "superseded", pr: PR });
    expect(await w.shown()).toMatchObject({
      without_pstack: expect.stringContaining("It went without pstack: "),
    });
  });

  it("is refused when nothing of its branch is left, as it takes back what was there", async () => {
    await start({ files: PAGE }, trivial({ "page.md": null }));
    await w.go();
    await sentBack();
    await w.go();
    expect(claims()).toMatchObject([
      { attempt: 2, refused: "iStack can't read all of what it changes" },
    ]);
  });

  it("is judged from where its branch left the default one, not by what that gained since", async () => {
    await start("pr", trivial(PAGE));
    await w.go();
    await w.merges("b.test.ts", "Test it");
    await sentBack();
    await w.go();
    expect(outcomes()).toEqual(["pr", "pr"]);
    expect(claims()).toMatchObject([{ attempt: 2, refused: null }]);
  });

  it("pushes nothing that isn't trivial, and does it with pstack by itself", async () => {
    await start("pr", trivial(RISKY), "pr");
    await w.go();
    const head = await sentBack();
    expect(await told(1)).not.toContain("iStack took this");
    await w.go();
    expect(w.attempts()[1]).toMatchObject({ outcome: "not_trivial", pr: null, fix_pr: PR });
    expect(claims()).toMatchObject([{ attempt: 2, refused: HIGH }]);
    expect(w.github.head).toBe(head);
    await w.go();
    expect(w.attempts()[2]).toMatchObject({ outcome: "pr", pr: PR, fix_pr: PR });
    expect(await told(3)).toContain(refusal(HIGH));
    expect(w.github.head).not.toBe(head);
  });

  it.each<[string, () => void, string, "plans"[]]>([
    [
      "its files made its ticket high risk before",
      () => w.read((s) => s.raiseRisk(KEY, "it changed a.ts, which is high risk")),
      "it changed a.ts, which is high risk",
      ["plans"], // as high risk, its next run plans first
    ],
    [
      "its pull request was found to be for good before",
      () => w.read((s) => s.setOneWay(KEY.repo, PR, "clean.sh deletes data")),
      "it can't be undone (clean.sh deletes data)",
      [],
    ],
  ])("isn't trivial once %s, whatever it changes now", async (_, found, why, plans) => {
    await start("pr", ...plans, trivial(PAGE));
    await w.go();
    await sentBack();
    found();
    for (const _ of plans) {
      await w.go();
      await w.approve();
    }
    await w.go();
    expect(w.attempts().at(-1)).toMatchObject({ outcome: "not_trivial", pr: null });
    expect(claims()).toMatchObject([{ refused: why }]);
  });

  it("isn't trivial when someone else's commit on it changes something in .github", async () => {
    await start("pr", trivial(PAGE));
    await w.go();
    theirCommit(".github/ticket.md");
    await sentBack();
    await w.go();
    const why = "it changes .github/ticket.md, and what is in .github is only yours to change";
    expect(w.attempts()[1]).toMatchObject({ outcome: "not_trivial", pr: null });
    expect(claims()).toMatchObject([{ attempt: 2, refused: why }]);
  });

  it("is judged by all the branch changes, and still waits for the user where any fix does", async () => {
    const why = "it changes package.json, which is a test or judges the work";
    await start({ files: { "package.json": "{}\n" } }, trivial(PAGE), "pr");
    await w.go();
    await sentBack();
    await w.go();
    expect(claims()).toMatchObject([{ attempt: 2, refused: why }]);
    await w.go();
    expect(await w.shown()).toMatchObject({ state: "awaiting_approval" }); // the label it waits for
    await w.approve();
    await w.go();
    expect(w.attempts()[2]).toMatchObject({ outcome: "pr", pr: PR, fix_pr: PR });
    expect(await told(3)).toContain(refusal(why));
  });

  it("makes the user's pick with pstack when that isn't trivial", async () => {
    await start("asks", trivial(RISKY), "pr");
    await w.go();
    w.read((s) => pickTaste(s, KEY, { attempt: 1, place: 0, choice: 1 }, w.clock.now));
    await w.go(2);
    expect(outcomes()).toEqual(["pr", "not_trivial", "pr"]);
    expect(await told(3)).toContain(refusal(HIGH));
    expect((await w.shown()).taste).toMatchObject([{ current: 1 }]);
  });
});
