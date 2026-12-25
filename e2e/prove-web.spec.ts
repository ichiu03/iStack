// The engine's own tool that proves a change (engine/src/prove) on a web app in another repo: started, opened
// in a real browser, used by short lines or a Playwright script, filmed and closed. On a Mac's lock and
// GitHub's machine: test-support/shown/.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import type { Shown } from "../engine/src/api.ts";
import { evidenceDir, showsFix, takeShown } from "../engine/src/conductor/evidence.ts";
import { evidenceIn, keptFiles } from "../engine/src/conductor/evidence-kept.ts";
import { placeTool, toolDir, toolProgram } from "../engine/src/conductor/prove-tool.ts";
import { namedAsProof, shownFacts } from "../engine/src/review/shown-files.ts";
import { both, checkWorld, PLAN, script } from "../test-support/check-world.ts";
import { gitIn } from "../test-support/run-clone.ts";
import { browserIn, playwrightCore, TEST_DB, webRepo } from "../test-support/web-world.ts";

let dir: string;
let repo: string;
let env: NodeJS.ProcessEnv;
test.beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "istack-web-test-"));
  repo = webRepo(dir);
  await placeTool(dir); // a copy, as a run has it: outside this repo and its packages
  env = {
    ...process.env,
    ISTACK_DB: TEST_DB,
    PROVE_BROWSER: await browserIn(dir),
    SANDBOX_RUNTIME: "1",
    TMPDIR: dir,
  };
});

/** Runs the tool on the sample app; `steps` go in a file it is given, outside the repo. */
function prove(
  name: string,
  steps: string,
  { ends = ".txt", first = [] as string[], tool = toolProgram(dir) } = {},
) {
  const file = join(dir, `${name}${ends}`);
  writeFileSync(file, steps);
  const evidence = evidenceDir(join(dir, "run.log"));
  const ran = spawnSync(process.execPath, [tool, name, ...first, file], {
    ...{ cwd: repo, encoding: "utf8", env: { ...env, EVIDENCE: evidence } },
  });
  const read = (one: string) => readFileSync(join(evidence, name, one));
  const proof = () => JSON.parse(String(read("proof.json"))) as Shown;
  return { ...ran, read, proof, files: () => readdirSync(join(evidence, name)).sort() };
}
const setting = (more: object) => {
  const file = join(repo, "package.json");
  const json = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify({ ...json, ...more }));
};
const ADD = `type "label:New item" Milk
click button:Add
see status "1 in the list"
shot added
go /
see text:Milk
`;

test("opens a web app, uses it and films it, and leaves its repo as it was", () => {
  // An agent's sandbox puts what is no file in its clone, which can't be copied (web.ts, copyApp).
  execFileSync("mkfifo", [join(repo, ".idea")]);
  const shown = prove("add", ADD);
  expect(shown.stdout).toContain("It worked.");
  expect(shown.status).toBe(0);
  expect(shown.proof()).toMatchObject({ ok: true, changed: false });
  expect(shown.proof().steps.at(-1)).toEqual({ line: "see text:Milk", ok: true, answer: "Milk" });
  expect(shown.files()).toEqual(["added.aria.txt", "added.png", "proof.json", "video.webm"]);
  expect(shown.read("video.webm").toString("hex", 0, 4)).toBe("1a45dfa3");
  expect(shown.read("added.aria.txt").toString()).toContain("1 in the list");
  expect(gitIn(repo, "status", "--porcelain")).toBe("");
  // Its copy of the app went with it, and so did the program that served it.
  expect(readdirSync(dir).filter((one) => one.startsWith("istack-web-"))).toEqual([]);
});

test("stops at the step that fails, and pictures where", () => {
  const { status, proof } = prove("fails", "click button:Remove\nshot never\n");
  expect(status).toBe(1);
  expect(proof().steps).toMatchObject([{ line: "click button:Remove", ok: false }]);
  expect(proof().files.map(({ file }) => file)).toEqual(["failed.png", "video.webm"]);
  const odd = prove("odd", "click buton:Add\n").proof().steps[0];
  expect(odd?.answer).toContain('no target "buton:Add"');
});

test("runs a Playwright script: a dialog, a second tab, an upload and a measured style", () => {
  const text = `import assert from "node:assert/strict";
export default async ({ page, shot, step }) => {
  await step("answer a dialog", async () => {
    page.once("dialog", (one) => one.accept("Eggs"));
    assert.equal(await page.evaluate(() => prompt("Which?")), "Eggs");
  });
  await step("add in a second tab", async () => {
    const [tab] = await Promise.all([page.waitForEvent("popup"), page.evaluate(() => void open("/"))]);
    await tab.getByLabel("New item").fill("Bread");
    await tab.getByRole("button", { name: "Add" }).click();
    await shot("tab", tab);
    await tab.close();
  });
  const own = await page.context().newPage(); // one it opens itself
  await own.goto(page.url());
  await own.getByText("1 in the list").waitFor();
  await own.close();
  await page.setContent('<input type="file"><p style="color: rgb(1, 2, 3)">a</p>');
  const file = { name: "a.txt", mimeType: "text/plain", buffer: Buffer.from("hello") };
  await page.locator("input").setInputFiles(file);
  assert.equal(await page.evaluate(() => document.querySelector("input").files[0].text()), "hello");
  assert.equal(await page.locator("p").evaluate((one) => getComputedStyle(one).color), "rgb(1, 2, 3)");
};`;
  const shown = prove("script", text, { ends: ".mjs" });
  expect(shown.stdout).toContain("It worked.");
  const lines = shown.proof().steps.map(({ line }) => line);
  // The tab's picture is a part of the step before it.
  expect(lines).toEqual([
    expect.stringMatching(/^script [0-9a-f]{12}$/),
    ...["answer a dialog", "add in a second tab", "shot tab"],
  ]);
  expect(shown.files()).toEqual(["proof.json", "tab.aria.txt", "tab.png", "video.webm"]);
});

test("takes a script's failure for one, whatever it swallows, and one that never ran for nothing shown", () => {
  const swallows = `export default async ({ step }) => {
  await step("check it", () => { throw new Error("it is wrong"); }).catch(() => {});
};`;
  const { status, proof } = prove("swallows", swallows, { ends: ".mjs" });
  expect(status).toBe(1);
  expect(proof()).toMatchObject({
    ok: false,
    steps: [
      { ok: false, answer: "a step of it failed" },
      { ok: false, answer: "it is wrong" },
    ],
  });
  const asks = prove("asks", 'import "no-such-package";\nexport default () => {};', {
    ends: ".mjs",
  });
  expect(asks.status).toBe(126);
  expect(asks.proof().steps).toMatchObject([{ ok: false, unstarted: true }]);
});

test("shows a bug on the old version, and the same script working on the new one", async () => {
  const text = `export default async ({ page, step, shot }) => {
  await step("add milk", async () => {
    await page.getByLabel("New item").fill("Milk");
    await page.getByRole("button", { name: "Add" }).click();
    await page.getByText("1 item in the list").waitFor({ timeout: 3000 });
    await shot("one");
  });
};`;
  const base = gitIn(repo, "rev-parse", "HEAD");
  const server = join(repo, "server.mjs");
  writeFileSync(
    server,
    readFileSync(server, "utf8").replace(/\$\{items\.length\} in/, "$" + "{items.length} item in"),
  );
  const old = prove("bug-before", text, { ends: ".mjs", first: ["--at", base] });
  const now = prove("bug-after", text, { ends: ".mjs" });
  expect([old.status, now.status]).toEqual([1, 0]);
  expect(old.proof()).toMatchObject({ commit: base, changed: false });
  // As the engine takes them once the run has ended.
  const { taken, notes } = await takeShown({ log: join(dir, "run.log"), worktree: repo });
  expect(notes).toEqual([]);
  const all = taken.map((one) => one.shown);
  expect(showsFix(all, [base])).toBe(true);
  // Another script that fails is another bug.
  const [after, before] = all;
  const other = { ...before, steps: [{ line: "script 0", ok: false, answer: "" }] } as Shown;
  expect(showsFix([after as Shown, other], [base])).toBe(false);
});

test("says why an app didn't come up, with the last it printed, and never a secret of it", async () => {
  setting({ scripts: { start: "node broken.mjs" } });
  const breaks = (words: string) =>
    writeFileSync(join(repo, "broken.mjs"), `console.log(${words});\nprocess.exit(1);\n`);
  breaks('"no database here"');
  const { status, stdout, proof, read } = prove("down", ADD);
  expect(status).toBe(125);
  const [step, ...more] = proof().steps;
  expect(more).toEqual([]);
  expect(step?.answer).toContain("the app didn't come up: it ended with 1");
  expect(step?.answer).toContain('"istack": { "script"');
  for (const said of [stdout, String(read("output.txt"))]) expect(said).toContain("no database");
  breaks('"ghp_" + "a1B2".repeat(9)');
  expect(String(prove("tells", ADD).read("output.txt"))).toContain("ghp_a1B2");
  const { taken } = await takeShown({ log: join(dir, "run.log"), worktree: repo });
  const kept = taken.map(({ bytes }) => String(bytes.get("output.txt")));
  expect(kept[0]).toContain("no database here");
  expect(kept[1]).toMatch(/^\(left out: it holds what looks like /);
});

test("is inconclusive, never a failure of the app's, without a browser or its port", async () => {
  env.PROVE_BROWSER = "";
  env.PROVE_NO_BROWSER = "it couldn't be downloaded";
  const none = prove("none", ADD);
  // As a shell says of what never started: a fresh agent's check that ends so blames nobody.
  expect(none.status).toBe(126);
  expect(none.proof().steps).toEqual([
    {
      ...{ line: "open the app", ok: false, unstarted: true },
      answer: "inconclusive: there is no browser here to open it in: it couldn't be downloaded",
    },
  ]);
  // One that has no reason beside it, and one that breaks as it starts.
  env.PROVE_NO_BROWSER = "";
  const broken = join(dir, "broken");
  mkdirSync(join(broken, "browser"), { recursive: true });
  env.PROVE_BROWSER = broken;
  writeFileSync(join(broken, "why.txt"), "the disk is full");
  expect(prove("why", ADD).proof().steps[0]?.answer).toMatch(/: the disk is full$/);
  symlinkSync(playwrightCore(), join(broken, "playwright-core"));
  const program = join(broken, "browser/chrome-headless-shell");
  writeFileSync(program, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const breaks = prove("breaks", ADD);
  expect(breaks.status).toBe(126);
  expect(breaks.proof().steps[0]?.answer).toBe("inconclusive: the browser didn't start");
  const other = createServer().listen(0, "127.0.0.1");
  await new Promise((done) => other.once("listening", done));
  const { port } = other.address() as AddressInfo;
  setting({ istack: { script: "dev", port } });
  const [step] = prove("taken", ADD).proof().steps;
  expect(step).toMatchObject({ ok: false, unstarted: true });
  expect(step?.answer).toBe(
    `inconclusive: another program is on port ${port}, which this app needs`,
  );
  await new Promise((done) => other.close(done));
});

test("starts the script the repo names, else dev, else start, with nothing of the proof's own", () => {
  const says = (name: string) => `node -e "console.log('${name}', JSON.stringify(process.env))"`;
  const [dev, start, preview] = ["dev", "start", "preview"].map(says);
  const first = (name: string) => prove(name, ADD).read("output.txt").toString().split(" ")[0];
  setting({ scripts: { start, preview } });
  expect(first("one")).toBe("start");
  setting({ scripts: { start, dev, preview } });
  const all = prove("two", ADD).read("output.txt").toString();
  expect(all).toMatch(/^dev /);
  expect(all).toMatch(/"PORT":"\d+"/);
  expect(all).not.toMatch(/PROVE_|"EVIDENCE"/);
  setting({ scripts: { start, dev, preview }, istack: { script: "preview" } });
  expect(first("three")).toBe("preview");
  setting({ scripts: {}, istack: undefined });
  const none = prove("four", ADD).proof().steps[0]?.answer;
  expect(none).toContain("package.json has no script dev or start");
  expect(existsSync(resolve(repo, ".verify"))).toBe(false);
});

test("has the sample data the repo's own script makes, and says so when it can't be made", () => {
  const file = join(repo, "server.mjs");
  const from =
    'import { existsSync } from "node:fs"; const items = existsSync("made") ? ["Milk"] : [];';
  writeFileSync(file, readFileSync(file, "utf8").replace("const items = [];", from));
  const scripts = { dev: "node server.mjs", seed: "touch made" };
  setting({ scripts, istack: { seed: "seed" } });
  expect(prove("seeded", "see text:Milk\n").status).toBe(0);
  expect(existsSync(join(repo, "made"))).toBe(false); // it ran in the copy
  setting({ scripts: { ...scripts, seed: "echo no table; exit 1" } });
  const { status, stdout } = prove("unseeded", "see text:Milk\n");
  expect(status).toBe(125);
  expect(stdout).toContain('its script "seed", which makes its sample data: it ended with 1');
  expect(stdout).toContain("no table");
});

test("shows nothing of a program that took the app's port while its data was made", () => {
  const theirs = `require("node:http").createServer((_, a) => a.end("Theirs")).listen(process.env.PORT, "localhost")`;
  const pid = join(dir, "theirs.pid");
  writeFileSync(
    join(repo, "seed.cjs"),
    `const { pid } = require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(theirs)}], { detached: true, stdio: "ignore" });
    require("node:fs").writeFileSync(${JSON.stringify(pid)}, String(pid));
    const look = () => fetch("http://localhost:" + process.env.PORT).then(() => process.exit(0), () => setTimeout(look, 20));
    look();`,
  );
  const scripts = { dev: "sleep 60", seed: "node seed.cjs" };
  setting({ scripts, istack: { seed: "seed" } });
  const { status, proof } = prove("taken-later", "see text:Theirs\n");
  process.kill(Number(readFileSync(pid, "utf8")));
  expect(status).toBe(126);
  expect(proof().steps[0]?.answer).toMatch(/^inconclusive: another program is on port \d+/);
});

test("keeps what the steps showed when no video can be made of them", () => {
  rmSync(join(toolDir(dir), "video-page.html"));
  const { status, stderr, proof } = prove("unfilmed", ADD);
  expect([status, proof().ok]).toEqual([0, true]);
  expect(proof().files.map(({ kind }) => kind)).toEqual(["picture"]);
  expect(stderr).toContain("There is no video: ");
});

test("its film, picture and output are kept, and found by name when a pull request gives them as proof", async () => {
  prove("adding", ADD);
  setting({ scripts: { dev: "node none.mjs" } });
  prove("down", ADD);
  const { taken, notes } = await takeShown({ log: join(dir, "run.log"), worktree: repo });
  const evidence = evidenceIn(join(dir, "kept-of-runs"));
  const ticket = { repo: "o/web", number: 7 };
  await evidence.save({ ...ticket, attempt: 1 }, taken, notes, new Date());
  const kept = await keptFiles(evidence, ticket);
  expect(kept).toEqual(expect.arrayContaining(["adding/video.webm", "adding/added.png"]));
  const body = (...names: string[]) =>
    `Closes #7\n\n## Done criteria and proof\n${names.map((name) => `- C1 \`${name}\``).join("\n")}\n`;
  const made = ["adding/video.webm", "adding/added.png", "down/output.txt"];
  const facts = (text: string) => shownFacts(text, kept, [], async () => []);
  expect(namedAsProof(body(...made))).toEqual(made);
  expect(await facts(body(...made))).toEqual({ kept, missing: [] });
  expect((await facts(body("other/video.webm"))).missing).toEqual(["other/video.webm"]);
});

test("takes a script that leaves its server running for one that never came up", () => {
  // It ends at once, a second before its server answers, whatever the machine.
  setting({ scripts: { dev: "{ sleep 1; exec node server.mjs; } &" } });
  const { status, stdout } = prove("left", ADD);
  expect(status).toBe(125);
  expect(stdout).toContain("it ended with 0 and left what it started running");
});

test("fails a page that hangs at a key, and a script that never ends", () => {
  test.setTimeout(180_000);
  const hangs = "document.addEventListener('keydown', () => { for (;;); });";
  const file = join(repo, "server.mjs");
  writeFileSync(
    file,
    readFileSync(file, "utf8").replace("</html>", `<script>${hangs}</script></html>`),
  );
  const typed = prove("hangs", 'type "label:New item" Milk\n');
  expect(typed.status).toBe(1);
  expect(typed.proof().steps[0]).toMatchObject({
    ok: false,
    answer: expect.stringContaining("may hang"),
  });
  // The tool as it is, with less time in all.
  const tool = join(dir, "short.mjs");
  const from = (name: string) => JSON.stringify(join(toolDir(dir), name));
  writeFileSync(
    tool,
    `import { prove } from ${from("proof.ts")};
import { openWeb } from ${from("web.ts")};
const root = ${JSON.stringify(repo)};
const open = (_, to) => openWeb(root, to);
await prove({ root, onOld: () => [], open, mostMs: 6000 }, process.argv.slice(2));`,
  );
  const never = prove("never", "export default () => new Promise(() => {});", {
    ends: ".mjs",
    tool,
  });
  expect(never.status).toBe(1);
  expect(never.proof().steps[0]).toMatchObject({
    ok: false,
    answer: expect.stringContaining("may hang"),
  });
});

test("shows nothing by what the engine had to close at its time", async () => {
  const [desk, asks] = ["desk", "asks"].map((name) => join(dir, name)) as [string, string];
  mkdirSync(asks);
  writeFileSync(join(dir, "slow.txt"), ADD);
  const asking = spawn(process.execPath, [toolProgram(dir), "slow", join(dir, "slow.txt")], {
    ...{
      cwd: repo,
      env: { ...env, EVIDENCE: join(dir, "kept"), PROVE_DESK: desk, PROVE_ASKS: asks },
    },
  });
  const ended = new Promise((done) => asking.once("exit", done));
  const asked = () => readdirSync(asks).find((name) => name.endsWith(".json"));
  await expect.poll(asked).toBeTruthy();
  const name = asked() ?? "";
  // As the engine leaves it: what the app had made by then, and that it was closed.
  mkdirSync(join(desk, name.replace(".json", "")), { recursive: true });
  writeFileSync(join(desk, "part"), JSON.stringify({ status: 1, said: "too long", late: true }));
  renameSync(join(desk, "part"), join(desk, name));
  expect(await ended).toBe(126);
});

/** A fresh agent's check: the item typed in is on the list, with a picture. */
const CHECK = `import { spawnSync } from "node:child_process";
import { cpSync, writeFileSync } from "node:fs";
const [, , version, id] = process.argv;
const name = id.toLowerCase();
const steps = ['type "label:New item" Milk', "click button:Add", "see css:li Milk", "shot milk"];
writeFileSync("steps.txt", steps.join("\\n"));
const words = [process.env.PROVE_TOOL, "--dir", version, name, "steps.txt"];
const env = { ...process.env, SANDBOX_RUNTIME: "1" }; // which Claude Code's own sandbox says
const ran = spawnSync("node", words, { encoding: "utf8", env });
console.log(ran.stdout, ran.stderr);
if (ran.status === 0) cpSync(process.env.EVIDENCE + "/" + name + "/milk.png", process.env.PICTURES + "/milk.png");
process.exit(ran.status ?? 1);
`;

/** A fresh agent's review of a change that adds the sample app, by that check. */
async function reviewed() {
  const plan = {
    checks: PLAN.checks.map((one) => ({ ...one, file: "adds.mjs" })),
    files: [{ name: "adds.mjs", text: CHECK }],
  };
  const file = (name: string) => readFileSync(join(repo, name), "utf8");
  const files = { "package.json": file("package.json"), "server.mjs": file("server.mjs") };
  const acts = [...both("K1", "adds.mjs"), ...both("K2", "adds.mjs")];
  const world = await checkWorld(script({ plan, acts }), { files, env });
  return { result: await world.review(), told: world.calls().map(({ args }) => args.join(" ")) };
}

test("a fresh agent opens the app of either version itself, and passes what it saw there", async () => {
  test.setTimeout(120_000);
  const { result, told } = await reviewed();
  expect(result.criteria.map(({ status }) => status)).toEqual(["met", "met"]);
  expect(result.verdict).toBe("ship");
  expect(told[0]).not.toContain("PROVE_TOOL"); // the old version has no app, which says nothing of the change
  expect(told[1]).toContain('node "$PROVE_TOOL" --dir');
});

test("with no browser, it blames no change for that and passes none", async () => {
  delete env.PROVE_BROWSER;
  // On a Mac the engine gets one itself: here it can keep none, as on a full disk.
  writeFileSync(join(dir, "file"), "");
  env.ISTACK_DB = join(dir, "file/conductor.db");
  const { result } = await reviewed();
  for (const { status, why } of result.criteria)
    expect([status, why]).toEqual(["unproven", expect.stringContaining("shows nothing")]);
  expect(result.verdict).not.toBe("ship");
  expect(result.findings).toEqual([]);
});
