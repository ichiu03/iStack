// Runs one of the /alfred skill's scripts as a call does, against the engine on `port`.
import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";

const SKILL = resolve(import.meta.dirname, "../.claude/skills/alfred");
const run = promisify(execFile);

/** Its exit code, and all it said. */
export async function runSkillScript(script: string, args: string[], port: number, more = {}) {
  const env = { ...process.env, ISTACK_ENGINE_PORT: `${port}`, ...more };
  const ended = await run(resolve(SKILL, script), args, { env }).then(
    (said) => ({ ...said, code: 0 }),
    (failed: { stdout: string; stderr: string; code: number }) => failed,
  );
  return { code: ended.code, said: `${ended.stdout}${ended.stderr}`.trim() };
}
