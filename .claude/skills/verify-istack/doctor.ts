// Is this practice window worth driving? Reads only. node doctor.ts <run>
import { accessSync, constants, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { buildId } from "../../../engine/src/api.ts";
import { engineHealth } from "../../../test-support/helpers.ts";
import { tell } from "./control.ts";
import { engineOf, hostRuns, openFiles, ROOT, readRun } from "./run-files.ts";

const run = readRun(process.argv[2]);
const ask = async (...words: string[]) =>
  (await tell(run, words).catch(() => null))?.answer ?? "no answer";
const runnable = (name: string) => {
  try {
    accessSync(join(run.temp, "bin", name), constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

const engine = engineOf(run);
const health = await engineHealth(run.port);
const files = engine ? openFiles(engine) : [];
const own = join(homedir(), ".istack");
const data = await ask("userdata");
const tickets = await ask("count", "card");

const checks: [string, boolean, string][] = [
  ["the run's host is running", hostRuns(run), `pid ${run.host}`],
  ["the window answers and shows tickets", Number(tickets) > 0, `${tickets} on show`],
  ["the window keeps its data in the practice folder", data.startsWith(run.temp), data],
  ["the engine on the port is this run's", !!engine && health?.pid === engine, `pid ${engine}`],
  [
    "the engine has nothing of ~/.istack open",
    !!engine && !files.some((f) => f.startsWith(own)),
    "",
  ],
  [
    "the engine is this checkout's build",
    health?.build === (await buildId(join(ROOT, "dist/engine/src")).catch(() => "none")),
    String(health?.build),
  ],
  ["gh and claude are the pretend ones", runnable("gh") && runnable("claude"), `${run.temp}/bin`],
  ["the evidence folder is there", existsSync(run.evidence), run.evidence],
];
for (const [what, good, seen] of checks) console.log(`${good ? "ok  " : "BAD "} ${what}  ${seen}`);
if (checks.some(([, good]) => !good)) {
  console.error("Don't drive it: clean up and launch again.");
  process.exitCode = 1;
}
