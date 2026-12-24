// pstack's playbooks (`vendor/pstack/`, an unedited copy) for a run: its own copy of them, and the
// part of its brief with the one that fits the ticket. A copy, because in the packaged app the
// originals are inside app.asar, which only this process can read (Electron's node:fs).
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { packageRoot } from "../registry.ts";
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

export const readVendored = async (): Promise<Vendored> =>
  JSON.parse(await readFile(join(PSTACK, "vendored.json"), "utf8"));

/** One of the playbooks, whole and as pstack has it. */
export const playbookText = (name: string) => readFile(join(PSTACK, FOLDER, `${name}.md`), "utf8");

/** The playbook for each `type:` label. Chores, docs and tests work by the brief's rules alone. */
const BY_TYPE = new Map([
  ["feature", "feature"],
  ["bugfix", "bug-fix"],
  ["refactor", "refactoring"],
  ["migration", "refactoring"],
  ["research", "investigation"],
]);

/** Every vendored file, by its path in a run's copy. */
export async function readPlaybooks(): Promise<[path: string, text: string][]> {
  const paths = Object.keys((await readVendored()).files);
  return Promise.all(
    paths.map(
      async (path) => [path, await readFile(join(PSTACK, path), "utf8")] as [string, string],
    ),
  );
}

/** Puts a fresh copy of every vendored file in `dir`, for one run to read. */
export async function placePlaybooks(dir: string): Promise<void> {
  await remove(dir, { in: dirname(dir) }); // what a crashed engine left there
  for (const [path, text] of await readPlaybooks()) {
    const to = join(dir, path);
    await mkdir(dirname(to), { recursive: true, mode: 0o700 });
    await writeFile(to, text, { mode: 0o400 });
  }
}

/**
 * The brief's part on playbooks for a ticket of this type, whose run's copy is `dir`: its playbook
 * whole, and a line naming the others; or, where none fits, what to follow if the job is large.
 */
export async function playbookSection(type: string | null, dir: string): Promise<string> {
  const skills = `A skill named there is \`${dir}/skills/<name>/SKILL.md\`, or \`${dir}/skills/principle-<name>/SKILL.md\` for a principle; an agent, \`${dir}/agents/<name>.md\`.`;
  const large = `if the job is large, follow \`${dir}/skills/figure-it-out/SKILL.md\`. ${skills}`;
  const name = BY_TYPE.get(type ?? "");
  if (!name) return `## Playbook\nNone fits this type of ticket: ${large}\n`;
  const { files } = await readVendored();
  const others = Object.keys(files)
    .filter((path) => dirname(path) === FOLDER && path !== `${FOLDER}/${name}.md`)
    .map((path) => `\`${path.slice(FOLDER.length + 1)}\``);
  const whole = await playbookText(name);
  return `## Playbook
${whole}
The other playbooks, in \`${dir}/${FOLDER}/\`: ${others.join(", ")}.
If none fits: ${large}
`;
}
