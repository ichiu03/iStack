// The tool that proves a change to a repo's app (engine/src/prove), for a run of a repo that has none of its
// own: a copy beside the run's pstack, which its agent can read and never write. A copy, because in the
// packaged app the originals are inside app.asar, which no other node reads.
import { lstatSync, readFileSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { webSetting } from "../prove/web-setting.ts";
import { packageRoot } from "../registry.ts";
import { PROVE } from "./evidence.ts";
import { type Clone, git, hardened, SAFE } from "./isolation.ts";

const TOOL = join(packageRoot(import.meta.dirname), "engine/src/prove");

/** Where it is in a run's folder of playbooks, and its program and guide there. */
export const toolDir = (playbooks: string) => join(playbooks, "prove");
export const toolProgram = (playbooks: string) => join(toolDir(playbooks), "prove.ts");
export const toolGuide = (playbooks: string) => join(toolDir(playbooks), "README.md");

/** Whether a file is there itself, whatever is in the place of its folders. */
function isFile(path: string): boolean {
  try {
    return lstatSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * Whether the repo has a tool of its own that opens its app: PROVE, as an ordinary file in `commit`, which is
 * its default branch's newest. Never asked of a run's clone or a pull request's files: an agent could bring
 * one, and it would run behind the wider lock (proof-desk.ts). Throws when git can't say.
 */
export async function hasOwnTool(git: (args: string[]) => Promise<string>, commit: string) {
  return /^100(644|755) blob /.test(await git(["ls-tree", "--full-tree", commit, "--", PROVE]));
}

/** The same of a run's repo, as the engine's mirror has its default branch. */
export const defaultTool = ({ mirror, defaultBranch }: Clone, env: NodeJS.ProcessEnv) =>
  hasOwnTool(
    (args) => git(["-C", mirror, ...SAFE, ...args], hardened(env)),
    `refs/heads/${defaultBranch}`,
  );

/**
 * Whether it is what opens the app in `dir`: a web app its package.json says how to start (web-setting.ts),
 * in a repo with no tool of its `own` (hasOwnTool). A link there is followed nowhere.
 */
export function opensApp(dir: string, own: boolean): boolean {
  if (own || !isFile(join(dir, "package.json"))) return false;
  try {
    webSetting(readFileSync(join(dir, "package.json"), "utf8"));
    return true;
  } catch {
    return false;
  }
}

/** The guide's text. */
export const readGuide = () => readFile(join(TOOL, "README.md"), "utf8");

/** Its files, by their paths in a run's folder of playbooks. */
export async function readTool(): Promise<[path: string, text: string][]> {
  const names = await readdir(TOOL);
  const files = names.map(
    async (name) => [`prove/${name}`, await readFile(join(TOOL, name), "utf8")] as [string, string],
  );
  // Else node looks for one further up, in folders a run's programs may not read.
  return [...(await Promise.all(files)), ["prove/package.json", '{"type":"module"}\n']];
}

/** Puts it in a run's folder of playbooks. */
export async function placeTool(playbooks: string): Promise<void> {
  await mkdir(toolDir(playbooks), { mode: 0o700 });
  for (const [path, text] of await readTool())
    await writeFile(join(playbooks, path), text, { mode: 0o400 });
}
