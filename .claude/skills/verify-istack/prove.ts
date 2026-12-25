// Proves something of iStack in one command, and keeps what came of it: opens the real app on sample data,
// does the steps in a file, films them, and closes it; or runs one command and keeps what it printed.
// SKILL.md, "Proof in one command", says how to use it, and engine/src/prove/proof.ts does all of it that
// other repos' apps share.
//
//   node prove.ts <name> [--at <commit>] <steps file> [look]
//   node prove.ts <name> [--at <commit>] --run <program> [words]
import { execFileSync } from "node:child_process";
import { cpSync } from "node:fs";
import { join } from "node:path";
import { LOOKS } from "../../../engine/src/api.ts";
import { dropped, type Opened, onStop, prove } from "../../../engine/src/prove/proof.ts";
import { freePort } from "../../../test-support/helpers.ts";
import { assertPractice, isBuilt, ROOT, type Run, stop } from "./run-files.ts";
import { studio } from "./video.ts";
import { PracticeWindow } from "./window.ts";
import { practiceWorld } from "./world.ts";

const SKILL = ".claude/skills/verify-istack";
/** What of this version of the tool an earlier one is proven with. */
const TOOL = [SKILL, "engine/src/prove"];

function check([look]: string[]): void {
  if (look && !LOOKS.includes(look as never))
    stop(`There is no look "${look}": ${LOOKS.join(", ")}.`);
}

/** Builds this version, when its code is newer than its build. */
function build(): void {
  if (isBuilt()) return;
  const tsc = [join(ROOT, "node_modules/typescript/bin/tsc"), "-p", "tsconfig.build.json"];
  execFileSync(process.execPath, tsc, { cwd: ROOT, stdio: "inherit" });
}

function onOld(files: string): string[] {
  for (const one of TOOL) cpSync(join(ROOT, one), join(files, one), { recursive: true });
  return [join(files, SKILL, "prove.ts")];
}

/** The real window on the samples. */
async function open(name: string, evidence: string, [look = "midnight"]: string[]): Promise<Opened> {
  const port = await freePort();
  const { temp, env } = await practiceWorld(port, look);
  const run: Run = { name, temp, evidence, socket: "", port, host: process.pid };
  assertPractice(run);
  const shown = new PracticeWindow(run, env);
  const close = async () => {
    await shown.close();
    await dropped(temp);
  };
  onStop(close);
  try {
    await shown.open();
    await shown.verbs.see?.("card:904"); // the first check of GitHub has brought the samples
  } catch (error) {
    await close();
    throw error;
  }
  return {
    get page() {
      return shown.page;
    },
    verbs: shown.verbs,
    reopens: ["restart", "open", "quit"],
    spot: (target) => shown.spot(target),
    studio: () => studio(temp),
    close,
  };
}

await prove({ root: ROOT, check, build, onOld, open }, process.argv.slice(2));
