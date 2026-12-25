// GitHub's machines, pretended: the `gh api` calls a cloud run makes (cloud-run.ts, cloud-parcel.ts),
// answered from a folder, so any process can ask, a second engine too. A run it is asked for really
// happens: the real job (cloud-job.ts) on a local repo, with the agent the test gives, in a process of
// its own (cloud-github-job.ts), as GitHub's outlives an engine. Nothing here touches the network.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { Gh } from "../engine/src/gh.ts";

const root = join(import.meta.dirname, "..");
const WORKFLOW = join(root, ".github", "workflows", "cloud-run.yml");

/** Where the pretend GitHub keeps all of it. */
export interface CloudHub {
  /** A folder of its own, which must be there. */
  dir: string;
  /** The repo the job clones. */
  origin: string;
  /** The agent's program. */
  agent: string;
}

export interface HubRun {
  id: number;
  display_title: string;
  status: "queued" | "in_progress" | "completed";
  conclusion: string | null;
  inputs: Record<string, string>;
}

const runFile = ({ dir }: CloudHub, id: number) => join(dir, `run-${id}.json`);
/** What the run hands back, once it has. */
export const sealedFile = ({ dir }: CloudHub, id: number) => join(dir, `run-${id}.sealed`);
export const cancelFile = ({ dir }: CloudHub, id: number) => join(dir, `run-${id}.cancel`);
/** There once nothing of the run is left: its process, its machine's folder. */
export const goneFile = ({ dir }: CloudHub, id: number) => join(dir, `run-${id}.gone`);
/** All GitHub shows anyone of a run: its log. */
export const logFile = ({ dir }: CloudHub, id: number) => join(dir, `run-${id}.log`);
/** The private half of the job's key, a secret of its environment. */
export const keyFile = ({ dir }: CloudHub) => join(dir, "key");
/** Its other secret, the Claude login; a made-up one stands in while there is no such file. */
export const loginFile = ({ dir }: CloudHub) => join(dir, "login");
/** While it is there, the repo's workflow is as it is in this one: the real job isn't switched on. */
export const offFile = ({ dir }: CloudHub) => join(dir, "job-off");
/** While it is there, GitHub's answers to a start and a stop are lost; it started what it was asked. */
export const deafFile = ({ dir }: CloudHub) => join(dir, "deaf");
/**
 * While it is there, a run's machine sends what is saved as it goes (cloud-send.ts), as often as it says
 * ({ every, soon } in seconds). Without it a run is one of a job from before that.
 */
export const sendsFile = ({ dir }: CloudHub) => join(dir, "sends.json");
/** What the run has sent so far: `<artifact's id>-<its name>` each. */
export const uploadsDir = ({ dir }: CloudHub, id: number) => join(dir, `uploads-${id}`);
/** The id of the newest upload an engine was handed, "" for none yet. An id is the time it was whole. */
export function lastRead({ dir }: CloudHub): string {
  const file = join(dir, "last-read");
  return existsSync(file) ? readFileSync(file, "utf8") : "";
}
/** Once it is there, the run's machine is gone at once, with all on it, and hands nothing back. */
export const killFile = ({ dir }: CloudHub, id: number) => join(dir, `run-${id}.kill`);
/** While it is there, the upload of a run's last file fails. */
export const noLastFile = ({ dir }: CloudHub) => join(dir, "no-last");
/** While it is there, no run gets a machine. */
export const busyFile = ({ dir }: CloudHub) => join(dir, "busy");

export function writeRun(hub: CloudHub, run: HubRun): void {
  const file = runFile(hub, run.id);
  writeFileSync(`${file}.new`, JSON.stringify(run));
  renameSync(`${file}.new`, file); // never half-written to a reader
}

/** Runs GitHub has started and doesn't list yet: their ids, on a line each. */
export const unlistedFile = ({ dir }: CloudHub) => join(dir, "unlisted");
export const isListed = (hub: CloudHub) => {
  const file = unlistedFile(hub);
  const hidden = existsSync(file) ? readFileSync(file, "utf8").split("\n") : [];
  return ({ id }: HubRun) => !hidden.includes(String(id));
};

/** Every run asked for, the newest first, as GitHub lists them. */
export function hubRuns(hub: CloudHub): HubRun[] {
  return readdirSync(hub.dir)
    .filter((name) => /^run-\d+\.json$/.test(name))
    .map((name) => JSON.parse(readFileSync(join(hub.dir, name), "utf8")) as HubRun)
    .toSorted((a, b) => b.id - a.id);
}

/** Stops every run, one GitHub doesn't list too, and waits until nothing of any is left. */
export async function endRuns(hub: CloudHub): Promise<void> {
  const runs = hubRuns(hub);
  for (const { id, status } of runs) {
    if (status !== "completed") writeFileSync(cancelFile(hub, id), "");
  }
  while (runs.some(({ id }) => !existsSync(goneFile(hub, id)))) await sleep(20);
}

const refused = (status: string) =>
  Object.assign(new Error(`Command failed: gh api\ngh: ${status}`), { stderr: `gh: ${status}` });

/** The inputs the real workflow takes: GitHub refuses any other. */
const INPUTS = new Set(
  [...readFileSync(WORKFLOW, "utf8").matchAll(/^ {6}(\w+):$/gm)].map(([, name]) => name),
);

const fieldsOf = (args: string[]) =>
  args.flatMap((arg, i) => {
    if (!["-f", "-F"].includes(args[i - 1] ?? "")) return [];
    const at = arg.indexOf("=");
    return [[arg.slice(0, at), arg.slice(at + 1)] as [string, string]];
  });

function dispatch(hub: CloudHub, args: string[]): string {
  const fields = fieldsOf(args);
  const inputs = Object.fromEntries(
    fields.flatMap(([name, value]) => {
      const input = /^inputs\[(\w+)\]$/.exec(name)?.[1];
      return input ? [[input, value]] : [];
    }),
  );
  const odd = Object.keys(inputs).some((name) => !INPUTS.has(name));
  if (odd || JSON.stringify(inputs).length > 65_535) throw refused("Unprocessable (HTTP 422)");
  if (Object.fromEntries(fields).ref !== "main") throw refused("No ref found (HTTP 422)");
  const id = 1000 + hubRuns(hub).length + 1;
  const title = `Cloud run ${inputs.request_id}`;
  writeRun(hub, { id, display_title: title, status: "queued", conclusion: null, inputs });
  const job = join(import.meta.dirname, "cloud-github-job.ts");
  const options = { detached: true, stdio: "ignore" } as const;
  spawn(process.execPath, [job, JSON.stringify(hub), String(id)], options).unref();
  return JSON.stringify({ workflow_run_id: id });
}

/** The workflow with the real job's lines no longer a comment, as the user will switch it on. */
export function switchedOn(): string {
  const [before = "", rest = ""] = readFileSync(WORKFLOW, "utf8").split(
    /^ {2}# (?=agent-on-main:$)/m,
  );
  const [job = "", after = ""] = rest.split(/\n\n([\s\S]*)/);
  return `${before}  ${job.replace(/^ {2}# /gm, "  ")}\n\n${after}`;
}

function keepBlob(hub: CloudHub, args: string[]): string {
  const body = readFileSync(args[args.indexOf("--input") + 1] as string, "utf8");
  const bytes = Buffer.from(JSON.parse(body).content, "base64");
  const sha = createHash("sha1").update(bytes).digest("hex");
  mkdirSync(join(hub.dir, "blobs"), { recursive: true });
  writeFileSync(join(hub.dir, "blobs", sha), bytes);
  return `${sha}\n`;
}

/** Each file a run has on GitHub: its artifact's id and name, and where it is here. */
function filesOf(hub: CloudHub, run: number) {
  const dir = uploadsDir(hub, run);
  const sent = (existsSync(dir) ? readdirSync(dir) : []).flatMap((file) => {
    const [, id, name = ""] = /^(\d+)-(.+)$/.exec(file) ?? [];
    return id ? [{ id: Number(id), name, path: join(dir, file) }] : [];
  });
  const last = { id: run, name: "cloud-run-1.sealed", path: sealedFile(hub, run) };
  return [...(existsSync(last.path) ? [last] : []), ...sent];
}

const artifacts = (hub: CloudHub, run: number) => ({
  artifacts: filesOf(hub, run).flatMap(({ id, name, path }) => {
    const { size, mtime } = statSync(path, { throwIfNoEntry: false }) ?? {};
    const more = { expired: false, created_at: mtime?.toISOString() };
    return size === undefined ? [] : [{ id, name, size_in_bytes: size, ...more }];
  }),
});

/** An artifact's own bytes; one that a newer took the place of is gone. */
function download(hub: CloudHub, id: number): string {
  const all = hubRuns(hub).flatMap((run) => filesOf(hub, run.id));
  let bytes: string;
  try {
    bytes = readFileSync(all.find((one) => one.id === id)?.path ?? "", "utf8");
  } catch {
    throw refused("Not Found (HTTP 404)");
  }
  if (id > Number(lastRead(hub))) writeFileSync(join(hub.dir, "last-read"), `${id}`);
  return bytes;
}

const shown = (run: HubRun) => ({
  ...run,
  inputs: undefined,
  path: ".github/workflows/cloud-run.yml",
  run_attempt: 1,
});

/** What GitHub answers of one run, by the rest of its path. */
function aboutRun(hub: CloudHub, id: number, what: string): string {
  const run = hubRuns(hub).find((one) => one.id === id);
  if (!run) throw refused("Not Found (HTTP 404)");
  if (what === "/artifacts") return JSON.stringify(artifacts(hub, id));
  if (what !== "/cancel") return JSON.stringify(shown(run));
  if (existsSync(deafFile(hub))) throw refused("Bad Gateway (HTTP 502)");
  if (run.status === "completed") throw refused("Cannot cancel (HTTP 409)");
  writeFileSync(cancelFile(hub, id), "");
  return "";
}

/** What GitHub answers to a call of `path`, which is under the repo's own. */
function answer(hub: CloudHub, path: string, args: string[]): string {
  if (path.startsWith("contents/")) {
    return existsSync(offFile(hub)) ? readFileSync(WORKFLOW, "utf8") : switchedOn();
  }
  if (path === "git/blobs") return keepBlob(hub, args);
  if (path.endsWith("/dispatches")) {
    const started = dispatch(hub, args);
    if (existsSync(deafFile(hub))) throw refused("Bad Gateway (HTTP 502)");
    return started;
  }
  if (path.endsWith("cloud-run.yml/runs")) {
    return JSON.stringify({ workflow_runs: hubRuns(hub).filter(isListed(hub)).map(shown) });
  }
  const [, kind, id, what = ""] = /^actions\/(runs|artifacts)\/(\d+)(\/\w+)?$/.exec(path) ?? [];
  if (kind === "artifacts") return download(hub, Number(id));
  return aboutRun(hub, Number(id), what);
}

const OURS =
  /^repos\/[^/]+\/[^/]+\/(actions\/[^?]*|git\/blobs|contents\/\.github\/workflows\/cloud-run\.yml)/;

/** `gh` with those calls answered here, and every other by `rest`. */
export function cloudGithub(hub: CloudHub, rest: Gh): Gh {
  return async (args, signal) => {
    const path = args.map((arg) => OURS.exec(arg)?.[1]).find(Boolean);
    return args[0] === "api" && path ? answer(hub, path, args) : rest(args, signal);
  };
}
