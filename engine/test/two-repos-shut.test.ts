// What a shell of one repo's agent may not read of another's work (engine/src/kept-places.ts), beside the
// builder's own (two-repos-refused, two-repos-marker): a rough version's and a checking agent's. The folders are
// shut whole, so none is named by its repo, and the agent's own places in them stay open.
import { readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { checkWorld, script } from "../../test-support/check-world.ts";
import { type RoughWorld, roughWorld } from "../../test-support/rough-world.ts";
import { claudeTemp } from "../src/conductor/claude-worker.ts";
import { othersTemps } from "../src/kept-places.ts";
import { readRepos } from "../src/repos.ts";
import { runReview } from "../src/review/port.ts";
import { reviewers } from "../src/review/reviewers.ts";

const option = (args: string[] = [], name: string) => args[args.indexOf(name) + 1] ?? "";
const reads = (args: string[] = []) => {
  const { denyRead, allowRead } = JSON.parse(option(args, "--settings")).sandbox.filesystem;
  return { denyRead, allowRead } as { denyRead: string[]; allowRead: string[] };
};
const TEMPS = [tmpdir(), "/tmp", "/private/tmp"];

let x: RoughWorld | undefined;
afterEach(async () => {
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
  expect(reads(args).allowRead).toEqual(expect.arrayContaining([cwd, claudeTemp(session)]));
});

it("the engine tells every checking agent what it keeps, and shuts those folders", async () => {
  const main = await readFile(join(import.meta.dirname, "../src/main.ts"), "utf8");
  const [, given = ""] = /reviewers\(\{([\s\S]*?)\n {2}\}\);/.exec(main) ?? [];
  expect(given).toMatch(/^\s+engineFiles,\s+shut: \(\) => othersTemps\(repos\),/);
  expect(main).toContain("engineFiles = everyPlace({ ticketsFile, settingsFile, ledgerFile });");
});
