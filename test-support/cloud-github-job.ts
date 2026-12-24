// One run on the pretend GitHub (cloud-github.ts), in a process of its own: it waits for a machine, runs
// the real job, passes on a cancel as GitHub does, and hands back what the job sealed.
// cloud-github-job.ts <the hub, as JSON> <the run's id>.
import { spawn } from "node:child_process";
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  busyFile,
  type CloudHub,
  cancelFile,
  type HubRun,
  hubRuns,
  isListed,
  keyFile,
  logFile,
  sealedFile,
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
  // Short: the agent's temp folder is in here.
  const dir = mkdtempSync(join(hub.dir, "m-"));
  const [home, out] = [join(dir, "home"), join(dir, "out")];
  mkdirSync(home);
  writeFileSync(join(dir, "event.json"), JSON.stringify({ inputs: run.inputs }));
  await new Promise<void>((resolve) => api.listen(0, "127.0.0.1", resolve));
  const { port } = api.address() as AddressInfo;
  const script = join(import.meta.dirname, "..", "engine", "src", "conductor", "cloud-job.ts");
  const log = openSync(logFile(hub, id), "w");
  const job = spawn(process.execPath, [script, hub.agent], {
    stdio: ["ignore", log, log],
    env: {
      ...{ PATH: process.env.PATH, GITHUB_EVENT_PATH: join(dir, "event.json") },
      ...{ GITHUB_RUN_ID: idText, GITHUB_RUN_ATTEMPT: "1", CLOUD_JOB_SAVE_MS: "200" },
      ...{ CLOUD_JOB_HOME: home, CLOUD_JOB_OUT: out, CLOUD_JOB_REPO: hub.origin },
      ...{ CLOUD_JOB_PARCELS: `http://127.0.0.1:${port}/blobs`, CLOUD_JOB_TOKEN: TOKEN },
      ...{ CLOUD_JOB_RUNS: `http://127.0.0.1:${port}/runs`, CLOUD_JOB_LOOK_MS: "20" },
      CLOUD_JOB_KEY: readFileSync(keyFile(hub), "utf8"),
    },
  });
  closeSync(log);
  const over = new Promise<number | null>((resolve) => job.once("close", resolve));
  const watch = setInterval(() => {
    if (!cancelled()) return;
    clearInterval(watch);
    job.kill("SIGINT");
  }, 50);
  const code = await over;
  clearInterval(watch);
  api.close();
  const sealed = join(out, "cloud-run-1.sealed");
  if (existsSync(sealed)) copyFileSync(sealed, sealedFile(hub, id));
  rmSync(dir, { recursive: true, force: true });
  end(cancelled() ? "cancelled" : code === 0 ? "success" : "failure");
}

while (existsSync(busyFile(hub)) && !cancelled()) await sleep(50);
if (cancelled()) end("cancelled");
else {
  writeRun(hub, { ...run, status: "in_progress" });
  await work();
}
