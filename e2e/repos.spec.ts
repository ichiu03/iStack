// The window on two repos, in every look: always which one it shows, the other in two clicks, and every
// press, answer, link and half-typed line stays with the repo it was for. Both repos have tickets with the
// same numbers, and a GitHub each (test-support/two-repos-window.ts).
import { readFile, writeFile } from "node:fs/promises";
import type { Locator } from "@playwright/test";
import type { TicketState } from "../engine/src/api.ts";
import { greenWorld, HEAD } from "../test-support/pr-fake.ts";
import { ticketBody } from "../test-support/ticket-body.ts";
import { DEMO, type TwoRepos, twoRepos } from "../test-support/two-repos-window.ts";
import { seedReady } from "../test-support/window-seed.ts";
import { FITS, legible, misfits } from "./checks.ts";
import { docsIssue, expect, IDS, LOOKS, type Setup, type Shown, test } from "./window.ts";

const SECOND = "octo/second";
/** 60 characters. */
const LONG = "some-company-in-need/the-service-that-sends-weekly-overviews";
const ENGINE = { timeout: 30_000 };

const ISSUES = {
  own: [docsIssue(21, "Say what the app does")],
  second: [docsIssue(21, "Sort the list by date"), docsIssue(24, "Show who made it")],
};

type World = Awaited<ReturnType<typeof twoRepos>>;

/** The window with both repos, as `more` changes them. */
async function openTwo(
  open: (setup: Setup) => Promise<Shown>,
  look: Setup["look"],
  more: Partial<TwoRepos> & { setup?: Partial<Setup> } = {},
) {
  const { setup, ...repos } = more;
  let world: World | undefined;
  const s = await open({
    ...{ look, ...setup },
    async before(shown) {
      world = await twoRepos(shown, { second: SECOND, issues: ISSUES, ...repos });
      await setup?.before?.(shown);
    },
  });
  await still(s);
  if (!world) throw new Error("no repos");
  return {
    ...{ s, world },
    /** Two clicks: the name, then the repo. */
    async pick(repo: string) {
      await s.by(IDS.repo).click();
      await s.option(IDS.repoPick, repo).click();
      await expectOnly(s, repo);
    },
    state: (repo: string, n: number): TicketState | undefined =>
      s.store((store) => store.routedTicket(repo, n)?.state),
  };
}

const still = (s: Shown) => s.page.emulateMedia({ reducedMotion: "reduce" });

/** The header names `repo`, and every ticket on the page is of it. */
async function expectOnly(s: Shown, repo: string) {
  await expect(s.by(IDS.repo)).toHaveAccessibleName(new RegExp(`^${repo}, choose a repo`));
  await expect(s.by(IDS.ticket)).toHaveAttribute("data-ticket", new RegExp(`^${repo}#`), ENGINE);
  const others = `[data-ticket]:not([data-ticket^="${repo}#"])`;
  await expect(s.page.locator(others)).toHaveCount(0);
}

/**
 * Presses `button` until it counts. For a second after a switch no yes is taken, as nobody has read it yet,
 * and after one the window made by itself no click but on the repo's name.
 */
const pressed = (button: Locator, counted: () => Promise<boolean>) =>
  expect
    .poll(async () => {
      if (await counted()) return true;
      await button.click({ timeout: 500 }).catch(() => {}); // it goes once it counts
      return counted();
    }, ENGINE)
    .toBe(true);

/** All fits, reads, and is kept as a picture. */
async function fits(s: Shown, name: string) {
  await legible(s.page, name);
  expect(await misfits(s.page), name).toEqual(FITS);
  await s.shoot(name);
}

for (const look of LOOKS) {
  test.describe(look, () => {
    test("the name opens a short list, and picking the other shows only that one", async ({
      open,
    }) => {
      const { s, world, pick, state } = await openTwo(open, look);
      await expectOnly(s, DEMO);
      // Said without the list, to a screen reader too.
      await expect(s.by(IDS.repoElsewhere)).toHaveText("2 wait elsewhere", ENGINE);
      await expect(s.by(IDS.repo)).toHaveAccessibleName(`${DEMO}, choose a repo. 2 wait elsewhere`);
      await fits(s, "repos-waiting");

      await s.by(IDS.repo).click();
      await expect(s.by(IDS.repoPick)).toHaveText([
        `${DEMO}You are here1 waits for you`,
        `${SECOND}2 wait for you`,
      ]);
      await fits(s, "repos-list");
      await s.by(IDS.repo).click();
      await expect(s.by(IDS.repoList)).toHaveCount(0);
      // Turning to something else puts it away too, and the keyboard goes there.
      await s.by(IDS.repo).click();
      await s.by(IDS.input).click();
      await expect(s.by(IDS.repoList)).toHaveCount(0);
      await expect(s.by(IDS.input)).toBeFocused();

      // Nothing of the one's page is used again for the other's: not a field either, with what undo brings back.
      await s.by(IDS.input).evaluate((field) => field.setAttribute("data-first", ""));
      await pick(SECOND);
      await expect(s.by(IDS.input)).toBeVisible();
      await expect(s.page.locator("[data-first]")).toHaveCount(0);
      await expect(s.by(IDS.ticketTitle)).toContainText("Sort the list by date");
      await expect(s.by(IDS.repoElsewhere)).toHaveText("1 waits elsewhere", ENGINE);
      await fits(s, "repos-second");

      // GitHub's pages are the shown repo's.
      await s.by(IDS.openIssue).click();
      await s.by(IDS.repo).click();
      await s.by(IDS.repoOpen).click();
      await expect(s.by(IDS.repoList)).toHaveCount(0);
      const page = `https://github.com/${SECOND}`;
      await expect.poll(s.opened).toEqual([`${page}/issues/21`, page]);

      // A yes to its #21 leaves the other #21 waiting.
      const said = async () => state(SECOND, 21) !== "awaiting_approval";
      await pressed(s.action("approve"), said);
      expect(state(DEMO, 21)).toBe("awaiting_approval");
      await pick(DEMO);
      await expect(s.action("approve")).toBeVisible();

      // The settings break while both are on: said at once, and the other can't be picked until it is put right.
      await world.turn(`repo.${SECOND}=perhaps`);
      await expect(s.by(IDS.repoElsewhere)).toContainText("rouble elsewhere", ENGINE);
      await s.by(IDS.repo).click();
      await expect(s.option(IDS.repoPick, SECOND)).toContainText("Something is wrong: line 2");
      await expect(s.option(IDS.repoPick, SECOND)).toBeDisabled();
      await fits(s, "repos-shut");
    });

    test("by the keyboard alone: open, move, pick, and close with Escape", async ({ open }) => {
      // The other has nothing yet, so there is nothing to say beside the name.
      const { s } = await openTwo(open, look, { issues: { own: ISSUES.own } });
      const { keyboard } = s.page;
      await expectOnly(s, DEMO);
      await expect(s.by(IDS.repo)).toHaveAccessibleName(`${DEMO}, choose a repo`);
      await fits(s, "repos-two");
      await s.by(IDS.repo).focus();
      await keyboard.press("Enter");
      await expect(s.option(IDS.repoPick, DEMO)).toBeFocused();
      await keyboard.press("ArrowDown");
      await expect(s.option(IDS.repoPick, SECOND)).toBeFocused();
      await keyboard.press("ArrowDown");
      await expect(s.by(IDS.repoOpen)).toBeFocused();
      await keyboard.press("ArrowDown"); // round
      await keyboard.press("ArrowUp");
      await expect(s.by(IDS.repoOpen)).toBeFocused();
      await keyboard.press("Escape");
      await expect(s.by(IDS.repoList)).toHaveCount(0);
      await expect(s.by(IDS.repo)).toBeFocused();
      await expectOnly(s, DEMO);
      await keyboard.press("Enter");
      await keyboard.press("ArrowDown");
      await keyboard.press("Enter");
      await expect(s.by(IDS.repo)).toHaveAccessibleName(new RegExp(`^${SECOND}, choose a repo`));
      await expect(s.by(IDS.ticket)).toHaveCount(0);
      await expect(s.by(IDS.repo)).toBeFocused();
    });

    test("a long name fits, and what is wrong in a repo is said in the header and in the list", async ({
      open,
    }) => {
      expect(LONG).toHaveLength(60);
      const { s } = await openTwo(open, look, { own: LONG, refused: true });
      await expectOnly(s, LONG);
      await expect(s.by(IDS.repoElsewhere)).toContainText("rouble elsewhere", ENGINE);
      await expect(s.by(IDS.repo)).toContainText(LONG);
      // Where there isn't room for all of it, the repo's own name is what stays whole.
      const named = s.by(IDS.repo).getByText(LONG.slice(LONG.indexOf("/") + 1));
      await expect(named).toBeInViewport({ ratio: 0.99 });
      expect(await named.evaluate((one) => one.scrollWidth <= one.clientWidth)).toBe(true);
      await fits(s, "repos-long");
      await s.by(IDS.repo).click();
      await expect(s.option(IDS.repoPick, SECOND)).toContainText("Something is wrong: GitHub");
      await fits(s, "repos-wrong");
      await s.page.keyboard.press("Escape");
      for (const [id, answer] of [
        [IDS.openSettings, "These hold for all your repos"],
        [IDS.openResults, "The numbers are for all your repos"],
      ] as const) {
        await s.openPanel(id, answer);
        await fits(s, `repos-${id}`);
        await s.page.keyboard.press("Escape");
      }
      await s.stopEngine();
      await expect(s.by(IDS.status)).toBeVisible();
      await fits(s, "repos-long-lost");
    });

    test("a talk with Alfred, his drafts and a half-typed line stay with their repo", async ({
      open,
    }) => {
      const answer = {
        ...{ say: "Here is what I drafted.", question: null },
        drafts: [{ title: "Add a dark mode", body: ticketBody() }],
      };
      const { s, world, pick } = await openTwo(open, look, { alfred: [{ answer }] });
      await expect(s.by(IDS.repoElsewhere)).toBeVisible(ENGINE);
      await s.by(IDS.input).fill("Half a wish");
      await pick(SECOND);
      await expect(s.by(IDS.input)).toHaveValue("");
      await s.by(IDS.input).fill("A dark mode please");
      await s.by(IDS.input).press("Enter");
      await expect(s.by(IDS.repoOf)).toHaveText(`About ${SECOND}`);
      await expect(s.by(IDS.draft)).toHaveCount(1, ENGINE);
      await fits(s, "repos-alfred");

      await pick(DEMO);
      await expect(s.by(IDS.input)).toHaveValue("Half a wish");
      await expect(s.by(IDS.draft)).toHaveCount(0);
      await expect(s.by(IDS.repoElsewhere)).toContainText("Alfred waits in second", ENGINE);
      await fits(s, "repos-alfred-elsewhere");

      await pick(SECOND);
      await expect(s.by(IDS.draft)).toHaveCount(1);
      await pressed(s.by(IDS.file), async () => (await world.filed("second")).length > 0);
      expect(await world.filed("second")).toEqual(["Add a dark mode"]);
      expect(await world.filed("own")).toEqual([]);
    });

    test("the repo goes off while the user types: none of it goes to iStack's own", async ({
      open,
    }) => {
      const { s, world, pick, state } = await openTwo(open, look);
      await expect(s.by(IDS.repoElsewhere)).toBeVisible(ENGINE);
      await pick(SECOND);
      await s.by(IDS.input).pressSequentially("Add a");
      await world.turn(`repo.${SECOND}=off`);
      await expect(s.by(IDS.notice)).toContainText(`${SECOND} isn't on show`, ENGINE);
      await s.page.keyboard.type(" login");
      await s.page.keyboard.press("Enter");
      await expect(s.by(IDS.repo)).toHaveText(DEMO, ENGINE); // the engine was asked again since
      await expect(s.by(IDS.input)).toHaveValue("");
      await expect(s.by(IDS.message)).toHaveCount(0);
      expect(await s.page.evaluate(() => document.activeElement === document.body)).toBe(true);
      expect(state(DEMO, 21)).toBe("awaiting_approval");
      expect(await s.opened()).toEqual([]);

      // Back on, it is there again with what was typed.
      await world.turn(`repo.${SECOND}=on`);
      await expect(s.by(IDS.repo)).toHaveAccessibleName(/choose a repo/, ENGINE);
      await pick(SECOND);
      await expect(s.by(IDS.input)).toHaveValue("Add a");
    });

    test("a finished ticket's proof, pictures and pull request are its own repo's", async ({
      open,
    }) => {
      const proof = (repo: string, says: string) => {
        const green = greenWorld(repo);
        const evidence = `## Evidence\n1. Click **${says}**. You should see: the three looks.\n`;
        const body = `${green.pr.body.replace("Closes #7.", "Closes #5.")}\n${evidence}`;
        const more = { files: [{ path: "app/src/main.ts" }], state: "OPEN", closes: [`${repo}#5`] };
        const pr = { ...green.pr, number: 105, body, isCrossRepository: false, ...more };
        return JSON.stringify({ ...green, issues: [docsIssue(5, says)], pr });
      };
      const issues = { own: [docsIssue(5, "Settings")], second: [docsIssue(5, "Results")] };
      const { s, pick } = await openTwo(open, look, {
        issues,
        setup: {
          seed(store, dir) {
            seedReady(DEMO, 5, HEAD, "Settings")(store, dir);
            seedReady(SECOND, 5, HEAD, "Results")(store, dir);
          },
          async before(shown) {
            await writeFile(shown.file("own/proof.json"), proof(DEMO, "Settings"));
            await writeFile(shown.file("second/proof.json"), proof(SECOND, "Results"));
          },
        },
      });
      for (const [repo, says, other] of [
        [DEMO, "Settings", "Results"],
        [SECOND, "Results", "Settings"],
        [DEMO, "Settings", "Results"],
      ] as const) {
        await pick(repo);
        await s.by(IDS.card, `[data-ticket="${repo}#5"]`).click();
        await expect(s.by(IDS.see)).toContainText(`Click ${says}`, ENGINE);
        await expect(s.by(IDS.ticket)).not.toContainText(`Click ${other}`);
        await s.action("openPr").click();
      }
      const pulls = [DEMO, SECOND, DEMO].map((repo) => `https://github.com/${repo}/pull/105`);
      await expect.poll(s.opened).toEqual(pulls);
    });

    test("the repo is kept over a restart; one that is off since says why iStack's own shows", async ({
      open,
    }) => {
      const { s, world, pick } = await openTwo(open, look);
      await expect(s.by(IDS.repoElsewhere)).toBeVisible(ENGINE);
      await pick(SECOND);
      await s.by(IDS.input).fill("Half a line");
      await expect
        .poll(() => readFile(s.file(`calls/${SECOND}/unsent-words`), "utf8").catch(String))
        .toContain("Half a line");
      await s.restart();
      await expectOnly(s, SECOND);
      await expect(s.by(IDS.input)).toHaveValue("Half a line");

      await s.close();
      await world.turn(`repo.${SECOND}=off`);
      await s.launch();
      await still(s);
      await expect(s.by(IDS.repo)).toHaveText(DEMO, ENGINE);
      await expect(s.by(IDS.notice)).toContainText(
        `${SECOND} isn't on show, because iStack is off`,
      );
      await fits(s, "repos-off");
      // With one repo on, the name is what it always was: a button to its page.
      await pressed(s.by(IDS.noticeAction), async () => (await s.by(IDS.notice).count()) === 0);
      await fits(s, "repos-one");
      await s.by(IDS.repo).click();
      await expect.poll(s.opened).toEqual([`https://github.com/${DEMO}`]);

      await s.close();
      await world.turn(`repo.${SECOND}=perhaps`);
      await s.launch();
      await still(s);
      await expect(s.by(IDS.repo)).toContainText(DEMO, ENGINE);
      await expect(s.by(IDS.notice)).toContainText(
        `${SECOND} isn't on show, because line 2 of the settings file turns its repo neither on nor off`,
      );
      await fits(s, "repos-unread");
    });
  });
}
