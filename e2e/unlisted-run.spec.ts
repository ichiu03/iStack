// The user's Stop of a run that GitHub was asked for and hasn't listed: the window says that it may still
// run there, leads to GitHub, and says it no more once iStack has found and stopped it.
import { rm, writeFile } from "node:fs/promises";
import { deafFile, hubRuns, unlistedFile } from "../test-support/cloud-github.ts";
import { legible } from "./checks.ts";
import { approve, hubOf, ISSUES, pretend, SOON } from "./cloud-hub.ts";
import { expect, IDS, REPO, type Shown, test } from "./window.ts";

// In one look, the one with the least room for a third button: iStack looks for a minute first.
test("kitchen: a stopped run that GitHub never listed says it may still run there", async ({
  open,
}) => {
  test.setTimeout(240_000);
  const before = async (s: Shown) => {
    await pretend(s, "look=kitchen\ncloud=on\n");
    await writeFile(deafFile(hubOf(s)), "");
    await writeFile(unlistedFile(hubOf(s)), "1001");
  };
  const s = await open({ look: "kitchen", issues: ISSUES, reviews: false, before });
  await s.page.emulateMedia({ reducedMotion: "reduce" });
  await approve(s, 21);
  await expect.poll(() => hubRuns(hubOf(s)).length, SOON).toBe(1);
  await s.action("stop").click();
  await expect(s.by(IDS.because)).toContainText("GitHub may still be running it", {
    timeout: 120_000, // it looks for a minute first
  });
  await legible(s.page, "cloud-unlisted");
  await s.shoot("cloud-unlisted");
  await s.action("openRuns").click();
  await expect.poll(s.opened).toEqual([`https://github.com/${REPO}/actions`]);
  await rm(deafFile(hubOf(s)));
  await rm(unlistedFile(hubOf(s)));
  await expect(s.by(IDS.because)).not.toContainText("may still", SOON);
  // The window says so once GitHub took the stop; the run's end comes after its program's.
  await expect.poll(() => hubRuns(hubOf(s))[0]?.conclusion, SOON).toBe("cancelled");
});
