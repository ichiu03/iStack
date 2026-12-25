// A made-up worker's run on a Mac (made-up-run.ts) whose app the engine's own desk opens for it (proof-desk.ts):
// what the proofs of iStack's own app and of another repo's web app have in common.
import * as W from "../../engine/src/conductor/claude-worker.ts";
import { evidenceDir, takeShown } from "../../engine/src/conductor/evidence.ts";
import { answersDir, Desk, type DeskPlaces } from "../../engine/src/conductor/proof-desk.ts";
import type { ToolCall } from "../fake-anthropic.ts";
import type { madeUpRun } from "./made-up-run.ts";

export interface DeskRun {
  calls: ToolCall[];
  /** The calls whose answers are printed. */
  print: number[];
  /** The proof of the app with its change, and a picture in it. */
  proof: string;
  picture: string;
  /** The engine's own environment. */
  env?: NodeJS.ProcessEnv;
  /** What opens a web app. */
  web?: DeskPlaces["web"];
}

/** Runs the worker to its end, and checks that the old app and the changed one were opened for it. */
export async function deskRun(
  { log, repo, session, login, tmp, work, claude, check }: ReturnType<typeof madeUpRun>,
  { calls, print, proof, picture, env = process.env, web }: DeskRun,
) {
  const desk = new Desk({
    ...{ log, clone: repo, session, env: { ...env, CLAUDE_CODE_OAUTH_TOKEN: login } },
    ...(web && { web }),
    say: (said) => console.log(`desk: ${said}`),
  });
  await desk.open();
  const playbooks = web?.playbooks;
  const answers = [answersDir(log)];
  const sandbox = W.sandboxFor(repo, tmp, [], playbooks ? [playbooks] : [], answers);
  const args = W.claudeArgs(work, 5, [], sandbox, playbooks ? { playbooks } : {});
  const more = { EVIDENCE: evidenceDir(log), PROVE_DESK: answersDir(log) };
  const said = await claude(args, calls, more);
  await desk.close();

  for (const i of print) console.log(`\n--- ${calls[i]?.input.command}\n${said(i).slice(0, 5000)}`);
  const { taken, notes } = await takeShown({ log, worktree: repo });
  const shown = new Map(taken.map((one) => [one.shown.name, one]));
  console.log("\nnotes:", notes);
  check("the app of the old version was opened for the worker", shown.get("old-app")?.shown.ok);
  const own = shown.get(proof);
  check("the app with its change was opened, used and closed", own?.shown.ok);
  for (const file of ["video.webm", picture])
    check(`it kept ${file}`, own?.bytes.has(file), `${own?.bytes.get(file)?.length ?? 0} bytes`);
  return { said, shown, own };
}
