// One run on the pretend GitHub (cloud-github.ts), in a process of its own: it waits for a machine, runs
// the real job, passes on a cancel as GitHub does, and hands back what the job sealed. Its machine's folder
// is named by the run (`m-<id>`), so an agent can tell which it is in, and goes once nothing works in it.
// cloud-github-job.ts <the hub, as JSON> <the run's id>.
import { type ChildProcess, spawn } from "node:child_process";
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { descendants, signal } from "../engine/src/conductor/claude-adapter.ts";
import {
  busyFile,
  type CloudHub,
  cancelFile,
  goneFile,
  type HubRun,
  hubRuns,
  isListed,
  keyFile,
  killFile,
  logFile,
  loginFile,
  noLastFile,
  sealedFile,
  sendsFile,
  uploadsDir,
  writeRun,
} from "./cloud-github.ts";

const TOKEN = "the-jobs-own-token";
const [hubText = "", idText = ""] = process.argv.slice(2);
const hub = JSON.parse(hubText) as CloudHub;
const id = Number(idText);
const run = hubRuns(hub).find((one) => one.id === id) as HubRun;
const cancelled = () => existsSync(cancelFile(hub, id));
const end = (conclusion: string) => writeRun(hub, { ...run, status: "completed", conclusion });

/** GitHub's git blobs and the workflow's runs, for whoever has the job's token. */
const api = createServer((req, res) => {
  const name = (req.url ?? "").split("/").at(-1) ?? "";
  const file = join(hub.dir, "blobs", name);
  const ok = req.headers.authorization === `Bearer ${TOKEN}`;
  if (ok && name === "runs") {
    res.end(JSON.stringify({ workflow_runs: hubRuns(hub).filter(isListed(hub)) }));
  } else {
    const there = ok && existsSync(file);
    res.writeHead(there ? 200 : 404).end(there ? readFileSync(file) : "{}");
  }
});

async function work(): Promise<void> {
  const dir = join(hub.dir, `m-${id}`); // short: the agent's temp folder is in here
  mkdirSync(dir);
  const [home, out] = [join(dir, "home"), join(dir, "out")];
  mkdirSync(home);
  writeFileSync(join(dir, "event.json"), JSON.stringify({ inputs: run.inputs }));
  await new Promise<void>((resolve) => api.listen(0, "127.0.0.1", resolve));
  const { port } = api.address() as AddressInfo;
  const script = join(import.meta.dirname, "..", "engine", "src", "conductor", "cloud-job.ts");
  const log = openSync(logFile(hub, id), "w");
  const job = spawn(process.execPath, [script, hub.agent], {
    stdio: ["ignore", log, log],
    detached: true, // at the head of a group of its own, to know when all of it has gone
    env: {
      ...{ PATH: process.env.PATH, GITHUB_EVENT_PATH: join(dir, "event.json") },
      ...{ GITHUB_RUN_ID: idText, GITHUB_RUN_ATTEMPT: "1", CLOUD_JOB_SAVE_MS: "200" },
      ...{ CLOUD_JOB_HOME: home, CLOUD_JOB_OUT: out, CLOUD_JOB_REPO: hub.origin },
      ...{ CLOUD_JOB_PARCELS: `http://127.0.0.1:${port}/blobs`, CLOUD_JOB_TOKEN: TOKEN },
      ...{ CLOUD_JOB_RUNS: `http://127.0.0.1:${port}/runs`, CLOUD_JOB_LOOK_MS: "20" },
      CLOUD_JOB_KEY: readFileSync(keyFile(hub), "utf8"),
      CLAUDE_CODE_OAUTH_TOKEN: existsSync(loginFile(hub))
        ? readFileSync(loginFile(hub), "utf8")
        : "made-up",
    },
  });
  closeSync(log);
  const over = new Promise<number | null>((resolve) => job.once("close", resolve));
  const watch = setInterval(() => {
    if (!cancelled()) return;
    clearInterval(watch);
    job.kill("SIGINT");
  }, 50);
  const sender = existsSync(sendsFile(hub)) ? send(dir, out) : undefined;
  const machine = mayDie([job, sender]);
  const code = await over;
  clearInterval(watch);
  const lost = machine.isLost();
  api.close();
  await cancel(sender);
  const sealed = join(out, "cloud-run-1.sealed");
  const hands = !lost && !existsSync(noLastFile(hub)) && existsSync(sealed);
  if (hands) copyFileSync(sealed, sealedFile(hub, id));
  // Said first: whatever becomes of the machine, GitHub has the run's end.
  end(cancelled() || lost ? "cancelled" : code === 0 ? "success" : "failure");
  while (isGoing(job.pid as number)) await sleep(20);
  rmSync(dir, { recursive: true, force: true });
}

/** Kills these with all they started once the machine is to go. */
function mayDie(own: (ChildProcess | undefined)[]) {
  let lost = false;
  const timer = setInterval(async () => {
    if (lost || !existsSync(killFile(hub, id))) return;
    lost = true;
    const pids = own.flatMap((one) => one?.pid ?? []);
    signal([...pids, ...(await Promise.all(pids.map(descendants))).flat()], "SIGKILL");
  }, 20);
  return {
    isLost() {
      clearInterval(timer);
      return lost;
    },
  };
}

/** The workflow's `cancel` step. */
async function cancel(sender: ChildProcess | undefined): Promise<void> {
  if (!sender || sender.exitCode !== null || sender.signalCode !== null) return;
  const ended = new Promise((resolve) => sender.once("close", resolve));
  sender.kill("SIGINT");
  await ended;
}

/** The step that sends the work on the way, as GitHub runs it: with the upload's token, beside the job. */
function send(dir: string, out: string) {
  const uploads = uploadsDir(hub, id);
  mkdirSync(uploads);
  const program = join(dir, "_actions", "pretend", "dist", "upload");
  mkdirSync(program, { recursive: true });
  const upload = JSON.stringify(join(import.meta.dirname, "pretend-upload.ts"));
  writeFileSync(join(program, "index.js"), `import(${upload});\n`);
  const seconds = Object.entries(JSON.parse(readFileSync(sendsFile(hub), "utf8")));
  const script = join(import.meta.dirname, "..", "engine", "src", "conductor", "cloud-send.ts");
  return spawn(process.execPath, [script], {
    stdio: "ignore",
    env: {
      ...{ PATH: process.env.PATH, INPUT_ATTEMPT: "1", RUNNER_WORKSPACE: join(dir, "repo") },
      ...{ INPUT_FOLDER: out, INPUT_UPLOADER: "pretend", ACTIONS_RUNTIME_TOKEN: "for-uploads" },
      ...Object.fromEntries(seconds.map(([name, s]) => [`INPUT_${name.toUpperCase()}`, `${s}`])),
      PRETEND_UPLOADS: uploads,
    },
  });
}

/** Whether anything of a process group still runs. */
function isGoing(group: number): boolean {
  try {
    process.kill(-group, 0);
    return true;
  } catch {
    return false;
  }
}

process.on("exit", () => writeFileSync(goneFile(hub, id), ""));

while (existsSync(busyFile(hub)) && !cancelled()) await sleep(50);
if (cancelled()) end("cancelled");
else {
  writeRun(hub, { ...run, status: "in_progress" });
  await work();
}
