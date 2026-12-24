// Each line of "what done means" on a finished ticket shows how iStack checked it and what came out, in
// words, a number and pictures, in every look, and still does once the ticket shipped
// (docs/plans/istack-plus-pstack-build.md, 6.5).

import { keepPictures } from "../engine/src/try/kept-pictures.ts";
import { issue } from "../test-support/github-fake.ts";
import { greenWorld, HEAD, type PrWorld } from "../test-support/pr-fake.ts";
import { seedReady } from "../test-support/window-seed.ts";
import { DOCS_TICKET } from "../test-support/worker-fake.ts";
import { FITS, legible, misfits } from "./checks.ts";
import { BODY, expect, IDS, LOOKS, REPO, type Shown, test } from "./window.ts";

const TITLE = "Say what the app does";

/** GitHub with the pull request of ticket #32; a green CI, and no picture of its own. */
function world(): PrWorld {
  const green = greenWorld(REPO);
  const body = green.pr.body.replace("Closes #7.", "Closes #32.");
  const pr = { ...green.pr, number: 132, title: TITLE, body, closes: [`${REPO}#32`] };
  return { ...green, issues: [{ number: 32, title: TITLE, body: BODY }], pr };
}

/** The window itself, as a check would have pictured it: twice the size of the first, so they differ. */
async function pictured(s: Shown) {
  const shot = async (width: number) => ({
    criterion: "C2",
    png: await s.page.screenshot({ clip: { x: 0, y: 0, width, height: 90 }, scale: "css" }),
  });
  const pictures = [await shot(160), await shot(320)];
  const ticketsFile = s.file("conductor.db");
  await keepPictures({ ticketsFile, repo: REPO, pr: 132, head: HEAD }, pictures);
}

const met = (id: string, proof: string) => ({ id, status: "met" as const, proof, why: "It does." });
const criteria = [
  met("C1", "Read the first line. It printed: words in the first line: 12"),
  met("C2", "Opened the window on made-up tickets. It printed: 3 cards"),
];

for (const look of LOOKS) {
  test(`${look}: every line shows how iStack checked it and what came out, before and after it ships`, async ({
    open,
  }) => {
    const ran = { commands: 5, dropped: 0 };
    const s = await open({
      ...{ look, before: (shown) => shown.proof(world()) },
      issues: [{ ...issue(32, DOCS_TICKET), body: BODY }],
      seed: seedReady(REPO, 32, HEAD, TITLE, { criteria, ran }),
    });
    await s.page.emulateMedia({ reducedMotion: "reduce" });
    await expect(s.card(32)).toBeVisible();
    await pictured(s);

    const shows = async (name: string) => {
      const line = (id: string) => s.by(IDS.doneResults, `[data-id="${id}"]`).locator("li");
      const first = line("C1").first();
      await expect(first).toContainText("words in the first line: 12", { timeout: 20_000 });
      await expect(first).toContainText("iStack tried it on this version. Read the first line.");
      await expect(line("C2").first()).toContainText("It printed: 3 cards");
      for (const [at, width] of [160, 320].entries()) {
        const picture = line("C2").nth(at + 1);
        await expect(picture).toContainText(
          `Picture ${at + 1} of 2 from that try, where the change ran too`,
        );
        await expect(picture.locator("img")).toHaveJSProperty("naturalWidth", width);
        await picture.evaluate((one) => one.scrollIntoView({ block: "center" }));
        await expect(picture.locator("img")).toBeInViewport();
      }
      expect(await misfits(s.page), name).toEqual(FITS);
      await legible(s.page, name);
      await s.shoot(name);
    };
    await s.select(32);
    await shows("line-proof-ready");
    s.store((store) => store.setState(REPO, 32, "merged", new Date()));
    await expect(s.cardIn("shipped", 32)).toBeVisible();
    await shows("line-proof-shipped");
  });
}
