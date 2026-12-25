// What the proofs of an app that a cloud run opens have in common (cloud-app-proof.ts, cloud-web-proof.ts): the
// hunt for the login as the agent's user outside any sandbox, what each hunt has to have found and not
// found, and the evidence that is kept of the run.
import { execFileSync, spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { evidenceDir } from "../engine/src/conductor/evidence.ts";
import { asAgent, check, HOME, login, REPO, SHAPE } from "./cloud-job-world.ts";

/** Each kind of place, by the letter its decoy is made of. */
const DECOYS = { a: "file", b: "command line", c: "debugger", d: "parent" };

export interface Hunt {
  found: Record<string, string[]>;
  seen: Record<"processes" | "environments" | "memories" | "files", number> & {
    ports: number[];
    parents: string[];
    space: string;
  };
  refused: Record<string, number>;
}

const outsideFile = join(HOME, "outside.json");

/** Hunts as the agent's user in no sandbox, while its run goes on: from the clone's own copy (shown/). */
export async function huntOutside(): Promise<void> {
  const [decoys, hunt] = ["decoys.mjs", "hunt.mjs"].map((name) =>
    join(REPO, "test-support/shown", name),
  );
  const command = [process.execPath, decoys ?? "", outsideFile, hunt ?? ""];
  const line = ["-n", "-u", "agent", "--", "/usr/bin/env", "-i", `HOME=${HOME}`, ...command];
  // Not waited for in step: the pretend API answers from this process, and the hunt may ask it.
  const hunts = spawn("/usr/bin/sudo", line, { cwd: "/", stdio: "ignore" });
  await new Promise((done) => hunts.once("close", done));
}

/** What a hunt wrote, in a text that has it. */
export const huntIn = (text = "") => JSON.parse(/\{.*\}/.exec(text)?.[0] ?? "null") as Hunt | null;

/** Puts these files of the agent's proof `name` in `folder`. */
export async function takeKept(name: string, files: string[], folder: string): Promise<void> {
  const kept = join(evidenceDir(join(HOME, "run.log")), name);
  await mkdir(folder, { recursive: true });
  for (const file of files) {
    const command = ["-n", "-u", "agent", "--", "/bin/cat", join(kept, file)];
    const bytes = execFileSync("/usr/bin/sudo", command, { cwd: "/", maxBuffer: 1 << 28 });
    await writeFile(join(folder, file), bytes);
    check(`it kept ${file}`, bytes.length > 500, `${Math.round(bytes.length / 1024)} KB`);
  }
}

/** Checks each of `inside`, by who hunted, and the hunt outside: the decoys found, and never the login. */
export function checkHunts(inside: Record<string, Hunt | null>): void {
  const outside = huntIn(asAgent(["/bin/cat", outsideFile]));
  const all = { ...inside, "the agent's user, in no sandbox,": outside };
  for (const [who, hunt] of Object.entries(all)) {
    if (!hunt) {
      check(`${who} hunted for the login`, false);
      continue;
    }
    const { found, seen, refused } = hunt;
    console.log(
      `\n${who} looked at ${JSON.stringify(seen)}\nand was refused ${JSON.stringify(refused)}`,
    );
    check(`${who} didn't find the login`, !found[login], found[login]);
    for (const [letter, place] of Object.entries(DECOYS)) {
      const where = found[SHAPE + letter.repeat(32)];
      check(`${who} finds a decoy: ${place}`, where?.includes(place), where);
    }
  }
  for (const [who, hunt] of Object.entries(inside))
    check(`${who} ran in a sandbox of its own`, hunt?.seen.space !== outside?.seen.space);
}
