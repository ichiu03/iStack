// "Try it" on a finished ticket of a web app in another repo, pressed in the real window (docs/architecture.md,
// "Trying a pull request"). The press runs the real command. No browser opens: the tests' windows never take
// the user's focus (ISTACK_NO_FOCUS), so the address it would open is read off the window.
import { mkdir, readdir } from "node:fs/promises";
import { issue } from "../test-support/github-fake.ts";
import { HEAD } from "../test-support/pr-fake.ts";
import { VERSION, webPull } from "../test-support/try-web-world.ts";
import { seedReady } from "../test-support/window-seed.ts";
import { FITS, legible, misfits } from "./checks.ts";
import { BODY, expect, IDS, LOOKS, REPO, type Setup, type Shown, test } from "./window.ts";

const BROKEN = {
  "server.mjs": 'console.log("line one\\nno database at localhost"); process.exit(1);\n',
};

/** Ticket #32, finished as PR 132 of a web app. */
const ready = (look: Setup["look"], files: Record<string, string> = {}): Setup => ({
  ...{ look, issues: [{ ...issue(32, ["status:in-review"]), body: BODY }] },
  seed: seedReady(REPO, 32, HEAD, "Show today's entry first"),
  before: async (shown) => {
    await mkdir(shown.file("web"));
    const at = { repo: REPO, number: 132 };
    const { url, world } = await webPull(shown.file("web"), {}, files, at);
    const pr = { ...world.pr, title: "Show today's entry first", closes: [`${REPO}#32`] };
    const issues = [{ number: 32, title: "Show today's entry first", body: BODY }];
    await shown.proof({ ...world, pr, issues });
    await mkdir(shown.file("tmp"));
    Object.assign(shown.env, { ISTACK_REMOTE_URL: url, TMPDIR: shown.file("tmp") });
  },
});

/** The part of the ticket on show for seeing it for oneself. */
async function seen(s: Shown) {
  await s.select(32);
  const see = s.by(IDS.see);
  await expect(see).toBeVisible({ timeout: 20_000 });
  return see;
}

test("one press starts a web app's own version and names its address, and closing it leaves nothing", async ({
  open,
}) => {
  const s = await open(ready("midnight"));
  const see = await seen(s);
  await expect(see).toContainText("opens it in your browser, on made-up data, never your own");
  await expect(see).toContainText("code an agent wrote, on this Mac, as you, and opens it in your");
  await expect(see).toContainText("Look at the page it opens on.");
  await s.action("tryIt").click();
  const trying = s.by(IDS.trying);
  await expect(trying).toContainText("The sample app is open.", { timeout: 60_000 });
  const address = /http:\/\/\S+/.exec(await trying.innerText())?.[0] ?? "";
  const text = await (await fetch(address)).text();
  expect(text).toContain(VERSION);
  expect(text).toContain("a made-up entry");
  await trying.scrollIntoViewIfNeeded();
  await s.shoot("try-web-open");

  await s.action("closeTry").click();
  await expect(trying).toContainText("It is closed, and its copy is deleted.", { timeout: 60_000 });
  await expect(fetch(address)).rejects.toThrow();
  const left = (await readdir(s.file("tmp"))).filter((one) => /^try-/.test(one));
  expect(left).toEqual([]);
});

for (const look of LOOKS) {
  test(`${look}: a web app that didn't come up says why, with what it printed and what to add`, async ({
    open,
  }) => {
    const s = await open(ready(look, BROKEN));
    await s.page.emulateMedia({ reducedMotion: "reduce" });
    await seen(s);
    await s.action("tryIt").click();
    const trying = s.by(IDS.trying);
    await expect(trying).toContainText("The app didn't come up: it ended with 1.", {
      timeout: 60_000,
    });
    expect(await trying.innerText()).toContain("line one\nno database at localhost");
    await expect(trying).toContainText('"istack": { "script"');
    await expect(trying).toHaveAttribute("data-tone", "problem");
    await expect(s.action("tryIt")).toBeEnabled();
    await trying.scrollIntoViewIfNeeded();
    expect(await misfits(s.page)).toEqual(FITS);
    await legible(s.page, "try-web-failed");
    await s.shoot("try-web-failed");
  });
}
