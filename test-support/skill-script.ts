// Runs one of the /alfred skill's scripts as a call does, against the engine on `port`.
import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { FAKE_REPO } from "./github-fake.ts";

const SKILL = ".claude/skills/alfred";
const run = promisify(execFile);

const copies = new Map<string, Promise<string>>();
async function copyOf(repo: string) {
  const root = await mkdtemp(join(tmpdir(), "istack-skill-"));
  await cp(resolve(import.meta.dirname, "..", SKILL), join(root, SKILL), { recursive: true });
  await mkdir(join(root, ".istack"));
  await writeFile(join(root, ".istack/agents.yaml"), `repo: ${repo}\n`);
  return join(root, SKILL);
}
/** The skill's folder in a copy of `repo`, which its scripts then take for their own. */
export function skillIn(repo: string): Promise<string> {
  const made = copies.get(repo) ?? copyOf(repo);
  copies.set(repo, made);
  return made;
}

/** Its exit code, and all it said; `input` is what it reads, and `own` the repo whose copy of the skill it is in. */
export async function runSkillScript(
  script: string,
  args: string[],
  port: number,
  more = {},
  input?: string,
  own = FAKE_REPO,
) {
  const skill = await skillIn(own);
  const mine = { ISTACK_SETTINGS: join(skill, "no-settings"), ISTACK_ENGINE_PORT: `${port}` };
  const running = run(join(skill, script), args, { env: { ...process.env, ...mine, ...more } });
  if (input !== undefined) running.child.stdin?.end(input);
  const ended = await running.then(
    (said) => ({ ...said, code: 0 }),
    (failed: { stdout: string; stderr: string; code: number }) => failed,
  );
  return { code: ended.code, said: `${ended.stdout}${ended.stderr}`.trim() };
}
