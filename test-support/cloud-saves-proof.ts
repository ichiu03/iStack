// Proves, on GitHub's machine (the `sends-saves` job of .github/workflows/cloud-run.yml), that what a cloud run
// has done reaches GitHub while its agent still works, and that the agent can't get at how: the real job
// script (cloud-job.ts), beside the real step that sends its saves (.github/actions/send-saves), read back with
// the engine's own code. The agent is a made-up one (cloud-saves-agent.ts), and there is nothing to steal but the
// upload token, of which this prints nothing. Its last line's time is when the agent ended, for the job to say how
// soon it is over.
//
//   /opt/istack/bin/node test-support/cloud-saves-proof.ts <commit> <where the saves go> <file for that time> <attempt>
import { execFile, execFileSync, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import type { CloudRequest } from "../engine/src/conductor/cloud-result.ts";
import { readResult } from "../engine/src/conductor/cloud-result.ts";
import { readSent, type Sent } from "../engine/src/conductor/cloud-run.ts";
import { newKeys, open } from "../engine/src/conductor/cloud-seal.ts";
import type { Gh } from "../engine/src/gh.ts";
import { asAgent, check, endProof, HOME } from "./cloud-job-world.ts";

const [base = "", out = "", overAt = "", GITHUB_RUN_ATTEMPT = ""] = process.argv.slice(2);
const { GITHUB_REPOSITORY: repo = "", GITHUB_RUN_ID } = process.env;
const [id, attempt] = [Number(GITHUB_RUN_ID), Number(GITHUB_RUN_ATTEMPT)];
const agent = join(import.meta.dirname, "cloud-saves-agent.ts");

const { publicKey, privateKey } = newKeys();
const request: CloudRequest = {
  ...{ request_id: randomUUID(), public_key: publicKey, base, branch: "istack/0/saves/1" },
  ...{ model: "claude-sonnet-4-5", effort: "low", usd: "1", brief: "Hand in two parts." },
};
const dir = await mkdtemp(join(tmpdir(), "cloud-saves-proof-"));
await writeFile(join(dir, "event.json"), JSON.stringify({ inputs: request }));
const job = join(import.meta.dirname, "..", "engine", "src", "conductor", "cloud-job.ts");
const child = spawn(process.execPath, [job, agent], {
  stdio: ["ignore", "inherit", "inherit"],
  env: {
    ...{ CLOUD_JOB_USER: "agent", CLOUD_JOB_HOME: HOME, CLOUD_JOB_OUT: out },
    CLOUD_JOB_REPO: `https://github.com/${repo}`,
    ...{ GITHUB_EVENT_PATH: join(dir, "event.json"), GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT },
  },
});
const ended = new Promise((resolve) => child.once("close", resolve));

const gh: Gh = async (args) =>
  (await promisify(execFile)("gh", args, { maxBuffer: 1 << 28 })).stdout;
const run = { id, request, privateKey };
const sent: Sent = { read: new Set() };

/** Waits for a save in which the agent has handed in part `n`; undefined when none comes in 10 minutes. */
async function until(n: number) {
  for (const end = Date.now() + 10 * 60_000; Date.now() < end && child.exitCode === null; ) {
    await readSent(gh, repo, run, attempt, sent).catch(() => {}); // as when a newer one took its place
    if (sent.newest?.steady?.includes(n)) return sent.newest;
    await sleep(2_000);
  }
}

const first = await until(1);
check("the agent's first part is on GitHub while it works", child.exitCode === null && first);
check("with its commit", first && first.tip !== base);
check("and what it hasn't committed", first && first.rest !== first.tip, first?.restProblem);

/** The token itself, which this user can read, to look for its hash. */
const sender = readdirSync("/proc").find((pid) => {
  try {
    return readFileSync(`/proc/${pid}/cmdline`, "latin1").includes("cloud-send.ts");
  } catch {
    return false;
  }
});
const vars = readFileSync(`/proc/${sender}/environ`, "latin1").split("\0");
const token = vars.find((one) => one.startsWith("ACTIONS_RUNTIME_TOKEN="))?.split("=")[1] ?? "";
const its = createHash("sha256").update(token).digest("hex");
const own = JSON.parse(execFileSync(process.execPath, [agent, "hunt"], { encoding: "utf8" }));
check("the search finds the upload token for the user that has it", token && own.found[its]);

asAgent(["/usr/bin/touch", join(HOME, "go-1")]);
const second = await until(2);
check("the next part comes in a newer save", (second?.save ?? 0) > (first?.save ?? 0));
asAgent(["/usr/bin/touch", join(HOME, "go-2")]);
const code = await ended;
writeFileSync(overAt, `${Math.floor(Date.now() / 1000)}`);

const sealed = readFileSync(join(out, `cloud-run-${attempt}.sealed`), "utf8");
const last = { run: id, attempt, request: request.request_id };
const result = readResult(open(sealed, privateKey, last), request);
check("the job ended well", code === 0 && result.finished && result.exit === 0, result.problem);
check("its last file is newer than all it sent", (result.save ?? 0) > (second?.save ?? 0));
const said = result.conversation.split("\n").find((line) => line.startsWith('{"type":"hunt"'));
const theirs = JSON.parse(said ?? "{}");
const { processes, memories, files } = theirs;
const looked = `${processes} processes, ${memories} memories, ${files} files`;
check("the agent looked everywhere it could", processes > 1 && files > 1, looked);
check(
  "the agent's user can't find the upload token",
  theirs.found && !theirs.found[its],
  Object.values(theirs.found ?? {}),
);
check("nor change what is sent, or stop it", theirs.can?.length === 0, theirs.can);
endProof({ result, results: [], base });
