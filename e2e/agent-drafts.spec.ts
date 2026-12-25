// What agents report, on screen as Alfred's drafts, in every look: the real engine has him write them
// (a fake `claude` that answers what the test says) and files what the user says yes to on a fake GitHub.
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ClaudeTurn } from "../test-support/alfred-claude-cli.ts";
import type { GhIssue, GhWorld } from "../test-support/alfred-gh-cli.ts";
import { seedProblem, seedRun } from "../test-support/review-seed.ts";
import { DOCS_TICKET } from "../test-support/worker-fake.ts";
import { FITS, legible, misfits } from "./checks.ts";
import { BODY, expect, IDS, LOOKS, REPO, type Setup, type Shown, test } from "./window.ts";

const WHY =
  "The README it names was removed. <b>Which</b> page should [change](https://evil.example)?";
const LABELS = [...DOCS_TICKET, "risk:medium", "type:bug"];
const START = "docs/start.md opens with what the app does.";

const ticket = (goal: string, risk = "low") => `### Goal
${goal}

### Why
New people can't tell what it is for.

### Done criteria
- [ ] The first line says it. Check: \`engine/test/answer.test.ts\`

### Files likely touched
\`docs/start.md\`

### Risk
${risk}

### Complexity
low

### Size
S`;
const answers = (title: string, body: string, type = "docs"): ClaudeTurn => ({
  answer: {
    what: "It names the page that is there now.",
    same_as: null,
    draft: { title, type, body },
  },
});

const onGithub = (number: number, title: string, body: string): GhIssue => ({
  ...{ number, title, body, labels: DOCS_TICKET, state: "OPEN" },
});
const seedFrom = { repo: REPO, body: BODY };

/** #21's agent says it can't be done, and #22's listed another problem. */
const REPORTED: Pick<Setup, "seed"> = {
  seed(store, dir) {
    seedProblem(store, { ...seedFrom, number: 21, title: "Say what the app does" }, dir, WHY);
    seedRun(store, { repo: REPO, number: 22, title: "Show the total", at: new Date() }, dir, {});
    store.setState(REPO, 22, "needs_user", new Date());
    store.keepSpotted({ repo: REPO, number: 22, attempt: 1 }, [
      { title: "Search is slow", body: "Typing one letter takes four seconds." },
    ]);
  },
};

/** Alfred's own `claude` and GitHub, in place of the window's. */
async function alfredsOwn(shown: Shown, turns: ClaudeTurn[]): Promise<void> {
  const issues = [
    onGithub(21, "Say what the app does", BODY),
    onGithub(22, "Show the total", BODY),
  ];
  const github: GhWorld = { issues, labels: LABELS, private: false };
  await writeFile(shown.file("github.json"), JSON.stringify(github));
  await writeFile(shown.file("answers.json"), JSON.stringify(turns));
  await writeFile(shown.file("claude-calls.jsonl"), "");
  for (const name of ["claude", "gh"]) {
    const cli = join(import.meta.dirname, `../test-support/alfred-${name}-cli.ts`);
    const run = [process.execPath, cli, shown.w.dir].map((arg) => JSON.stringify(arg)).join(" ");
    await writeFile(join(shown.w.bin, name), `#!/bin/sh\nexec ${run} "$@"\n`, { mode: 0o755 });
  }
}
const github = async (s: Shown) =>
  JSON.parse(await readFile(s.file("github.json"), "utf8")) as GhWorld;

const BOTH = [
  answers("Say what the app does on the start page", ticket(START, "medium")),
  answers("Make search fast", ticket("Search answers at once."), "docs"),
];

for (const look of LOOKS) {
  test.describe(look, () => {
    const start = async (open: (setup: Setup) => Promise<Shown>, turns = BOTH, more = {}) => {
      const s = await open({ look, ...REPORTED, before: (one) => alfredsOwn(one, turns), ...more });
      await s.page.emulateMedia({ reducedMotion: "reduce" });
      return s;
    };
    const nth = (s: Shown, n: number) => s.by(IDS.reported).nth(n);
    const press = (s: Shown, n: number, action: string) =>
      nth(s, n).locator(`[data-testid="${IDS.reportedAction}"][data-action="${action}"]`);

    test("a ticket that can't be done comes back corrected, and a yes changes and starts it", async ({
      open,
    }) => {
      const s = await start(open);
      await s.select(21);
      await expect(s.by(IDS.openDrafts)).toHaveText("See Alfred's corrected ticket", {
        timeout: 20_000,
      });
      await expect(s.by(IDS.callFold)).toContainText("2 problems");
      await expect(nth(s, 1)).toContainText("Make search fast", { timeout: 20_000 });
      // It is what iStack recommends, so it is the one button that stands out.
      await expect(s.by(IDS.advice)).toContainText("Read Alfred's corrected ticket");
      await expect(s.by(IDS.openDrafts, "[data-main]")).toHaveCount(1);
      await expect(s.by(IDS.action, "[data-main]")).toHaveCount(0);
      expect(await misfits(s.page), "its page").toEqual(FITS);
      await legible(s.page, "the way to the draft");
      await s.shoot("agent-draft-way");
      await s.by(IDS.openDrafts).click();
      const mine = nth(s, 0);
      await expect(mine).toContainText("Corrects #21: its agent says it can't be done");
      await expect(mine.getByTestId(IDS.reportedFacts)).toContainText("Risk: medium (it was low)");
      await expect(mine.getByTestId(IDS.reportedBody)).toContainText(START);
      await expect(mine.getByTestId(IDS.reportedSaid)).toContainText(WHY);
      expect(await mine.locator("a, b b, blockquote b").count()).toBe(0); // only ever text
      expect(await misfits(s.page)).toEqual(FITS);
      await legible(s.page, "a corrected ticket");
      await s.shoot("agent-draft");
      expect((await github(s)).issues[0]?.title).toBe("Say what the app does"); // nothing yet
      await press(s, 0, "file").scrollIntoViewIfNeeded();
      await s.shoot("agent-draft-buttons");
      await press(s, 0, "file").dblclick();
      await expect(mine.getByTestId(IDS.reportedNote)).toContainText("starts again", {
        timeout: 20_000,
      });
      const [changed] = (await github(s)).issues;
      expect(changed).toMatchObject({ title: "Say what the app does on the start page" });
      expect(changed?.body).toContain(START);
      expect(changed?.labels).toContain("risk:medium");
      await expect(s.cardIn("working", 21)).toBeVisible({ timeout: 20_000 });
      await expect(s.by(IDS.openDrafts)).toHaveCount(0);
    });

    test("another problem becomes a ticket only by a yes, which still waits to start", async ({
      open,
    }) => {
      const s = await start(open);
      const mine = nth(s, 1);
      await expect(mine).toContainText("Make search fast", { timeout: 20_000 });
      await mine.getByTestId(IDS.reportedFold).click();
      await expect(mine).toContainText("A new ticket, from the agent on #22");
      expect((await github(s)).issues).toHaveLength(2);
      await press(s, 1, "file").click();
      await expect(mine.getByTestId(IDS.reportedNote)).toContainText("#41", { timeout: 20_000 });
      const filed = (await github(s)).issues[2];
      expect(filed).toMatchObject({ number: 41, title: "Make search fast" });
      await expect(s.cardIn("needs_yes", 41)).toBeVisible({ timeout: 20_000 }); // its own yes to start
    });

    test("one that a ticket covers already says so by itself, until the user has seen it", async ({
      open,
    }) => {
      const covered = { answer: { what: "It is the same.", same_as: "#21", draft: null } };
      const only: Setup["seed"] = (store, dir) => {
        seedRun(
          store,
          { repo: REPO, number: 22, title: "Show the total", at: new Date() },
          dir,
          {},
        );
        store.setState(REPO, 22, "needs_user", new Date());
        store.keepSpotted({ repo: REPO, number: 22, attempt: 1 }, [
          { title: "The start page says nothing", body: "New people can't tell what it is for." },
        ]);
      };
      const s = await start(open, [covered], { seed: only });
      const mine = nth(s, 0);
      await expect(mine.getByTestId(IDS.reportedNote)).toContainText("covers this already", {
        timeout: 20_000,
      });
      await expect(s.by(IDS.callFold)).toContainText("From your agents");
      await mine.getByTestId(IDS.reportedFold).click();
      await expect(mine.getByTestId(IDS.reportedSaid)).toContainText("New people can't tell");
      expect(await misfits(s.page)).toEqual(FITS);
      await legible(s.page, "one that a ticket covers");
      await s.shoot("agent-known");
      await press(s, 0, "seen").click();
      await expect(s.by(IDS.reported)).toHaveCount(0);
      await s.restart();
      await expect(s.cardIn("needs_yes", 22)).toBeVisible({ timeout: 20_000 });
      await expect(s.by(IDS.reported)).toHaveCount(0);
    });

    test("they wait through a restart, and one that is dropped stays away", async ({ open }) => {
      const s = await start(open);
      await expect(s.by(IDS.reported)).toHaveCount(2, { timeout: 20_000 });
      await expect(nth(s, 1)).toContainText("Make search fast", { timeout: 20_000 });
      await nth(s, 1).getByTestId(IDS.reportedFold).click();
      await press(s, 1, "drop").click();
      await expect(press(s, 1, "drop")).toHaveText("Drop it for good");
      await press(s, 1, "drop").click();
      await expect(s.by(IDS.reported)).toHaveCount(1);
      await s.restart();
      await expect(s.by(IDS.reported)).toHaveCount(1);
      await expect(nth(s, 0)).toContainText("Say what the app does on the start page");
      const calls = await readFile(s.file("claude-calls.jsonl"), "utf8");
      expect(calls.trim().split("\n")).toHaveLength(2); // each was written once
    });

    test("over the daily limit the agent's own words wait as its own, and hold nothing up", async ({
      open,
    }) => {
      const today = new Date().toISOString();
      const spent: Setup["seed"] = (store, dir) => {
        REPORTED.seed?.(store, dir);
        store.endAlfredRun(store.startAlfredRun("earlier", 200, today), 200, today);
      };
      const s = await start(open, BOTH, { seed: spent });
      await expect(nth(s, 0).getByTestId(IDS.reportedNote)).toContainText("the agent's own words", {
        timeout: 20_000,
      });
      await nth(s, 0).getByTestId(IDS.reportedFold).click();
      await expect(nth(s, 0).getByTestId(IDS.reportedSaid)).toContainText("in its own words");
      await expect(press(s, 0, "file")).toHaveCount(0);
      await legible(s.page, "own words");
      await s.shoot("agent-own-words");
      await s.select(21);
      await expect(s.action("change")).toBeEnabled();
      expect(await readFile(s.file("claude-calls.jsonl"), "utf8")).toBe("");
    });
  });
}
