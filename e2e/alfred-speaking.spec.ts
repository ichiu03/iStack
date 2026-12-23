// Alfred's words in the window while he still writes them, in every look: the real engine, with a
// `claude` that writes only when the test says so.
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { adds, begins, ends, writer } from "../test-support/alfred-writer.ts";
import { legible } from "./checks.ts";
import { expect, IDS, LOOKS, type Shown, test } from "./window.ts";

const SOON = { timeout: 20_000 };

/** Has the fake gh say what Alfred asks of the repo, and `claude` be the test's. */
async function withWriter(s: Shown) {
  const gh = join(s.w.bin, "gh");
  const rest = (await readFile(gh, "utf8")).split("\n").slice(1).join("\n");
  const about = `case "$1 $2" in "api repos/"*) echo '{"default_branch":"main","private":false}'; exit;; esac`;
  await writeFile(gh, `#!/bin/sh\n${about}\n${rest}`, { mode: 0o755 });
  return writer(s.w.dir, s.w.bin);
}

for (const look of LOOKS) {
  test(`${look}: his words show before he is done, and disturb nothing`, async ({ open }) => {
    let claude!: Awaited<ReturnType<typeof writer>>;
    const s = await open({
      look,
      before: async (shown) => {
        claude = await withWriter(shown);
      },
    });
    await s.page.emulateMedia({ reducedMotion: "reduce" });
    const messages = s.by(IDS.message);
    const long = Array.from({ length: 200 }, (_, i) => `Line ${i + 1} of what I want.`).join(" ");
    await s.by(IDS.input).fill(long);
    await s.by(IDS.input).press("Enter");
    await expect(messages).toHaveCount(1, SOON);

    await claude.write(0, begins("text"), adds("text", "I'll look at how sear"));
    await expect(messages.last()).toHaveText("I'll look at how", SOON);
    await expect(messages.last()).toHaveAttribute("data-from", "alfred");
    await expect(s.by(IDS.alfredStatus)).toContainText("reading the code"); // he is still at work
    // A screen reader waits for the end, where the look has it read his messages out.
    const live = s.page.locator(`[aria-live]:has([data-testid="${IDS.message}"])`);
    const regions = await live.count();
    await expect(live.and(s.page.locator('[aria-busy="true"]'))).toHaveCount(regions);
    await legible(s.page, "speaking");
    await s.shoot("speaking");

    // The user types on, and has scrolled back up: both stay as they are while he writes.
    await s.by(IDS.input).fill("And one more thi");
    const place = () =>
      messages.first().evaluate((first) => {
        let box = first.parentElement;
        while (box && box.scrollHeight <= box.clientHeight + 1) box = box.parentElement;
        return { top: Math.round(first.getBoundingClientRect().top), scrolls: box !== null };
      });
    await messages.first().evaluate((first) => first.scrollIntoView({ block: "start" }));
    const before = await place();
    expect(before.scrolls).toBe(true);
    await messages.last().evaluate((node) => Object.assign(node, { same: true }));
    const answer = {
      ...{ say: "", drafts: [] },
      question: { text: `Which search? ${"It could be either. ".repeat(12)}`, choices: ["A", "B"] },
    };
    const json = JSON.stringify({ say: "", question: answer.question, drafts: [] });
    const half = json.slice(0, json.indexOf("either") + 120);
    await claude.write(0, adds("text", "ch works."), ends, begins("answer"), adds("answer", half));
    await expect(messages.last()).toContainText("Which search? It could be either.", SOON);
    expect(await messages.last().evaluate((node) => "same" in node)).toBe(true);
    expect((await place()).top).toBe(before.top);
    await expect(s.by(IDS.input)).toHaveValue("And one more thi");
    await expect(s.by(IDS.input)).toBeFocused();
    await expect(s.by(IDS.answer)).toHaveCount(0);

    await claude.end(0, answer);
    await expect(s.by(IDS.answer)).toHaveCount(2, SOON);
    await expect(messages).toHaveCount(2);
    await expect(messages.last()).toContainText(answer.question.text.trim());
    await expect(s.page.locator("[aria-busy]")).toHaveCount(0);
    await expect(s.by(IDS.input)).toHaveValue("And one more thi");
  });
}

test("Cancel takes his half-written words away", async ({ open }) => {
  let claude!: Awaited<ReturnType<typeof writer>>;
  const s = await open({
    look: "midnight",
    before: async (shown) => {
      claude = await withWriter(shown);
    },
  });
  await s.by(IDS.input).fill("Search is slow");
  await s.by(IDS.input).press("Enter");
  await claude.write(0, begins("text"), adds("text", "I'll look at how sear"));
  await expect(s.by(IDS.message)).toHaveCount(2, SOON);
  await s.by(IDS.cancel).click();
  await expect(s.by(IDS.alfredStatus)).toContainText("Cancelled", SOON);
  await expect(s.by(IDS.panel)).toHaveCount(0);
  await s.by(IDS.openAlfred).click();
  await expect(s.by(IDS.message)).toHaveText([/Search is slow/]);
  await expect(s.page.locator("[aria-busy]")).toHaveCount(0);
});
