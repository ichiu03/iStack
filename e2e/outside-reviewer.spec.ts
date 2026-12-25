// The outside reviewer in the window, in every look: named in the settings once GitHub knows the login, and
// what the user can press on a ticket it never answered.
import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { HEAD } from "../test-support/pr-fake.ts";
import { seedReady } from "../test-support/window-seed.ts";
import { FITS, legible, misfits } from "./checks.ts";
import {
  docsIssue,
  expect,
  IDS,
  LOOKS,
  REPO,
  type Setup,
  type Shown,
  TICKETS,
  test,
} from "./window.ts";

const [LOGIN, KEY] = ["coderabbitai[bot]", { repo: REPO, number: 33 }];
const settings = (s: Shown) => readFile(s.file("settings"), "utf8");
const NOT_FOUND = "echo 'gh: Not Found (HTTP 404)' >&2; exit 1";

/** GitHub also knows who CodeRabbit is, and nobody else. */
async function knows(s: Shown) {
  const gh = join(s.w.bin, "gh");
  await rename(gh, `${gh}-rest`);
  const script = `#!/bin/sh
case "$2" in
users/coderabbitai%5Bbot%5D) echo '{"login":"${LOGIN}","type":"Bot"}';;
users/*) ${NOT_FOUND};;
*) exec "$0-rest" "$@";;
esac
`;
  await writeFile(gh, script, { mode: 0o755 });
}

/** A passed PR it has been silent on for 2 hours, so its ticket is the user's. */
const silent: Setup["seed"] = (store, dir) => {
  seedReady(REPO, KEY.number, HEAD, "Say what the app does")(store, dir);
  const at = new Date().toISOString();
  store.putOutsideWait({
    ...{ ...KEY, pr: 133, login: LOGIN, head: HEAD, since: at, ask_at: at },
    ...{ asked: true, over: true },
  });
  const reason = `${LOGIN} hasn't reviewed the newest commit of PR #133 in 2 hours, so you decide: go on without it, or ask it again`;
  store.updateRoute(REPO, KEY.number, { agent: null, model: null, effort: null, reason });
  store.setState(REPO, KEY.number, "needs_user", new Date());
};

for (const look of LOOKS) {
  test.describe(look, () => {
    test("the outside reviewer is named in the settings once GitHub knows the login", async ({
      open,
    }) => {
      const s = await open({ look, issues: TICKETS, before: knows });
      await s.page.emulateMedia({ reducedMotion: "reduce" });
      const save = s.by(IDS.saveOutsider);
      let field = s.by(IDS.outsiderInput);
      await s.by(IDS.openSettings).click();
      await expect(field).toHaveValue("");
      await expect(s.by(IDS.outsiderHint)).toContainText("Nobody.");
      await expect(save).toBeDisabled();

      await field.fill("nobody-at-all");
      await save.click();
      await expect(s.by(IDS.outsiderError)).toContainText(
        "GitHub knows nobody by the login nobody-at-all.",
      );
      await expect(s.by(IDS.outsiderError)).toBeInViewport({ ratio: 0.99 });
      await expect(field).toHaveValue("nobody-at-all");
      expect(await settings(s)).not.toContain("outside_reviewer");
      expect(await misfits(s.page)).toEqual(FITS);
      await legible(s.page, "outsider-refused");
      await s.shoot("outsider-refused");

      await field.fill(LOGIN);
      await expect(s.by(IDS.outsiderError)).toHaveCount(0);
      await s.page.keyboard.press("Enter");
      await expect(s.by(IDS.outsiderHint)).toContainText(`A pull request waits for ${LOGIN}`);
      await expect(field).toBeFocused();
      expect(await settings(s)).toContain(`outside_reviewer=${LOGIN}\n`);
      expect(await misfits(s.page)).toEqual(FITS);
      await legible(s.page, "outsider-named");
      await s.shoot("outsider-named");

      await s.restart();
      field = s.by(IDS.outsiderInput); // the new window's
      await s.by(IDS.openSettings).click();
      await expect(field).toHaveValue(LOGIN);
      await field.fill("");
      await s.by(IDS.saveOutsider).click();
      await expect(s.by(IDS.outsiderHint)).toContainText("Nobody.");
      expect(await settings(s)).toContain("outside_reviewer=\n");
    });

    test("a ticket it never answered goes on without it, or asks it again, as the user says", async ({
      open,
    }) => {
      const issues = [docsIssue(KEY.number, "Say what the app does")];
      const s = await open({ look, issues, seed: silent, reviews: false });
      await s.page.emulateMedia({ reducedMotion: "reduce" });
      await s.select(KEY.number);
      await expect(s.by(IDS.because)).toContainText("hasn't reviewed the newest commit");
      await expect(s.action("withoutOutside")).toHaveText("Go on without it");
      await expect(s.action("askOutside")).toHaveText("Ask it again");
      await expect(s.action("tryAgain")).toHaveCount(0);
      await s.toggle("auto_merge");
      await expect(s.action("withoutOutside")).toHaveText("Merge without it");
      expect(await misfits(s.page)).toEqual(FITS);
      await legible(s.page, "outsider-silent");
      await s.shoot("outsider-silent");
      await s.action("askOutside").click();
      await expect.poll(() => s.stored(KEY.number)?.state).toBe("in_review");
      expect(s.store((store) => store.outsideWait(REPO, 133))).toMatchObject({ over: false });
    });
  });
}
