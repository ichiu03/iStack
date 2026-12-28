// pstack (`vendor/pstack/`, an unedited copy of its Claude Code build) for a run: its own copy, which
// its Claude Code loads as a plugin (claudeArgs), and how its brief starts pstack. A copy, because in
// the packaged app the originals are inside app.asar, which only this process can read (Electron's
// node:fs).
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { packageRoot } from "../registry.ts";
import { copiesProgram } from "./copies-tool.ts";
import { remove } from "./delete.ts";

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

export const readVendored = async (from = PSTACK): Promise<Vendored> =>
  JSON.parse(await readFile(join(from, "vendored.json"), "utf8"));

/** One of the playbooks, whole and as pstack has it. */
export const playbookText = (name: string) => readFile(join(PSTACK, FOLDER, `${name}.md`), "utf8");

/** Every file of the pstack in `from`, by its path in a run's copy: the one iStack ships, or a newer one (pstack/). */
export async function readPlaybooks(from = PSTACK): Promise<[path: string, text: string][]> {
  const paths = Object.keys((await readVendored(from)).files);
  return Promise.all(
    paths.map(async (path) => [path, await readFile(join(from, path), "utf8")] as [string, string]),
  );
}

/** Puts a fresh copy of every file of the pstack in `from` in `dir`, for one run to read. */
export async function placePlaybooks(dir: string, from = PSTACK): Promise<void> {
  await remove(dir, { in: dirname(dir) }); // what a crashed engine left there
  await placeFiles(dir, await readPlaybooks(from));
}

/** Puts these files, by their paths there, in a run's folder of playbooks. */
export async function placeFiles(
  dir: string,
  files: [path: string, text: string][],
): Promise<void> {
  for (const [path, text] of files) {
    const to = join(dir, path);
    await mkdir(dirname(to), { recursive: true, mode: 0o700 });
    await writeFile(to, text, { mode: 0o400 });
  }
}

const ROUTER = "skills/poteto-mode";

/**
 * pstack's router, the `poteto-mode` skill, as a brief starts with it: whole, but for its front matter.
 * Not as its slash command, for which Claude Code would send the brief twice.
 */
export async function potetoMode(dir: string, from = PSTACK): Promise<string> {
  const skill = await readFile(join(from, ROUTER, "SKILL.md"), "utf8");
  return `You work in pstack's poteto mode. This is its skill, whole. Paths in it start from \`${dir}/${ROUTER}/\`.

${skill.replace(/^---\n[\s\S]*?\n---\n+/, "").trim()}

---

`;
}

export interface PstackInput {
  /** The run's copy of pstack. */
  dir: string;
  /** The ticket's `type:` label. */
  type: string | null;
}

const place = (
  dir: string,
) => `pstack is in \`${dir}\`: \`<pstack>\` in its guide. Read a skill of it with
the Read tool, at \`${dir}/skills/<name>/SKILL.md\`: you have no \`Skill\` tool.`;

/** The brief's part on pstack: where it is, who picks the playbook, and what differs here for helpers. */
export const pstackSection = ({ dir, type }: PstackInput): string => `## pstack
${place(dir)}
- Its router picks the playbook${type ? ` for this ticket, which is labelled ${type}` : ""}. Every run here is unattended, so that alone is no
  reason for \`figure-it-out\`: use it for large work, or when no playbook fits.
- Give no helper a \`model\` or an \`effort\`, whatever a skill or its guide says: the user sets both, and
  every helper already has them.
- Hand code to a helper as pstack says. You share this one clone, so only one agent writes in it at a time;
  helpers that only read can run side by side. Give none an \`isolation\`.
- Two or three parts that share no file, need nothing of each other and are each worth a helper can be built
  side by side. Commit first what they share, such as packages, migrations and generated files. Then
  \`node "${copiesProgram(dir)}" make <name>=<file or folder>,... <name>=...\` gives each a copy
  of its own, in place of the one pstack has them make, and says how to join them. When in doubt, one after another.
- You commit, not your helpers, once you have read the diff and seen its checks pass.
- A helper has the same limits as you. Say so in its kickoff, with this clone's folder, that it doesn't
  commit or open a PR, and a folder of its own in your outbox for files it throws away.
`;

/** The same for a run that changes nothing: one that plans, or the last look. */
export const pstackReading = (dir: string): string => `## pstack
${place(dir)}
This run changes nothing, and you have no helpers. So follow no playbook's steps: use pstack's principles, and the
playbook that fits the ticket, to judge the work.
`;
