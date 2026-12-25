// Sends what a cloud run has saved to GitHub while its agent still works: the main program of
// .github/actions/send-saves, a step of cloud-run.yml that runs beside the agent's. The sealed file that
// cloud-job.ts writes goes up as an artifact every few minutes, and soon after a small pull request is handed
// in, under two names in turn: an upload takes the old one of its name away first, so the other is whole
// whatever ends this in the middle. One that failed may keep its name for good on GitHub, unseen, and have every
// later one refused (409), so its turn goes on by a name never used before. Which is the newest is told by the
// number inside the seal.
//
// Only an action's own program gets the token to upload with, so it is here alone, never with the agent or
// the script that starts it. The upload itself is the pinned actions/upload-artifact's program, which GitHub
// has fetched already for the job's last step. The log is public: this prints only its own fixed words.
import { type ChildProcess, spawn } from "node:child_process";
import { copyFile, mkdir, readFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { resultName, SEND_SECONDS, savedName, sendNowFile } from "./cloud-names.ts";

const { env } = process;
const need = (name: string) => {
  const value = env[name];
  if (!value) throw new Error(`${name} is missing`);
  return value;
};
const ms = (name: keyof typeof SEND_SECONDS) =>
  Number(env[`INPUT_${name.toUpperCase()}`] || SEND_SECONDS[name]) * 1000;

const folder = need("INPUT_FOLDER");
const attempt = Number(need("INPUT_ATTEMPT"));
/** Where GitHub's runner keeps the actions a job uses: `<owner>/<name>/<commit>` each. */
const program = join(
  ...[
    dirname(need("RUNNER_WORKSPACE")),
    "_actions",
    need("INPUT_UPLOADER"),
    "dist/upload/index.js",
  ],
);
const [everyMs, soonMs, limitMs] = [ms("every"), ms("soon"), ms("limit")];
/** How long an upload going on may still take once the job is over: GitHub kills this 10 s after its stop. */
const LAST_MS = 5_000;

const sealed = join(folder, resultName(attempt));
const sending = join(folder, "sending");

const over = new AbortController();
for (const name of ["SIGINT", "SIGTERM"] as const) process.on(name, () => over.abort());

const say = (what: string) => console.log(what);

/** Kills an upload with all it started, should there still be any. */
function end({ pid }: ChildProcess): void {
  try {
    if (pid) process.kill(-pid, "SIGKILL");
  } catch {
    // it has ended
  }
}

/** Uploads the file as `name`, which is also its artifact's; answers whether that worked, null when it is too late to. */
async function upload(name: string): Promise<boolean | null> {
  const path = join(sending, name);
  await copyFile(sealed, path); // the job puts a newer one in its place at any time
  if (over.signal.aborted) return null;
  const { GITHUB_OUTPUT: _, GITHUB_STATE: __, ...vars } = env;
  const inputs = {
    INPUT_NAME: name,
    INPUT_PATH: path,
    INPUT_ARCHIVE: "false",
    INPUT_OVERWRITE: "true",
    "INPUT_IF-NO-FILES-FOUND": "error",
    "INPUT_RETENTION-DAYS": "14",
    "INPUT_COMPRESSION-LEVEL": "0",
    "INPUT_INCLUDE-HIDDEN-FILES": "false",
  };
  // At the head of a group of its own: the stop is for this process, which gives it a moment more.
  const options = { env: { ...vars, ...inputs }, stdio: "ignore", detached: true } as const;
  const child = spawn(process.execPath, [program], options);
  const late = setTimeout(() => end(child), limitMs);
  let last: NodeJS.Timeout | undefined;
  const stop = () => {
    last = setTimeout(() => end(child), LAST_MS);
  };
  over.signal.addEventListener("abort", stop);
  const code = await new Promise((resolve) =>
    child.once("error", () => resolve(null)).once("close", resolve),
  );
  over.signal.removeEventListener("abort", stop);
  for (const timer of [late, last]) clearTimeout(timer);
  return code === 0;
}

/** Which file is there, by what a rename gives anew; null for none. */
const which = () =>
  stat(sealed).then(
    ({ ino, mtimeMs }) => `${ino} ${mtimeMs}`,
    () => null,
  );
/** The save that has the newest small pull request in it, as the job says. */
const wanted = () => readFile(sendNowFile(folder), "utf8").catch(() => "");

/** What was sent last, and when that began. */
let sent: { file: string | null; now: string; at: number } = {
  ...{ file: null, now: "", at: -Infinity },
};
let turn = 0;
/** The numbers of the two names in use; how many there were; and how many uploads failed since one went well. */
const names: [number, number] = [1, 2];
let used = 2;
let failed = 0;

/** Sends what there is, if it is new and due. */
async function look(): Promise<void> {
  const now = await wanted(); // first: the file read after it is at least as new
  const file = await which();
  const at = performance.now();
  if (file === null || file === sent.file) return;
  if (at - sent.at < (now === sent.now ? everyMs : soonMs)) return;
  const its = turn % 2;
  const went = await upload(savedName(attempt, names[its] as number)).catch(() => false);
  if (went) {
    sent = { file, now, at };
    turn += 1;
    failed = 0;
    say("Sent the work so far.");
  }
  if (went !== false) return;
  // The same turn again: the other name still holds the last that went well.
  used += 1;
  names[its] = used;
  failed += 1;
  // A job may make 500 artifacts at most, one that failed counted.
  const wait = failed > 1 ? ms("later") : ms("again");
  say(`The work so far couldn't be sent. It is tried again in ${wait / 1000} s.`);
  await sleep(wait, undefined, { signal: over.signal }).catch(() => {});
}

await mkdir(sending, { recursive: true, mode: 0o700 });
say("Sends the work as it goes.");
while (!over.signal.aborted) {
  await look();
  await sleep(500, undefined, { signal: over.signal }).catch(() => {});
}
say("The agent's step is over: what is left goes up by itself.");
