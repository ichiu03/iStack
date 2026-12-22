// Agents' name tags: on tickets, and the list of names in the settings, in every look.
import { appendFile, readFile, writeFile } from "node:fs/promises";
import { MOST_NAMES, STARTING_NAMES } from "../engine/src/api.ts";
import { HEAD } from "../test-support/pr-fake.ts";
import { seedReady } from "../test-support/window-seed.ts";
import { expect, IDS, LOOKS, REPO, type Shown, TICKETS, test } from "./window.ts";

/** As long as a name can be. */
const LONGEST = "Wolfgang Wellingtons";
const settings = (s: Shown) => readFile(s.file("settings"), "utf8");
const agent = (s: Shown, role: string) => s.option(IDS.ticketAgent, role);
/** The names on the list, in order. */
const list = (s: Shown) =>
  s.by(IDS.name).evaluateAll((all) => all.map((one) => (one as HTMLElement).dataset.id));

for (const look of LOOKS) {
  test.describe(look, () => {
    test("a run wears its name while it works, and keeps it once done, whatever the list says", async ({
      open,
    }) => {
      test.setTimeout(120_000);
      const before = (s: Shown) => appendFile(s.file("settings"), `names=${LONGEST}\n`);
      const s = await open({ look, issues: TICKETS, reviews: false, before });
      await s.w.plan({ 21: ["held-pr"] });
      await s.select(21);
      await expect(s.by(IDS.cardAgent)).toHaveCount(0);
      await expect(s.by(IDS.ticketAgent)).toHaveCount(0);
      await s.action("approve").click();
      const tag = s.card(21).locator(s.by(IDS.cardAgent));
      await expect(tag).toHaveText(LONGEST, { timeout: 40_000 });
      await expect(tag).toBeInViewport({ ratio: 0.99 });
      await expect(s.by(IDS.cardAgent)).toHaveCount(1);
      await expect(agent(s, "builder")).toHaveText(`Being built by ${LONGEST}`);
      const [card, name] = [await s.card(21).boundingBox(), await tag.boundingBox()];
      expect(name?.x).toBeGreaterThanOrEqual((card?.x ?? 0) - 1);
      expect((name?.x ?? 0) + (name?.width ?? 0)).toBeLessThanOrEqual(
        (card?.x ?? 0) + (card?.width ?? 0) + 1,
      );
      await s.shoot("name-working");

      await writeFile(`${s.w.env.FAKE_CLAUDE_PLAN}.go`, ""); // the fake claude asks for its PR now
      await expect(agent(s, "builder")).toHaveText(`Built by ${LONGEST}`, { timeout: 40_000 });
      await expect(s.by(IDS.cardAgent)).toHaveCount(0);
      await writeFile(s.file("settings"), `look=${look}\nnames=Zed\n`);
      await s.restart();
      await s.select(21);
      await expect(agent(s, "builder")).toHaveText(`Built by ${LONGEST}`);
    });

    test("a ticket's page says who built and who reviewed it, and nothing for older work", async ({
      open,
    }) => {
      const s = await open({
        look,
        seed(store, dir) {
          for (const n of [300, 301]) seedReady(REPO, n, HEAD, `Ticket ${n}`)(store, dir);
          store.nameAgent({ repo: REPO, number: 300, attempt: 1 }, ["Bob"]);
          store.nameAgent({ repo: REPO, number: 300, head: HEAD }, ["Lucy"]);
        },
      });
      await s.select(300);
      await expect(agent(s, "builder")).toHaveText("Built by Bob");
      await expect(agent(s, "reviewer")).toHaveText("Reviewed by Lucy");
      await s.shoot("name-ready");
      await s.select(301);
      await expect(s.by(IDS.ticketAgent)).toHaveCount(0);
    });

    test("names are added, removed and put back with the keyboard, and a restart keeps them", async ({
      open,
    }) => {
      const s = await open({ look, issues: TICKETS });
      const press = (key: string) => s.page.keyboard.press(key);
      let field = s.by(IDS.nameInput);
      await s.by(IDS.openSettings).click();
      await expect.poll(() => list(s)).toEqual([...STARTING_NAMES]);
      await expect(s.by(IDS.startingNames)).toHaveCount(0);

      await field.focus();
      await s.page.keyboard.type("Jas"); // each of them a ticket's key elsewhere
      await expect(field).toHaveValue("Jas");
      expect(s.stored(21)?.state).toBe("awaiting_approval");
      await press("Enter");
      await expect.poll(() => list(s)).toEqual([...STARTING_NAMES, "Jas"]);
      await expect(field).toHaveValue("");
      await expect(field).toBeFocused();
      await expect.poll(() => settings(s)).toContain(`names=${[...STARTING_NAMES, "Jas"]}\n`);

      const remove = (name: string) => s.option(IDS.removeName, name);
      await expect(remove("Bob")).toHaveAccessibleName("Remove Bob");
      await remove("Bob").focus();
      await press("Enter");
      await expect(s.option(IDS.name, "Bob")).toHaveCount(0);
      await expect(remove("Ricky")).toBeFocused();
      await s.restart();
      await s.by(IDS.openSettings).click();
      await expect.poll(() => list(s)).toEqual([...STARTING_NAMES.slice(1), "Jas"]);

      field = s.by(IDS.nameInput); // the new window's
      await s.by(IDS.startingNames).focus();
      await press("Enter");
      await expect.poll(() => list(s)).toEqual([...STARTING_NAMES]);
      await expect(field).toBeFocused();
    });

    test("names are edited with the mouse, what is typed stays, and what is wrong is said", async ({
      open,
    }) => {
      const before = (s: Shown) => appendFile(s.file("settings"), "names=Bob,Ricky\n");
      const s = await open({ look, issues: TICKETS, before });
      const field = s.by(IDS.nameInput);
      const add = s.by(IDS.addName);
      await s.by(IDS.openSettings).click();
      await expect(add).toBeDisabled();
      await field.fill(",");
      await expect(add).toBeDisabled(); // no name in it
      await field.fill("bob");
      await add.click();
      await expect(s.by(IDS.namesError)).toHaveText("bob is on the list already");
      await expect(field).toHaveValue("bob");

      const long = `${LONGEST} the Third`;
      await field.fill(long);
      await expect(s.by(IDS.namesError)).toHaveCount(0);
      await add.click();
      await expect(s.by(IDS.namesError)).toContainText("20 characters");
      await expect(field).toHaveValue(long);
      expect(await list(s)).toEqual(["Bob", "Ricky"]);
      await s.shoot("names");

      // The page updates under the field.
      await field.fill("Half a na");
      await s.issues(...TICKETS.slice(1));
      await s.by(IDS.sync).click();
      await expect(s.by(IDS.sync)).toBeEnabled();
      await expect(field).toHaveValue("Half a na");

      await s.option(IDS.removeName, "Bob").click();
      await expect.poll(() => list(s)).toEqual(["Ricky"]);
      await s.option(IDS.removeName, "Ricky").click(); // the last one: the starting names are back
      await expect.poll(() => list(s)).toEqual([...STARTING_NAMES]);
      await expect(field).toHaveValue("Half a na");
    });

    test("a change that couldn't be saved says so in view, however long the list", async ({
      open,
    }) => {
      const names = Array.from({ length: MOST_NAMES }, (_, i) => `Name number ${i}`);
      const before = (s: Shown) => appendFile(s.file("settings"), `names=${names}\n`);
      const s = await open({ look, issues: TICKETS, before });
      await s.by(IDS.openSettings).click();
      await expect.poll(() => list(s)).toEqual(names);
      await s.stopEngine();
      await s.option(IDS.toggle, "voice").click();
      await expect(s.by(IDS.settingsError)).toBeInViewport({ ratio: 0.99 });
      const last = s.option(IDS.removeName, names.at(-1) as string);
      await last.click();
      await expect(s.by(IDS.namesError)).toBeInViewport({ ratio: 0.99 });
      await expect(last).toBeFocused();
      expect(await list(s)).toEqual(names);
    });
  });
}
