// What the tests of cleaning up share (cleanup.ts, leftovers.ts): one ticket's real runs with real git and
// a pretend `claude` and GitHub (cant-do-world.ts), what they leave on the disk, and what an engine that
// was killed would have left of them.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { mkdir, rename, utimes, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Attempt } from "../engine/src/api.ts";
import { claudeTemp } from "../engine/src/conductor/claude-worker.ts";
import { askedFolder } from "../engine/src/rough/asked.ts";
import { filesOf, pageOf, roughHome } from "../engine/src/rough/kept.ts";
import { ASKS, COMMITS, cantDoWorld, ends, KEY, OUT_OF_MONEY, WORK } from "./cant-do-world.ts";

export { KEY };

import { filesUnder } from "./one-owner-world.ts";

/** A run whose work may not be pushed or saved, so its commit is nowhere but in its copy. */
export const REFUSED = `echo 'token = ghp_${"b".repeat(36)}' > leak.txt\n${COMMITS}${ASKS}${ends()}`;
/** What a question says of a folder iStack can't open. */
export const LATER = "deleting it also deletes what is put in there later";
/** Makes these files, all of them and their folders old; answers what is there of them. */
async function oldFiles(files: string[]) {
  const old = new Date(Date.now() - 30 * 24 * 60 * 60_000);
  for (const file of files) {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, "x\n");
    for (const at of [dirname(file), dirname(dirname(file))]) await utimes(at, old, old);
  }
  return () => files.map((file) => existsSync(file));
}
/** What that copy holds. */
export const HOLDS = "1 commit";

export async function cleanupWorld() {
  const x = await cantDoWorld();
  const temp = x.file("temp"); // which its world made
  const copyOf = (attempt = 1) => x.file(`work/${KEY.repo}/issue-7-${attempt}`);
  const logOf = (attempt = 1) => x.file(`runs/${KEY.repo}/issue-7-${attempt}.log`);
  const refs = () =>
    x.inMirror("for-each-ref", "--format=%(refname)", "refs/istack").split("\n").filter(Boolean);
  const inFolder = (dir: string) => (existsSync(dir) ? readdirSync(dir) : []);
  const outOfMoney = () => x.run(`${WORK}${OUT_OF_MONEY}`);
  return {
    ...{ outOfMoney, x, temp, copyOf, logOf, refs },
    kept: () => x.read((store) => store.keptCopies(KEY)),
    /** The user's word on a run's copy, as the store asks about it now; or on what `print` names. */
    answer: (choice: "keep" | "delete", attempt = 1, print?: string) =>
      x.read((store) => {
        const asked = store.keptCopies(KEY).find((one) => one.attempt === attempt);
        return store.answerCopy({ ...KEY, attempt }, print ?? asked?.print ?? "", choice);
      }),
    /** A copy as iStack makes one, with nothing in it that GitHub lacks. */
    async cleanCopy(at = copyOf()) {
      execFileSync("git", ["clone", "-q", x.w.origin, at]);
      execFileSync("git", ["-C", at, "remote", "remove", "origin"]);
      await writeFile(join(at, ".git/config"), "[core]\n\tbare = false\n");
    },
    /** Alfred's rough versions: one kept, one asked for, and one he is making; answers what is there of them. */
    async roughs() {
      const settings = x.file("settings");
      const id = "0".repeat(8);
      const [home, asked] = [roughHome(settings), askedFolder(settings)];
      return oldFiles([
        ...[pageOf(home, id), join(filesOf(home, id), "page.html"), join(asked, `${id}.json`)],
        join(temp, `istack-alfred-${randomUUID()}`, "desk", "page.html"),
        join(claudeTemp(randomUUID()), "file.txt"),
      ]);
    },
    /**
     * What iStack got for its runs: the pstacks it took (pstack/newest.ts), one of them half made and one half
     * replaced, and the browser for proofs (browser.ts), one half made. Answers what is there of them.
     */
    fetched() {
      const names = ["", ".making", ".old"].map((end) => `${"a".repeat(40)}${end}/skills/SKILL.md`);
      return oldFiles([
        ...[...names, "no-look.json"].map((name) => x.file(`pstack/${name}`)),
        ...["1.66.0-160", "1.66.0-160.part-1"].map((name) => x.file(`browser/${name}/browser/app`)),
      ]);
    },
    /**
     * What a run showed (evidence.ts): in its outbox, as the engine took that, half deleted there, and in
     * the answers of the app opened for it (proof-desk.ts). Answers what is there of them.
     */
    waitingProofs(attempt: number) {
      const beside = (end: string) => logOf(attempt).replace(/log$/, end);
      return oldFiles([
        beside("out/evidence/page/proof.json"),
        beside("out.taken/evidence/page/proof.json"),
        beside(`out.taken/evidence.gone-${randomUUID()}/page/proof.json`),
        beside("desk/answers/one/proof.json"),
      ]);
    },
    /** What is kept of what the first run showed, with what is half written and half deleted, and a ticket's page with its pictures. */
    keptProofs() {
      const run = x.file(`evidence/${KEY.repo}/7/1`);
      return oldFiles([
        ...["", ".new", `.gone-${randomUUID()}`].map((end) => join(`${run}${end}`, "shown.json")),
        x.file(`proofs/${KEY.repo}/pr-9.json`),
        x.file(`proofs/${KEY.repo}/pr-9.pictures/${"a".repeat(40)}-C1-1.png`),
      ]);
    },
    /** GitHub can't be reached by git; answers what undoes it. */
    async offline() {
      await rename(x.w.origin, `${x.w.origin}.away`);
      return () => rename(`${x.w.origin}.away`, x.w.origin);
    },
    merged: () => x.read((store) => store.setState(KEY.repo, 7, "merged", new Date())),
    /** Everything of the ticket's runs on this Mac, by the name it has there. */
    left: () => [
      ...filesUnder(x.file("runs"), []).map((path) => path.split("/").at(-1) ?? ""),
      ...inFolder(dirname(copyOf())),
      ...refs(),
      ...inFolder(x.mirror).filter((name) => name.startsWith("saving-")),
      ...x.attempts().flatMap(({ session }) => (existsSync(claudeTemp(session)) ? ["claude"] : [])),
    ],
    /** A try that ran out of money, its work saved in the mirror; then one that handed in its PR. */
    async twoRuns() {
      await outOfMoney();
      await x.run(`echo done > done.txt\n${COMMITS}${ASKS}${ends()}`);
    },
    /** What an engine that was killed would have left of the first run, as it was cleaning up after it. */
    async leaveMore() {
      const { log, session } = x.attempts()[0] as Attempt;
      const dirs = [
        ...[log.replace(/log$/, "tmp/pnpm"), claudeTemp(session)],
        join(x.mirror, "saving-7-1/objects"),
        join(dirname(copyOf()), `issue-7-1.gone-${"0".repeat(36)}`, "src"),
      ];
      for (const dir of dirs) {
        await mkdir(dir, { recursive: true });
        await writeFile(join(dir, "file.txt"), "x\n");
      }
      x.inMirror("update-ref", "refs/istack/incoming/7-1", "refs/heads/main");
    },
  };
}

export type CleanupWorld = Awaited<ReturnType<typeof cleanupWorld>>;
