// The model and effort of each of Claude's roles, in the settings: in every look, kept over a restart,
// and said on a ticket that runs on something else than the usual.
import { readFile, writeFile } from "node:fs/promises";
import { expect, IDS, LOOKS, type Shown, TICKETS, test } from "./window.ts";

const NOTE = "ot the usual Opus 5.6, medium effort";

for (const look of LOOKS) {
  test.describe(look, () => {
    test("each role's model and effort can be changed, hold for the next run and stay after a restart", async ({
      open,
    }) => {
      const s = await open({
        ...{ look, issues: TICKETS },
        // What an older version saved for every ticket: nothing reads it.
        before: (shown: Shown) => writeFile(shown.file("settings"), `effort=high\nlook=${look}\n`),
      });
      const row = (role: string) => s.option(IDS.role, role);
      const model = (role: string) => row(role).getByTestId(IDS.roleModel);
      const effort = (role: string) => row(role).getByTestId(IDS.roleEffort);
      await s.by(IDS.openSettings).click();
      await expect(s.by(IDS.role)).toHaveCount(5);
      for (const role of ["builder", "checker", "alfred", "drafts", "rough"]) {
        await expect(model(role)).toHaveValue("claude-opus-5-6");
        await expect(effort(role)).toHaveValue("medium");
      }
      await expect(s.by(IDS.roleNote)).toHaveCount(0);
      const names = await model("builder").locator("option").allTextContents();
      expect(names.sort()).toEqual(["Fable 5.2", "Opus 5.5", "Opus 5.6", "Sonnet 5.5"]);
      await row("rough").scrollIntoViewIfNeeded();
      await s.shoot("roles-usual");

      await model("builder").selectOption("claude-sonnet-5-5");
      await expect(row("builder").getByTestId(IDS.roleNote)).toContainText(NOTE);
      await expect(effort("builder")).toBeEnabled();
      await effort("builder").selectOption("high");
      await expect(effort("builder")).toBeEnabled();
      await expect(s.by(IDS.roleNote)).toHaveCount(1);
      await expect(s.by(IDS.settingsError)).toHaveCount(0);
      await row("builder").scrollIntoViewIfNeeded();
      await s.shoot("roles-changed");
      const lines = (await readFile(s.file("settings"), "utf8")).split("\n");
      expect(lines).toContain("role.builder.model=claude-sonnet-5-5");
      expect(lines).toContain("role.builder.effort=high");

      await s.restart();
      await s.select(21);
      // The ticket that waits runs on it now, and says so.
      await expect(s.by(IDS.model)).toContainText(`Sonnet 5.5, high effort (n${NOTE})`);
      await s.shoot("roles-ticket");
      await s.by(IDS.openSettings).click();
      await expect(model("builder")).toHaveValue("claude-sonnet-5-5");
      await expect(effort("builder")).toHaveValue("high");
      await model("builder").selectOption("claude-opus-5-6");
      await expect(effort("builder")).toBeEnabled();
      await effort("builder").selectOption("medium");
      await expect(s.by(IDS.roleNote)).toHaveCount(0);
      await expect(s.by(IDS.model)).toHaveText(/Opus 5\.6, medium effort$/);
    });
  });
}
