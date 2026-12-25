// What a shell of one repo's agent may not read of another's work (engine/src/kept-places.ts), beside the
// builder's own (two-repos-refused, two-repos-marker): a rough version's and a checking agent's. The folders are
// shut whole, so none is named by its repo, and the agent's own places in them stay open.
import { mkdir, mkdtemp, readFile, realpath, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { checkWorld, GREETS, script } from "../../test-support/check-world.ts";
import { fakePrGh, prWorld } from "../../test-support/github-pr-fake.ts";
import { originWithPr, PR_ROWS } from "../../test-support/review-fixtures.ts";
import { type RoughWorld, roughWorld } from "../../test-support/rough-world.ts";
import { REGISTRY } from "../../test-support/worker-fake.ts";
import { claudeTemp, letIn } from "../src/conductor/claude-worker.ts";
import { othersPlaces, othersTemps } from "../src/kept-places.ts";
import { readRepo } from "../src/registry.ts";
import { readRepos } from "../src/repos.ts";
import { runReview } from "../src/review/port.ts";
import { main } from "../src/review/review-cli.ts";
import { reviewers } from "../src/review/reviewers.ts";

const option = (args: string[] = [], name: string) => args[args.indexOf(name) + 1] ?? "";
const reads = (args: string[] = []) => {
  const { denyRead, allowRead } = JSON.parse(option(args, "--settings")).sandbox.filesystem;
  return { denyRead, allowRead } as { denyRead: string[]; allowRead: string[] };
};
const TEMPS = await Promise.all([tmpdir(), "/tmp"].map((one) => realpath(one)));

let x: RoughWorld | undefined;
afterEach(async () => {
  vi.unstubAllEnvs();
  await x?.close();
  x = undefined;
});

it("a rough version's shell can't read other work's temp folders once there is another repo", async () => {
  x = await roughWorld([{}, {}]);
  await x.ask();
  await x.look();
  await writeFile(x.file("settings"), "repo.octo/second=on\n");
  await x.ask("--build", "Another");
  await x.look();
  const [before, after] = await x.claude.calls();
  for (const temp of TEMPS) expect(reads(before?.args).denyRead).not.toContain(temp);
  expect(reads(after?.args).denyRead).toEqual(expect.arrayContaining(TEMPS));
  const session = option(after?.args, "--session-id");
  const own = [after?.cwd, option(after?.args, "--add-dir"), claudeTemp(session)];
  expect(reads(after?.args).allowRead).toEqual(expect.arrayContaining(own));
  expect(option(after?.args, "--settings")).not.toMatch(/octo/);
});

it("nor can a checking agent's, whose own two copies stay open to it", {
  timeout: 60_000,
}, async () => {
  const w = await checkWorld(script());
  const settings = join(w.root, "settings");
  await writeFile(settings, "repo.octo/second=on\n");
  const [checker] = reviewers({
    ...{
      command: join(w.root, "bin", "claude"),
      env: process.env,
      checksDir: w.checksDir,
      engineFiles: [],
    },
    shut: () => othersTemps(() => readRepos(settings, "octo/demo")),
  });
  if (!checker) throw new Error("no checker");
  await runReview(checker, w.input);
  const { args, cwd = "" } = w.calls().at(-1) ?? {};
  expect(reads(args).denyRead).toEqual(expect.arrayContaining(TEMPS));
  const session = option(args, "--session-id");
  // Its copies, and with `--add-dir` where it hands in and what it is given to read.
  const [, after = ""] = (args ?? []).join("\n").split("--add-dir\n");
  const added = after.split("\n--")[0]?.split("\n") ?? [];
  expect(added).toEqual([expect.stringMatching(/\.out$/), expect.stringMatching(/\.given$/)]);
  const own = [cwd, claudeTemp(session), ...added];
  expect(reads(args).allowRead).toEqual(expect.arrayContaining(own));
});

it("nor can one that `pnpm review` starts by hand", { timeout: 60_000 }, async () => {
  const w = await checkWorld(script());
  const file = (name: string) => join(w.root, name);
  const origin = await originWithPr(await mkdtemp(file("again-")), { "greet.mjs": GREETS });
  const pr = prWorld(await readRepo(REGISTRY), origin.head);
  pr.pr.body = PR_ROWS;
  const env = { ISTACK_REMOTE_URL: origin.url, ISTACK_SETTINGS: file("settings") };
  const more = { ISTACK_DB: file("conductor.db"), ISTACK_LEDGER: file("ledger.jsonl") };
  const PATH = `${file("bin")}:${process.env.PATH}`;
  for (const [name, value] of Object.entries({ ...env, ...more, PATH })) vi.stubEnv(name, value);
  await writeFile(file("settings"), "repo.octo/second=on\n");
  await main(["--pr", "7", "--adapter", "fresh-agent"], fakePrGh(pr));
  const { args } = w.calls().at(-1) ?? {};
  expect(reads(args).denyRead).toEqual(expect.arrayContaining(TEMPS));
});

it("a temp folder that is a link is shut where it leads, as nothing gets through a shut link to its own folder", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "istack-shut-")));
  await mkdir(join(root, "really"));
  await symlink(join(root, "really"), join(root, "link"));
  const settings = join(root, "settings");
  await writeFile(settings, "repo.octo/second=on\n");
  vi.stubEnv("TMPDIR", join(root, "link"));
  const shut = await othersTemps(() => readRepos(settings, "octo/demo"));
  expect(shut).toContain(join(root, "really"));
  for (const one of shut) expect(await realpath(one)).toBe(one);
});

it("a Mac's git still finds out which git it is, or each call takes a second and prints errors", () => {
  const none = { allowWrite: [], denyWrite: [], allowRead: [], denyRead: [] };
  const { allowRead } = letIn(none, TEMPS, ["/own"]);
  const kept = process.platform === "darwin" ? [join(tmpdir(), "xcrun_db")] : [];
  expect(allowRead).toEqual(["/own", ...kept]);
  expect(letIn(none, [], ["/own"])).toBe(none);
});

it("a file Finder left where the runs are kept isn't taken for another repo", async () => {
  const root = await mkdtemp(join(tmpdir(), "istack-shut-"));
  const at = (kind: string, repo: string) => join(root, kind, repo);
  for (const kind of ["work", "runs"]) {
    await mkdir(at(kind, "octo/demo"), { recursive: true });
    for (const dir of ["", "octo"]) await writeFile(join(at(kind, dir), ".DS_Store"), "");
  }
  const run = {
    ...{ repo: "octo/demo", worktree: at("work", "octo/demo/issue-7-1") },
    log: at("runs", "octo/demo/issue-7-1.log"),
  };
  const shut = () => othersPlaces(run, join(root, "settings"), { own: "octo/demo", others: [] });
  expect(await shut()).toEqual([]);
  await mkdir(at("work", "octo/second"));
  expect(await shut()).toEqual(expect.arrayContaining([join(root, "work"), join(root, "runs")]));
});

it("the engine tells every checking agent what it keeps, and shuts those folders", async () => {
  const main = await readFile(join(import.meta.dirname, "../src/main.ts"), "utf8");
  const [, given = ""] = /reviewers\(\{([\s\S]*?)\n {2}\}\);/.exec(main) ?? [];
  expect(given).toMatch(/^\s+engineFiles,\s+shut: \(\) => othersTemps\(repos\),/);
  expect(main).toContain("engineFiles = everyPlace({ ticketsFile, settingsFile, ledgerFile });");
});
