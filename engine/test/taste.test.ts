// Questions of looks or taste: the agent answers one itself, finishes and leaves it with the others. Nothing
// waits for it; another answer the user picks is one more change by the same agent on the same pull request.
// The clock is the test's; claude is a pretend one, and git is real.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { KEY } from "../../test-support/cant-do-world.ts";
import { issue } from "../../test-support/github-fake.ts";
import {
  asLeftByADeadEngine,
  type OneOwnerWorld,
  oneOwnerWorld,
  sqlOn,
} from "../../test-support/one-owner-world.ts";
import { BRANCH } from "../../test-support/review-world.ts";
import { TASTE, TASTE_FILE } from "../../test-support/taste-file.ts";
import { DOCS_TICKET } from "../../test-support/worker-fake.ts";
import { MOST_TASTE, type TastePick } from "../src/api.ts";
import { sendBack, unapprove } from "../src/conductor/approval.ts";
import { settlePr } from "../src/conductor/reviews.ts";
import { pickTaste, readTastes } from "../src/conductor/taste.ts";

const CLONE = "/Users/someone/.istack/work/owner/repo/issue-7-1";
/** What is read of these questions, as a run hands them in. */
const read = (...asked: unknown[]) => readTastes(JSON.stringify(asked), CLONE);

describe("a run's questions of taste", () => {
  it("are read as its own plain words: no markup, paths, logins or addresses", () => {
    expect(readTastes(TASTE_FILE, CLONE)).toEqual([TASTE]);
    const hidden = {
      question: `# Where to put the\nlogo of ${CLONE}/app/logo.svg?`,
      pick: "[Top](https://example.com/x)",
      others: ["~/Desktop/left.png", "<script>alert(1)</script>Right", "a@example.com"],
    };
    const [one] = read(hidden);
    const said = JSON.stringify(one);
    for (const kept of ["/Users", "someone", "https:", "<", "@", "~/", "\\n", "]("]) {
      expect(said, kept).not.toContain(kept);
    }
    expect(one?.question).toContain("logo.svg?");
    expect(one?.options[0]).toBe("Top");
  });

  it("are few and short, each with its own answer first and none said twice", () => {
    const others = Array.from({ length: 30 }, (_, i) => `Answer ${i}`);
    const asked = { question: "Q".repeat(5000), pick: "Mine", others: ["Mine", ...others] };
    const many = read(...Array.from({ length: 40 }, () => asked));
    expect(many).toHaveLength(MOST_TASTE.questions);
    expect(many[0]?.options).toHaveLength(MOST_TASTE.options);
    expect(many[0]?.options.slice(0, 2)).toEqual(["Mine", "Answer 0"]);
    expect(many[0]?.question.length).toBeLessThanOrEqual(300);
  });

  it.each<[string, unknown]>([
    ["that isn't a list", { question: "Blue?", pick: "Yes", others: ["No"] }],
    ["with no other answer", [{ question: "Blue?", pick: "Yes", others: [] }]],
    ["with no answer of its own", [{ question: "Blue?", others: ["Yes", "No"] }]],
    ["with no question", [{ pick: "Yes", others: ["No"] }]],
    ["of other things", [null, 3, "Blue?", { question: 1, pick: 2, others: [3] }]],
    [
      "with what looks like a key",
      [{ question: `AKIA${"Q7".repeat(8)}?`, pick: "Yes", others: ["No"] }],
    ],
  ])("are none in a file %s", (_, file) => {
    expect(readTastes(JSON.stringify(file), CLONE)).toEqual([]);
  });

  it("are none in a file that isn't as it was asked for, or isn't there", () => {
    expect([readTastes("Blue or green?", CLONE), readTastes(null, CLONE)]).toEqual([[], []]);
  });
});

let w: OneOwnerWorld;
const outcomes = () => w.attempts().map(({ outcome }) => outcome);
const taste = async () => (await w.shown()).taste;
/** The user picks "Green" for the question the first run left, or as `over` says. */
const pick = (over: Partial<TastePick> = {}) =>
  w.read((store) =>
    pickTaste(store, KEY, { attempt: 1, place: 0, choice: 1, ...over }, w.clock.now),
  );
const writes = () =>
  w.ghCalls.map((call) => call.join(" ")).filter((call) => /^pr (create|edit)/.test(call));
/** Finished work, which left a question, and then what claude does in each later run. */
async function finished(...acts: Parameters<typeof oneOwnerWorld>) {
  w = await oneOwnerWorld("asks", ...acts);
  await w.approve();
  await w.go();
}

/** Someone else puts a file with `text` on the ticket's pull request. */
function theyPush(text: string) {
  w.git("fetch", "-q", "origin", BRANCH);
  w.git("checkout", "-q", "--detach", "FETCH_HEAD");
  writeFileSync(join(w.w.checkout, "theirs.md"), text);
  w.git("add", ".");
  w.git("commit", "-qm", "What someone else did");
  w.git("push", "-q", "origin", `HEAD:refs/heads/${BRANCH}`);
}

describe("a question of taste", { timeout: 60_000 }, () => {
  afterEach(() => w.close());

  it("holds nothing up: the work is finished with the agent's answer, and the question is on it", async () => {
    await finished();
    expect(outcomes()).toEqual(["pr"]);
    const shown = await w.shown();
    expect(shown.state).toBe("in_review");
    expect(shown.taste).toEqual([
      { ...TASTE, attempt: 1, place: 0, current: 0, by: shown.builder?.name },
    ]);
    const [first] = await w.calls();
    expect(first?.brief).toContain("never stops you");
    expect(first?.brief).toContain("taste.json");
    w.read((store) => settlePr(store, KEY, { pr: 107, merged: true }, w.clock.now));
    expect(await w.shown()).toMatchObject({ state: "merged", taste: [TASTE] });
  });

  it("is answered again by the same agent on the same pull request, and is no try or fix round", async () => {
    await finished("pr");
    const { builder } = await w.shown();
    const head = w.attempts()[0]?.branch;
    expect(pick()).toMatchObject({ start: { state: "undo" } });
    const waiting = await w.shown();
    expect(waiting).toMatchObject({ state: "approved", taste: [{ picked: 1, went: "queued" }] });
    expect(waiting.again).toBeUndefined();
    await w.go();
    expect(outcomes()).toEqual(["pr", "pr"]);
    expect(w.attempts()[1]).toMatchObject({ branch: head, fix_pr: 107, pr: 107 });
    const shown = await w.shown();
    expect(shown).toMatchObject({ state: "in_review", pr: 107, taste: [{ ...TASTE, current: 1 }] });
    expect(shown.taste?.[0]).not.toHaveProperty("went");
    expect(shown.builder?.name).toBe(builder?.name);
    expect(writes().filter((call) => call.startsWith("pr create"))).toHaveLength(1);
    expect(w.read((s) => s.failedTries(KEY.repo, KEY.number))).toBe(0);
    const [, second] = await w.calls();
    expect(second?.args).toContain("--resume");
    expect(second?.before).toContain("never stops you"); // its own conversation
    expect(second?.brief).toContain(`> ${TASTE.question}`);
    expect(second?.brief).toContain("> It is now: Blue\n> The user picked: Green");
    expect(second?.brief).toContain("change nothing else");
    expect(second?.brief).not.toContain("Fix what went wrong");
  });

  it("goes back to review as it was when the user undoes the pick in time", async () => {
    await finished("pr");
    const before = await w.shown();
    pick();
    w.read((store) => unapprove(store, KEY, w.clock.now));
    await w.go(2);
    const { updated_at, ...after } = await w.shown();
    expect(after).toEqual({ ...before, updated_at: undefined });
    expect(outcomes()).toEqual(["pr"]);
  });

  it("takes more picks while they wait, all in one run, and the last one for the same question", async () => {
    await finished("pr");
    const words = { question: "Which title?", options: ["Save", "Keep"] };
    w.read((store) => store.keepTastes({ ...KEY, attempt: 1 }, [words, words])); // the first place is taken
    pick();
    pick({ place: 1 });
    pick({ choice: 2 });
    await w.go(2);
    expect(outcomes()).toEqual(["pr", "pr"]);
    expect((await taste())?.map(({ current }) => current)).toEqual([2, 1]);
    const [, second] = await w.calls();
    expect(second?.brief).toContain("The user picked: Red");
    expect(second?.brief).toContain("The user picked: Keep");
    expect(second?.brief).not.toContain("The user picked: Green");
  });

  it("leaves finished work as it was when the change can't be made, says so, and can be picked again", async () => {
    await finished("nothing", "pr");
    pick();
    await w.go(4);
    expect(outcomes()).toEqual(["pr", "failed"]);
    const shown = await w.shown();
    expect(shown).toMatchObject({ state: "in_review", pr: 107 });
    expect(shown.taste).toMatchObject([{ current: 0, picked: 1, went: "missed" }]);
    expect(w.read((s) => s.failedTries(KEY.repo, KEY.number))).toBe(0);
    pick();
    await w.go();
    expect((await taste())?.[0]?.current).toBe(1);
  });

  it("goes to the user, and not back to review, when its pull request holds a secret", async () => {
    await finished("pr", "pr");
    const body = `${w.github.pr.body}\nghp_${"a".repeat(36)}\n`;
    // Still there once the run has written the description anew.
    Object.defineProperty(w.github.pr, "body", { get: () => body, set: () => {} });
    pick();
    await w.go(3);
    expect(outcomes()).toEqual(["pr", "failed"]);
    const shown = await w.shown();
    expect(shown).toMatchObject({ state: "awaiting_approval", last_try: { failures: 1 } });
    expect(shown.last_try?.why).toMatch(/looks like a password or a key/);
    expect(w.read((s) => s.tastes(KEY.repo, KEY.number))[0]?.went).toBe("missed");
  });

  it("goes on by itself when the change was only cut short", async () => {
    await finished("limit", "pr");
    pick();
    await w.go();
    expect(await w.shown()).toMatchObject({ state: "approved", taste: [{ went: "queued" }] });
    w.pass(10 * 60_000);
    await w.go();
    expect(outcomes()).toEqual(["pr", "outside", "pr"]);
    expect((await taste())?.[0]?.current).toBe(1);
  });

  it("is changed once with three engines on the store", async () => {
    await finished("pr", "pr", "pr");
    pick();
    const engines = [w, w.newEngine(), w.newEngine()];
    w.pass(60_000);
    for (let i = 0; i < 3; i++) {
      await Promise.all(engines.map(({ starts }) => starts.poll()));
      await Promise.all(engines.map(({ starts }) => starts.idle()));
      await Promise.all(engines.map(({ runner }) => runner.idle()));
    }
    expect(outcomes()).toEqual(["pr", "pr"]);
  });

  it("never changes work that merged before the change started: it says it wasn't made", async () => {
    await finished("pr");
    pick();
    w.github.pr.state = "MERGED";
    await w.go();
    expect(outcomes()).toEqual(["pr"]);
    w.read((store) => settlePr(store, KEY, { pr: 107, merged: true }, w.clock.now));
    expect(await w.shown()).toMatchObject({
      ...{ state: "merged", taste: [{ current: 0, picked: 1, went: "missed" }] },
    });
  });

  it("needs no plan on a ticket that turned out risky: what the user wants is said by the pick", async () => {
    await finished("pr");
    w.read((store) => store.raiseRisk(KEY, "It changed how people sign in."));
    theyPush("Theirs.\n");
    pick();
    const waiting = await w.shown();
    expect([waiting.state, waiting.plan]).toEqual(["approved", undefined]);
    await w.go();
    expect(outcomes()).toEqual(["pr", "pr"]);
    expect(await w.shown()).toMatchObject({ state: "in_review", taste: [{ current: 1 }] });
    const [, second] = await w.calls();
    expect(second?.brief).toMatch(/Commits that aren't yours[^#]*What someone else did/);
  });

  it("isn't handed to the user when its agent finds a problem: the reason is beside the question", async () => {
    await finished("problem");
    pick();
    await w.go(3);
    expect(outcomes()).toEqual(["pr", "ticket_problem"]);
    expect(await w.shown()).toMatchObject({
      ...{ state: "in_review", pr: 107 },
      taste: [
        { current: 0, went: "missed", why: "Its agent says: “The page it names isn't there.”" },
      ],
    });
    expect(w.ghCalls.filter(([noun, verb]) => noun === "issue" && verb === "edit")).toEqual([]);
  });

  /** A pick that comes to wait for a yes, as the ticket's text changed before its run began. */
  async function waitsForYes(...acts: Parameters<typeof oneOwnerWorld>) {
    await finished(...acts);
    pick();
    w.github.issue = { ...w.github.issue, body: "Another thing altogether." };
    await w.go();
    expect(outcomes()).toEqual(["pr"]);
    expect(await w.shown()).toMatchObject({
      ...{ state: "awaiting_approval", taste: [{ went: "queued" }] },
      yes_again: "the issue changed since you approved it",
    });
  }

  it("that comes to wait for a yes can be let go: the finished work is in review again, as it was", async () => {
    await waitsForYes("pr");
    w.read((store) => sendBack(store, KEY, w.clock.now));
    await w.go(2);
    const { state, taste: left } = await w.shown();
    expect([state, left?.[0]?.current, left?.[0]?.picked]).toEqual(["in_review", 0, undefined]);
    expect(outcomes()).toEqual(["pr"]);
  });

  it("that comes to wait for a yes is made on the same pull request once it has one", async () => {
    await waitsForYes("pr");
    await w.approve();
    await w.go();
    expect(w.attempts()[1]).toMatchObject({ outcome: "pr", fix_pr: 107 });
    expect(await w.shown()).toMatchObject({ state: "in_review", taste: [{ current: 1 }] });
  });

  describe("made on GitHub by a run that never got to say so", () => {
    /** The pick's run as an engine that died after its push left it. */
    async function pushedThenDied() {
      await finished("pr", "pr");
      pick();
      await w.go();
      asLeftByADeadEngine(w.file("conductor.db"), 2);
      sqlOn(w.file("conductor.db"), "UPDATE tastes SET current = 0, picked = 1, went = 'queued'");
    }
    const recovered = async () => {
      const { runner } = w.newEngine();
      await runner.recover();
      await w.go();
    };

    it("counts as made after a crash: its commit is what the pull request holds", async () => {
      await pushedThenDied();
      await recovered();
      expect(outcomes()).toEqual(["pr", "orphaned"]);
      expect(await w.shown()).toMatchObject({ state: "in_review", taste: [{ current: 1 }] });
    });

    it("doesn't when the pull request doesn't hold that commit: it is made then", async () => {
      await pushedThenDied();
      w.git("fetch", "-q", "origin", BRANCH);
      w.git("push", "-qf", "origin", `FETCH_HEAD~1:refs/heads/${BRANCH}`);
      await recovered();
      expect(outcomes()).toEqual(["pr", "orphaned", "pr"]);
      expect(await w.shown()).toMatchObject({ state: "in_review", taste: [{ current: 1 }] });
    });
  });

  it("isn't open again when a later run leaves it once more, and every later run is told its answer", async () => {
    await finished("asks", "refuses", "asks");
    pick();
    await w.go();
    expect(await taste()).toMatchObject([{ current: 1 }]);
    pick({ choice: 2 });
    await w.go();
    expect(await taste()).toMatchObject([{ attempt: 1, current: 2 }]);
    const [first, second, resumed, whole] = await w.calls();
    expect(first?.brief).not.toContain("Already left");
    expect(second?.brief).toMatch(/Already left[^#]*> .*save\.ts\?\n> It is: Blue\n/);
    for (const call of [resumed, whole]) {
      expect(call?.brief).toMatch(
        /Already left[^#]*> .*save\.ts\?\n> It is: Green, as the user picked\n/,
      );
    }
    expect(whole?.args).not.toContain("--resume");
  });

  it("is never what only looks like one: the brief says what isn't", async () => {
    await finished();
    const [first] = await w.calls();
    for (const no of ["a check that fails", "a changed test", "a line of the ticket", "undone"]) {
      expect(first?.brief.split("taste.json")[1]).toContain(no);
    }
  });

  it("isn't asked about work that failed or was planned: only what a pull request holds has any", async () => {
    w = await oneOwnerWorld("nothing", "asks");
    w.github.issue = issue(7, DOCS_TICKET);
    await w.approve();
    await w.go();
    expect(await taste()).toBeUndefined();
    await w.go();
    expect((await taste())?.[0]?.attempt).toBe(2);
  });

  it("is refused a pick that names nothing, changes nothing, or comes while it is worked on", async () => {
    await finished("pr");
    expect(() => pick({ place: 3 })).toThrow("no such question");
    expect(() => pick({ choice: 9 })).toThrow("one of its options");
    expect(() => pick({ choice: 0 })).toThrow("has that answer already");
    expect(w.state()).toBe("in_review");
    pick();
    w.read((store) => store.setState(KEY.repo, KEY.number, "running", w.clock.now));
    expect(() => pick({ choice: 2 })).toThrow("only an in_review ticket");
  });
});
