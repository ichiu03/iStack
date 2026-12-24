// pstack (`vendor/pstack/`, an unedited copy of its Claude Code build) for a run: its own copy, which
// its Claude Code loads as a plugin (claudeArgs), and how its brief starts pstack. A copy, because in
// the packaged app the originals are inside app.asar, which only this process can read (Electron's
// node:fs).
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { packageRoot } from "../registry.ts";

/** The copy in the package the engine runs from: the repo, or app.asar in the packaged app. */
export const PSTACK = join(packageRoot(import.meta.dirname), "vendor", "pstack");
const FOLDER = "skills/poteto-mode/playbooks";

/** `vendor/pstack/vendored.json`: where the copy is from, and each file's git blob id there. */
export interface Vendored {
  source: string;
  version: string;
  commit: string;
  files: Record<string, string>;
}

export const readVendored = async (): Promise<Vendored> =>
  JSON.parse(await readFile(join(PSTACK, "vendored.json"), "utf8"));

/** One of the playbooks, whole and as pstack has it. */
export const playbookText = (name: string) => readFile(join(PSTACK, FOLDER, `${name}.md`), "utf8");

/** What starts pstack's router, as the first words of a prompt: Claude Code puts the whole skill there. */
export const POTETO_MODE = "/pstack:poteto-mode";

/**
 * An agent's file with the run's model in it. pstack's own names one only Cursor has, which Claude Code
 * asks the API for whenever a helper is started without a model.
 */
const onModel = (path: string, text: string, model: string) =>
  path.startsWith("agents/") ? text.replace(/^model: .*$/m, `model: ${model}`) : text;

/** Every vendored file, by its path in the copy of a run on `model`: as pstack has it, but for `onModel`. */
export async function readPlaybooks(model: string): Promise<[path: string, text: string][]> {
  const paths = Object.keys((await readVendored()).files);
  return Promise.all(
    paths.map(async (path): Promise<[string, string]> => {
      const text = await readFile(join(PSTACK, path), "utf8");
      return [path, onModel(path, text, model)];
    }),
  );
}

/** Puts a fresh copy of every vendored file in `dir`, for one run on `model` to read. */
export async function placePlaybooks(dir: string, model: string): Promise<void> {
  await rm(dir, { recursive: true, force: true }); // what a crashed engine left there
  for (const [path, text] of await readPlaybooks(model)) {
    const to = join(dir, path);
    await mkdir(dirname(to), { recursive: true, mode: 0o700 });
    await writeFile(to, text, { mode: 0o400 });
  }
}

export interface PstackInput {
  /** The run's copy of pstack. */
  dir: string;
  /** The ticket's `type:` label. */
  type: string | null;
}

/** The brief's part on pstack: where it is, who picks the playbook, and what differs here for helpers. */
export function pstackSection({ dir, type }: PstackInput): string {
  return `## pstack
You are in pstack's poteto mode, and pstack is in \`${dir}\`: \`<pstack>\` in its guide. Its router picks the
playbook${type ? ` for this ticket, which is labelled ${type}` : ""}. Read another skill with the Read tool, at
\`${dir}/skills/<name>/SKILL.md\`: you have no \`Skill\` tool.
- Give no helper a \`model\` or an \`effort\`, whatever a skill or its guide says: the user sets both, and
  every helper already has them.
- You and your helpers share this one clone. Hand code to a helper as pstack says, but only one agent
  writes at a time, and helpers that only read can run side by side. None can have a copy of its own here,
  so give none an \`isolation\`.
- You commit, not your helpers, once you have read the diff and seen its checks pass.
- A helper has the same limits as you: name them, and this clone's folder, in its kickoff.
- If the whole change is trivial, such as a typo, a word or one plain line, skip pstack: no playbook,
  helper, decision log or comment step. Make it, run the checks and hand it in. You decide what is trivial.
`;
}
