// The window with the cloud switched on: a card says "Cloud" or "Mac" and where its run is, in every
// look, and a ticket GitHub won't run says once that it runs here after all.
import { rm, writeFile } from "node:fs/promises";
import { newKeys } from "../engine/src/conductor/cloud-seal.ts";
import { cloudGhBin } from "../test-support/cloud-gh-cli.ts";
import {
  busyFile,
  type CloudHub,
  deafFile,
  hubRuns,
  keyFile,
  unlistedFile,
} from "../test-support/cloud-github.ts";
import { issue } from "../test-support/github-fake.ts";
import { DOCS_TICKET, type RunIssue } from "../test-support/worker-fake.ts";
import { FITS, legible, misfits } from "./checks.ts";
import { BODY, expect, IDS, LOOKS, REPO, type Shown, test } from "./window.ts";

/** The cloud is asked every 15 seconds where a run is, and a slow machine is given twice that. */
const SOON = { timeout: 60_000 };
const ticket = (number: number, title: string, waits: string): RunIssue => {
  const body = `${BODY}\n### Waits for\n${waits}\n`;
  return { ...issue(number, DOCS_TICKET, { title }), body };
};
const ISSUES = [
  ticket(21, "Say what the app does", "none"),
  ticket(22, "Sign the app", "needs the Mac: Xcode"),
];

const hubOf = (s: Shown): CloudHub => ({
  ...{ dir: s.file("hub"), origin: s.w.origin, agent: s.file("cloud-agent") },
});

/** An agent that works until the test lets it go, then asks for its PR. */
async function pretend(s: Shown, more: string): Promise<void> {
  await cloudGhBin(s.w.bin, hubOf(s));
  const script = `#!/bin/sh
cat > /dev/null
while [ $# -gt 0 ]; do [ "$1" = --add-dir ] && box=$2; shift; done
echo Said > said.md
git add . && git -c user.name=w -c user.email=w@example.com commit -qm 'Say it'
while [ ! -e '${s.file("go")}' ]; do sleep 0.2; done
echo 'Say what the app does' > "$box/pr-title.txt"
echo 'It says it.' > "$box/pr-body.md"
echo '{"type":"result","subtype":"success","is_error":false}'
`;
  await writeFile(s.file("cloud-agent"), script, { mode: 0o755 });
  const { publicKey, privateKey } = newKeys();
  await writeFile(keyFile(hubOf(s)), privateKey);
  await writeFile(s.file("settings"), `${more}cloud_key=${publicKey}\n`);
  await s.w.plan({ 21: ["held-pr"], 22: ["held-pr"] });
}

const place = (s: Shown, category: string, n: number) =>
  s.cardIn(category, n).locator(`[data-testid="${IDS.cardPlace}"]`);

async function approve(s: Shown, number: number): Promise<void> {
  await s.select(number);
  await s.action("approve").click();
  await expect(s.by(IDS.note)).toContainText("Approved");
}

for (const look of LOOKS) {
  test(`${look}: a card says where its run is, from GitHub's queue to its pull request`, async ({
    open,
  }) => {
    test.setTimeout(240_000);
    const s = await open({
      look,
      issues: ISSUES,
      reviews: false,
      before: (s) => pretend(s, `look=${look}\n`),
    });
    await s.page.emulateMedia({ reducedMotion: "reduce" });
    await writeFile(busyFile(hubOf(s)), "");

    await s.by(IDS.openSettings).click();
    const cloud = s.option(IDS.toggle, "cloud");
    await expect(cloud).toHaveAttribute("aria-checked", "false");
    await expect(s.panel("settings")).toContainText("Every ticket runs on this Mac");
    await cloud.click();
    await expect(cloud).toHaveAttribute("aria-checked", "true");
    await expect(s.panel("settings")).toContainText("Up to 5 tickets at once on GitHub's machines");
    await s.shoot("cloud-setting");
    await s.page.keyboard.press("Escape");

    await approve(s, 22);
    await approve(s, 21);
    await expect(place(s, "working", 22)).toHaveText("Mac", SOON);
    await expect(place(s, "working", 21)).toHaveText("Cloud", SOON);
    await expect(s.cardIn("working", 21)).toContainText("Waiting for GitHub");
    await expect(s.by(IDS.place)).toHaveText("In the cloud, on GitHub's machines");
    await expect(s.by(IDS.spent)).toContainText("counts as $15.00, its whole budget");
    expect(await misfits(s.page)).toEqual(FITS);
    await legible(s.page, "cloud-waiting");
    await s.shoot("cloud-waiting");

    await rm(busyFile(hubOf(s)));
    await expect(s.cardIn("working", 21)).toContainText("Running on GitHub", SOON);
    await s.shoot("cloud-running");

    await writeFile(s.file("go"), "");
    await expect(s.cardIn("working", 21)).toContainText("In review", SOON);
    await expect(place(s, "working", 21)).toHaveText("Cloud");
    await s.shoot("cloud-finished");
    expect(hubRuns(hubOf(s))).toHaveLength(1);
  });

  test(`${look}: a ticket GitHub won't run says that it runs on the Mac, and why`, async ({
    open,
  }) => {
    test.setTimeout(120_000);
    const before = async (s: Shown) => {
      await pretend(s, `look=${look}\ncloud=on\n`);
      await writeFile(s.file("hub/off"), "");
    };
    const s = await open({ look, issues: ISSUES, reviews: false, before });
    await approve(s, 21);
    await expect(place(s, "working", 21)).toHaveText("Mac", SOON);
    await expect(s.by(IDS.place)).toHaveText(
      "On this Mac, because GitHub said no: it has no such workflow or run, or none this login may use.",
    );
    await s.shoot("cloud-refused");
    expect(s.store((store) => store.attempts(REPO, 21))).toHaveLength(1);
  });

  test(`${look}: a Stop that GitHub doesn't hear yet says so, and goes on being asked for`, async ({
    open,
  }) => {
    test.setTimeout(180_000);
    const before = (s: Shown) => pretend(s, `look=${look}\ncloud=on\n`);
    const s = await open({ look, issues: ISSUES, reviews: false, before });
    await approve(s, 21);
    await expect(s.cardIn("working", 21)).toContainText("Running on GitHub", SOON);
    await writeFile(deafFile(hubOf(s)), "");
    await s.action("stop").click();
    await expect(s.cardIn("working", 21)).toContainText("Stopping: iStack keeps asking GitHub");
    await expect(s.action("stop")).toHaveCount(0);
    expect(await misfits(s.page)).toEqual(FITS);
    await legible(s.page, "cloud-stopping");
    await s.shoot("cloud-stopping");
    await rm(deafFile(hubOf(s)));
    await expect(s.by(IDS.because)).toContainText("You stopped it.", SOON);
    expect(hubRuns(hubOf(s))).toMatchObject([{ conclusion: "cancelled" }]);
  });
}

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
  expect(hubRuns(hubOf(s))[0]).toMatchObject({ conclusion: "cancelled" });
});
