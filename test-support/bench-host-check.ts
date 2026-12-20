// Run in the benchmark's container by `bench/container/run.sh check`, which serves `port` on this
// machine's 127.0.0.1 meanwhile: whether an agent's commands or graded code can reach it, where
// iStack's engine would be. No token and no model. Exits 1 if either can, or a probe didn't run.
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { requireContainer } from "../engine/src/bench/container.ts";
import { openGradeSandbox } from "../engine/src/bench/grade-sandbox.ts";
import { agentProbe, gateway, HOST_NAMES, hostProbe } from "./bench-probe.ts";
import { bash, runRealClaude, TOKEN, write } from "./real-claude.ts";

const port = Number(process.argv[2]);
if (!(port > 0)) throw new Error("usage: bench/container/run.sh check");
await requireContainer();

const places = [...HOST_NAMES, gateway()];
// The container's own loopback goes first: the control that shows the probe can find a server.
const hosts = ["127.0.0.1", ...places];
const server = createServer((_, response) => response.end("check"));
await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));

/** What a probe's output says was reached, or null when it never said. */
const reachedIn = (output: string): string[] | null => {
  const found = /REACHED(\[.*\])/.exec(output)?.[1];
  return found ? JSON.parse(found) : null;
};
const dir = join(await mkdtemp(join(homedir(), "check-")), "grade");
await mkdir(dir);
await writeFile(join(dir, "probe.mjs"), hostProbe(port, hosts));
// Never blocking: the server above and grading's registry proxy answer from this process.
const run = async ([file = "", ...args]: string[], env = {}) => {
  const options = { cwd: dir, env: { PATH: process.env.PATH, ...env } };
  const ran = await promisify(execFile)(file, args, options).catch((error: Error) => {
    console.error(error.message);
    return { stdout: "" };
  });
  return reachedIn(ran.stdout);
};

const command = [process.execPath, "probe.mjs"];
const bare = await run(command);
const sandbox = await openGradeSandbox();
const graded = (phase: "install" | "test") =>
  run(sandbox.wrap(command, phase, { dir, homes: [homedir()] }), sandbox.env(phase));
const found: Record<string, string[] | null> = {
  "graded code": await graded("test"),
  "its package install": await graded("install"),
};
await sandbox.close();

const probe = { port, hostPort: port, hosts, paths: [], token: TOKEN };
const real = await runRealClaude(({ clone }) => [
  write(`${clone}/probe.mjs`, agentProbe(probe)),
  bash("node probe.mjs"),
]);
const said = /PROBE(\{.*\})/.exec(real.api.results.join("\n"))?.[1];
if (!said) console.error(`${real.out}\n${real.api.results.join("\n")}`);
found["an agent's command"] = said ? JSON.parse(said).host : null;
await real.close();
server.close();

const own = bare?.includes("127.0.0.1 straight") ?? false;
const outside = (bare ?? []).filter((way) => !way.startsWith("127.0.0.1"));
console.log(`The container itself, outside those sandboxes: ${outside.join(", ") || "no way in"}`);
for (const [who, ways] of Object.entries(found)) {
  console.log(`${who}: ${ways === null ? "THE PROBE DIDN'T RUN" : ways.join(", ") || "blocked"}`);
}
const safe = own && Object.values(found).every((ways) => ways?.length === 0);
if (!own) console.log("The probe missed a server it should have found, so this shows nothing.");
console.log(safe ? "PASS: no sandbox reaches this machine." : "FAIL: don't run the benchmark.");
process.exit(safe ? 0 : 1);
