// Proves something in one command, and keeps what came of it: opens the real app on sample data, does
// the steps in a file, films them, and closes it; or runs one command and keeps what it printed.
// SKILL.md, "Proof in one command", says how to use it.
//
//   node prove.ts <name> [--at <commit>] <steps file> [look]
//   node prove.ts <name> [--at <commit>] --run <program> [words]
//
// It all happens inside this one command since an agent's sandbox on a GitHub machine ends every
// program of a command with it. `--at` does the same on the files of an earlier commit, with this
// version of the tool: how a bug is shown on the old version by the steps that show it gone.
//
// Each proof is a folder of its name in $EVIDENCE (`.verify/evidence` without it), with its files and
// `proof.json` (the type Shown), which the engine reads (engine/src/conductor/evidence.ts).
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, symlinkSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { stripVTControlCharacters } from "node:util";
import { LOOKS, type Shown, type ShownFile } from "../../../engine/src/api.ts";
import { freePort } from "../../../test-support/helpers.ts";
import { assertPractice, commandsIn, isBuilt, ROOT, RUNS, type Run, said, stop } from "./run-files.ts";
import { Film } from "./video.ts";
import { PracticeWindow } from "./window.ts";
import { practiceWorld } from "./world.ts";

/** The most of a command's output that is kept: its end, where what went wrong is. */
const OUTPUT = 64 * 1024;
/** How long the engine may take to open the app for an agent: longer than it gives itself. */
const ASK_MS = 6 * 60_000;
const USE = "Use: prove.ts <name> [--at <commit>] <steps file> [look], or … --run <program> [words]";

const [name = "", ...rest] = process.argv.slice(2);
if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(name))
  stop(`A proof's name is small letters, numbers and dashes.\n${USE}`);
const at = rest[0] === "--at" ? rest.splice(0, 2)[1] : undefined;
const [what = "", ...words] = rest;
if (!what) stop(USE);
const folder = resolve(process.env.EVIDENCE ?? join(RUNS, "evidence"), name);

const git = (...args: string[]) => said("git", "-C", ROOT, ...args).trim();

function commitOf(ref: string): string {
  const id = git("rev-parse", "--verify", `${ref}^{commit}`);
  if (!/^[0-9a-f]{40}$/.test(id)) stop(`There is no commit ${ref} here.`);
  return id;
}

/** Runs this same tool on the files of `commit`, in a folder of their own with this one's packages. */
function onOldVersion(commit: string): never {
  const id = commitOf(commit);
  const old = mkdtempSync(join(tmpdir(), "istack-old-"));
  const tar = join(old, "files.tar");
  const files = join(old, "repo");
  mkdirSync(files);
  execFileSync("git", ["-C", ROOT, "archive", "--output", tar, id]);
  execFileSync("tar", ["-xf", tar, "-C", files]);
  cpSync(import.meta.dirname, join(files, ".claude/skills/verify-istack"), { recursive: true });
  symlinkSync(join(ROOT, "node_modules"), join(files, "node_modules"));
  const same = what === "--run" ? [what, ...words] : [resolve(what), ...words];
  const { status } = spawnSync(
    process.execPath,
    [join(files, ".claude/skills/verify-istack/prove.ts"), name, ...same],
    {
      ...{ cwd: files, stdio: "inherit" },
      env: { ...process.env, EVIDENCE: resolve(folder, ".."), PROVE_COMMIT: id, PROVE_CLONE: ROOT },
    },
  );
  execFileSync("/bin/rm", ["-rf", old]);
  process.exit(status ?? 1);
}

/** Builds this version, when its code is newer than its build. */
function build(): void {
  if (isBuilt()) return;
  const tsc = [join(ROOT, "node_modules/typescript/bin/tsc"), "-p", "tsconfig.build.json"];
  execFileSync(process.execPath, tsc, { cwd: ROOT, stdio: "inherit" });
}

/**
 * Has the engine open the app and do the steps, where this command's own sandbox can't: an agent's on a
 * Mac (engine/src/conductor/proof-desk.ts). What came of it is in `desk`, which this may only read.
 */
async function ask(desk: string, evidence: string): Promise<never> {
  if (!at) build(); // the engine's run may change nothing here
  const id = `${name}-${randomUUID()}`;
  const asks = join(evidence, "..", "asks");
  const commit = at ? commitOf(at) : null;
  const steps = readFileSync(what, "utf8");
  mkdirSync(asks, { recursive: true });
  await writeFile(join(asks, `${id}.part`), JSON.stringify({ name, at: commit, steps, look: words[0] ?? null }));
  renameSync(join(asks, `${id}.part`), join(asks, `${id}.json`));
  const answer = join(desk, `${id}.json`);
  const until = Date.now() + ASK_MS;
  while (!existsSync(answer)) {
    if (Date.now() > until) stop("iStack didn't open the app in time.");
    await sleep(200);
  }
  const { status, said } = JSON.parse(readFileSync(answer, "utf8")) as { status: number; said: string };
  if (existsSync(join(desk, id))) cpSync(join(desk, id), folder, { recursive: true });
  console.log(said.trimEnd());
  console.log(`(iStack opened it for you: its files are in ${folder})`);
  process.exit(status);
}

if (existsSync(folder)) stop(`There is a proof called ${name} already. Give this one another name.`);
const { PROVE_DESK: desk, EVIDENCE: evidence } = process.env;
if (desk && evidence && what !== "--run") await ask(desk, evidence);
if (at) onOldVersion(at);

mkdirSync(folder, { recursive: true, mode: 0o700 });
if (!process.env.EVIDENCE) await writeFile(join(RUNS, ".gitignore"), "*\n");

const proof: Shown = {
  ...{ v: 1, name, at: new Date().toISOString() },
  commit: process.env.PROVE_COMMIT ?? git("rev-parse", "HEAD"),
  // The proof's own folder isn't a change, wherever it is.
  changed: !process.env.PROVE_COMMIT && git("status", "--porcelain", "--", ".", ":!.verify") !== "",
  ...{ steps: [], ok: false, files: [] },
};
const add = (file: string, kind: ShownFile["kind"], says: string) =>
  void proof.files.push({ file, kind, says });

/** Words as one line, each with a space in it quoted: so two that did other things never read the same. */
const asLine = (all: string[]) =>
  all.map((one) => (/^$|[\s"]/.test(one) ? JSON.stringify(one) : one)).join(" ");

/** On an earlier version's files: a file those words name that only the clone they came from has; else undefined. */
function onlyInClone(words: string[]): string | undefined {
  const clone = process.env.PROVE_CLONE;
  if (!clone) return undefined;
  const there = words.map((one) => resolve(clone, one.replace(/^--?[\w-]+=/, ""))).filter(existsSync);
  const paths = there.map((one) => relative(clone, realpathSync(one)));
  return paths.find((one) => one && !one.startsWith("..") && !existsSync(join(ROOT, one)));
}

/** What a command says that never got to what it was to run, and what that means. */
const NOTHING_RAN: [RegExp, string][] = [
  [/ERR_MODULE_NOT_FOUND|Cannot find (?:module|package) |Failed to resolve import /, "a module it needs isn't there"],
  [/No test files found/, "it found no tests"],
  [/can't open file '|Could not find '/, "its script isn't there"],
];

/** Why a command that failed never got to what it was to run, if it didn't: its failing then shows nothing. */
function neverRan(status: number | null, all: string, words: string[]): string | undefined {
  if (status === 126 || status === 127) return "a program wasn't found, or couldn't be started";
  const missing = onlyInClone(words);
  if (missing) return `the old version has no ${missing}`;
  return NOTHING_RAN.find(([says]) => says.test(all))?.[1];
}

/** One command of the project's, and what it printed. */
async function command([program = "", ...args]: string[]): Promise<void> {
  const line = asLine([program, ...args]);
  const { status, signal, error, stdout, stderr } = spawnSync(program, args, {
    ...{ cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  });
  const all = stripVTControlCharacters(`${stdout ?? ""}${stderr ?? ""}`).trimEnd();
  const kept = all.length > OUTPUT ? `(its start is left out)\n${all.slice(-OUTPUT)}` : all;
  const end = error ? error.message : `exit ${status ?? signal}`;
  const why = error || status === 0 ? undefined : neverRan(status, all, [program, ...args]);
  const unstarted = error !== undefined || why !== undefined;
  await writeFile(join(folder, "output.txt"), `$ ${line}\n${kept}\n(${end})\n`);
  add("output.txt", "output", line);
  const answer = why ? `${end}: ${why}` : end;
  proof.steps.push({ line, ok: status === 0, answer, ...(unstarted && { unstarted: true }) });
  proof.ok = status === 0;
  console.log(`${kept}\n(${end})`);
  if (unstarted)
    console.log(
      `It never ran: ${why ?? end}. So this shows nothing. Is every path right, and quoted? For --at, keep a new test or script outside the clone, as in the outbox.`,
    );
}

/** The steps, in the real window; stops at the first that fails. */
async function steps(file: string, look = "midnight"): Promise<void> {
  if (!LOOKS.includes(look as never)) stop(`There is no look "${look}": ${LOOKS.join(", ")}.`);
  const commands = commandsIn(readFileSync(file, "utf8"));
  if (!commands.length) stop(`${file} has no steps.`);
  build();
  const port = await freePort();
  const { temp, env } = await practiceWorld(port, look);
  const run: Run = { name, temp, evidence: folder, socket: "", port, host: process.pid };
  assertPractice(run);
  const shown = new PracticeWindow(run, env);
  const film = new Film();
  const end = async () => {
    await shown.close();
    // What the app started may write there for a moment after it has gone. That says nothing of the steps, so
    // a folder that stays is told, and never makes them fail.
    const gone = { recursive: true, force: true, maxRetries: 10, retryDelay: 200 };
    await rm(temp, gone).catch((error: Error) => console.error(`${temp} is still there: ${error.message}`));
  };
  for (const name of ["SIGINT", "SIGTERM"] as const) {
    process.once(name, () => void end().finally(() => process.exit(1)));
  }
  try {
    await shown.open();
    await shown.verbs.see?.("card:904"); // the first check of GitHub has brought the samples
    await film.start(shown.page);
    for (const [i, one] of commands.entries()) {
      if (!(await step(shown, film, one, `${i + 1} of ${commands.length}: `))) break;
    }
    proof.ok = proof.steps.length === commands.length && proof.steps.every((one) => one.ok);
    await film.stop();
    const video = await film.video(temp);
    if (video) {
      await writeFile(join(folder, "video.webm"), video);
      add("video.webm", "video", commands.map((one) => one.join(" ")).join("; "));
    }
  } finally {
    await end();
  }
}

/** Those that close or open the window: it is another page to film after them. */
const REOPENS = ["restart", "open", "quit"];

async function step(shown: PracticeWindow, film: Film, [verb = "", ...words]: string[], n: string) {
  const line = asLine([verb, ...words]);
  const does = shown.verbs[verb];
  const mouse = ["click", "dblclick", "type"].includes(verb);
  film.say(`${n}${line}`, mouse ? await shown.spot(words[0] ?? "").catch(() => null) : null);
  if (REOPENS.includes(verb)) await film.stop();
  const there = Object.keys(shown.verbs).join(", ");
  const did = await (does ? does(...words) : Promise.reject(new Error(`no such verb: ${there}`))).then(
    (answer) => ({ line, ok: true, answer }),
    (error: Error) => ({ line, ok: false, answer: error.message.split("\n")[0] ?? "" }),
  );
  if (REOPENS.includes(verb) && did.ok && verb !== "quit") await film.start(shown.page);
  if (verb === "shot" && did.ok) {
    add(basename(did.answer), "picture", words[0] ?? "");
    did.answer = basename(did.answer);
  }
  film.say(`${n}${line}${did.ok ? "" : `: ${did.answer}`}`);
  if (!did.ok) {
    // An agent can look at a picture, not at a video.
    const picture = await shown.verbs.shot?.("failed").catch(() => null);
    if (picture) add(basename(picture), "picture", `where it stopped: ${line}`);
  }
  proof.steps.push(did);
  console.log(`${did.ok ? "ok  " : "FAIL"} ${line}  ->  ${did.answer}`);
  return did.ok;
}

try {
  if (what === "--run") await command(words);
  else await steps(isAbsolute(what) ? what : resolve(what), words[0]);
} catch (error) {
  proof.steps.push({ line: "open the app", ok: false, answer: (error as Error).message.split("\n")[0] ?? "" });
  proof.ok = false;
  console.error(error);
}
await writeFile(join(folder, "proof.json"), `${JSON.stringify(proof, null, 1)}\n`);
const kept = proof.files.map(({ file, kind }) => `${name}/${file} (${kind})`);
console.log(`\n${proof.ok ? "It worked" : "It didn't work"}. Kept in ${folder}: ${kept.join(", ") || "nothing"}`);
process.exit(proof.ok ? 0 : 1);
