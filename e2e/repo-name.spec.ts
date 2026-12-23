// The window always says which repository it works on, in every look, and opens only its page.
import { readFile, writeFile } from "node:fs/promises";
import { alfredWorld, draft } from "../test-support/alfred-bridge-fake.ts";
import { windowGhBin } from "../test-support/window-gh-cli.ts";
import { engineEntry, launchApp } from "./build.ts";
import { FITS, legible, misfits } from "./checks.ts";
import { expect, IDS, LOOKS, REPO, type Shown, TICKETS, test } from "./window.ts";

/** 60 characters. */
const LONG = "some-company-in-need/the-service-that-sends-weekly-overviews";

/** The engine works on LONG, and so does the fake GitHub. */
async function useLong(s: Shown) {
  const registry = s.file("agents.yaml");
  const text = await readFile(registry, "utf8");
  await writeFile(registry, text.replace(`repo: ${REPO}`, `repo: ${LONG}`));
  const files = { issues: s.file("world.json"), prs: s.w.prsFile, proof: s.file("proof.json") };
  await windowGhBin(s.w.bin, files, LONG);
}

/** The name is whole in sight with nothing over it, and all on the page fits and reads. */
async function expectShown(s: Shown, repo: string, where: string) {
  const name = s.by(IDS.repo);
  await expect(name, where).toHaveText(repo);
  await expect(name, where).toHaveAccessibleName(new RegExp(repo));
  await expect(name, where).toHaveAttribute("title", new RegExp(repo));
  await expect(name, where).toBeInViewport({ ratio: 0.99 });
  // Every corner of it: a panel may cover just its end.
  const covered = await name.evaluate((button) => {
    const { left, right, top, bottom } = button.getBoundingClientRect();
    return [left + 2, (left + right) / 2, right - 2].flatMap((x) =>
      [top + 2, bottom - 2]
        .filter((y) => !button.contains(document.elementFromPoint(x, y)))
        .map((y) => [x, y]),
    );
  });
  expect(covered, where).toEqual([]);
  expect(await misfits(s.page), where).toEqual(FITS);
  await legible(s.page, where);
}

for (const look of LOOKS) {
  test.describe(look, () => {
    test("the repository is named with no tickets, opens its own page only, and stays when the engine is gone", async ({
      open,
    }) => {
      const s = await open({ look });
      await s.page.emulateMedia({ reducedMotion: "reduce" });
      await expect(s.by(IDS.ticket)).toHaveCount(0);
      await expectShown(s, REPO, "no tickets");
      await s.shoot("repo-empty");

      const page = `https://github.com/${REPO}`;
      await s.page.evaluate(
        (urls) => {
          for (const url of urls) window.open(url);
        },
        [
          `${page}/settings`,
          `${page}2`,
          `${page}/`,
          "https://github.com/",
          "https://evil.example/",
        ],
      );
      await s.by(IDS.repo).click();
      await expect.poll(s.opened).toEqual([page]);

      await s.stopEngine();
      await expect(s.by(IDS.status)).toBeVisible();
      await expectShown(s, REPO, "engine gone");
      await s.shoot("repo-lost");
    });

    test("a long name fits with a ticket selected and with each panel open", async ({ open }) => {
      expect(LONG).toHaveLength(60);
      const s = await open({ look, issues: TICKETS, ledger: [], before: useLong });
      await s.page.emulateMedia({ reducedMotion: "reduce" });
      await expect(s.by(IDS.card)).toHaveCount(TICKETS.length);
      await s.by(IDS.card).first().click();
      await expect(s.by(IDS.ticket)).toBeVisible();
      await expectShown(s, LONG, "a ticket");
      await s.shoot("repo-long");
      for (const [id, answer] of [
        [IDS.openSettings, "You merge each pull request"],
        [IDS.openResults, "Nothing recorded"],
        [IDS.openReport, "3 wait for you"],
      ] as const) {
        await s.openPanel(id, answer);
        await expectShown(s, LONG, id);
        await s.shoot(`repo-${id}`);
        await s.page.keyboard.press("Escape");
        await expect(s.by(IDS.panel)).toHaveCount(0);
      }
      await s.stopEngine();
      await expect(s.by(IDS.status)).toBeVisible();
      await expectShown(s, LONG, "engine gone");
      await s.shoot("repo-long-lost");
    });

    test("Alfred's panel at its tallest leaves the name in sight", async () => {
      const world = await alfredWorld([], `look=${look}\n`, engineEntry);
      const app = await launchApp({ ...world.env, ISTACK_NO_FOCUS: "1" });
      try {
        const page = await app.firstWindow();
        await app.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows()[0]?.setContentSize(1100, 720),
        );
        const by = (id: string) => page.getByTestId(id);
        await expect(by(IDS.repo)).toHaveText(world.repo, { timeout: 20_000 });
        const done = Array.from({ length: 9 }, (_, i) => ({
          ...{ id: `C${i}`, text: `Searching a list of ${i},000 items is fast` },
          check: "a benchmark",
        }));
        world.alfred.replies = [{ drafts: [1, 2, 3].map((n) => draft(`Search ${n}`, { done })) }];
        await by(IDS.input).fill("Search is slow");
        await by(IDS.input).press("Enter");
        await expect(by(IDS.draft)).toHaveCount(3);
        const [name, panel] = [await by(IDS.repo).boundingBox(), await by(IDS.panel).boundingBox()];
        if (!name || !panel) throw new Error("the name or the panel isn't on the page");
        expect(panel.height).toBeGreaterThan(400);
        expect(name.y + name.height).toBeLessThanOrEqual(panel.y);
      } finally {
        await app.close();
        await world.close();
      }
    });
  });
}
