// A question about the product in the real app: its agent asks while it works, the ticket comes under "Needs
// you" at once, the rest goes on, and the user's own words send the work on by itself. In every look.
import { writeFile } from "node:fs/promises";
import { issue } from "../test-support/github-fake.ts";
import { ASKED } from "../test-support/question-file.ts";
import { DOCS_TICKET } from "../test-support/worker-fake.ts";
import { readable } from "./readable.ts";
import { BODY, expect, IDS, LOOKS, REPO, test } from "./window.ts";

const TICKET = { ...issue(41, DOCS_TICKET, { title: "Show what it costs" }), body: BODY };
const LONG = { timeout: 60_000 };
const WORDS = "Only members, but show “from €10” to everyone.";

for (const look of LOOKS) {
  test(`${look}: an agent's question waits for the user, and their answer goes back into its work`, async ({
    open,
  }) => {
    test.setTimeout(150_000);
    let go = async () => {};
    const s = await open({
      ...{ look, issues: [TICKET], reviews: false },
      async before({ w }) {
        await w.plan({ 41: ["asks-pr"] });
        await writeFile(`${w.prsFile}.view`, "");
        go = () => writeFile(`${w.env.FAKE_CLAUDE_PLAN}.go`, "");
      },
    });
    await s.page.emulateMedia({ reducedMotion: "reduce" });
    await s.select(41);
    await s.action("approve").click();

    const asked = s.by(IDS.questions);
    await expect(asked).toContainText(ASKED.question, LONG);
    await expect(s.cardIn("needs_yes", 41)).toContainText("Asks you something");
    await expect(s.by(IDS.questionSays)).toContainText("The rest goes on.");
    await expect(s.action("stop")).toBeVisible(); // it still works
    const picks = s.by(IDS.questionPick);
    await expect(picks).toHaveCount(3);
    await expect(picks.first()).toContainText(ASKED.pick);
    await expect(picks.first()).toContainText("pick");
    await asked.scrollIntoViewIfNeeded();
    await readable(s, "question");

    await go();
    await expect(s.cardIn("needs_yes", 41)).toContainText("Waiting for your answer", LONG);
    await expect(s.by(IDS.because)).toContainText("waits for your answer to its question");
    await expect(s.by(IDS.questionSend)).toBeDisabled();
    await s.by(IDS.questionText).fill(WORDS);
    await s.by(IDS.questionText).scrollIntoViewIfNeeded();
    await readable(s, "question-typed");
    await s.by(IDS.questionSend).focus();
    await s.page.keyboard.press("Enter");

    await expect(s.action("openPr")).toBeVisible(LONG); // nothing else was pressed
    await expect(asked).toHaveCount(0);
    const [kept, runs] = s.store((store) => [
      store.questions({ repo: REPO, number: 41 }),
      store.attempts(REPO, 41).map(({ outcome }) => outcome),
    ]);
    expect(kept).toMatchObject([{ answer: WORDS, by: "user", told: 2 }]);
    expect(runs).toEqual(["waiting", "pr"]);
  });
}
