// Filing, the only part of Alfred that writes to GitHub, and only once the user pressed File it: new
// tickets through the skill's own `file-drafts.sh`, a changed one through `gh issue edit`. Each can
// be run again after any failure without writing anything twice. See docs/architecture.md, "Alfred".
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { TRIAGE_LABEL } from "../conductor/sync.ts";
import { forRepo, type Gh, ghPath } from "../gh.ts";
import { apart, refuseNames } from "../private-names.ts";
import { readRepos } from "../repos.ts";
import { runGroup } from "../review/claude.ts";
import { section } from "../review/markdown.ts";
import { clean, filedBody, mark, place } from "./answer.ts";
import type { AlfredRequest, Base, Draft, Labels } from "./rows.ts";
import { placeScript, type Rules } from "./rules.ts";
import { log, Shown } from "./words.ts";

/** How many of the user's newest issues are looked through for ones filed without our knowing. */
const NEWEST = 200;

export interface FilingRun {
  /** A private temp folder, removed after. */
  dir: string;
  rules: Rules;
  gh: Gh;
  /** The engine's environment: gh's login is the user's own. */
  env: NodeJS.ProcessEnv;
  signal: AbortSignal;
  started?: (pid: number) => void;
}

/** What of the engine's tells whose repos the drafts may not name. */
interface FiledBy {
  gh: Gh;
  settingsFile: string;
  repo: string;
  own?: string;
}

/** Throws, in words for the user, when a draft names another repo that its issue may not (private-names.ts). */
export async function refuseDrafts(
  { gh, settingsFile, repo: engines, own = engines }: FiledBy,
  { repo, drafts }: Pick<AlfredRequest, "repo" | "drafts">,
): Promise<void> {
  const text = drafts.map(({ title, body }) => `${title}\n${body}`).join("\n");
  try {
    const check = await apart(gh, () => readRepos(settingsFile, own))(repo);
    await refuseNames(check, "A draft", text);
  } catch (error) {
    throw new Shown(`Nothing was filed. ${(error as Error).message}.`);
  }
}

/** Issue text as compared: GitHub's web editor writes CRLF, and a last line break says nothing. */
const same = (a: string, b: string) => normal(a) === normal(b);
const normal = (text: string) => text.replace(/\r\n?/g, "\n").trimEnd();

/**
 * What GitHub already has of the request's new tickets: each draft's issue number, known from an
 * earlier try or found by its mark.
 */
export async function alreadyFiled(
  { id, repo, drafts, filed }: AlfredRequest,
  gh: Gh,
  signal: AbortSignal,
): Promise<Record<string, number>> {
  const unknown = [...drafts.keys()].map(place).filter((at) => filed[at] === undefined);
  if (unknown.length === 0) return filed;
  const list = ["issue", "list", "--author", "@me", "--state", "all", "--limit", String(NEWEST)];
  const text = await forRepo(gh, repo)([...list, "--json", "number,body"], signal);
  const issues = JSON.parse(text) as { number: number; body: string }[];
  const found = { ...filed };
  for (const at of unknown) {
    const hit = issues.find(({ body }) => body.includes(mark(id, at)));
    if (hit) found[at] = hit.number;
  }
  return found;
}

/**
 * Runs `file-drafts.sh` on the request's drafts, a dry run unless `file` is set, which names those
 * filed already. All are handed over as drafted, as that passed the script's checks: what the user
 * made of an issue since must not fail them. Linking the drafts to each other (the script's last
 * step) starts from the text GitHub has then.
 */
export async function runScript(
  request: AlfredRequest,
  { dir, rules, env, signal, started }: FilingRun,
  file: { filed: Record<string, number> } | null,
): Promise<void> {
  const drafts = join(dir, "drafts");
  await mkdir(drafts, { recursive: true, mode: 0o700 });
  const write = (name: string, text: string) => writeFile(join(dir, name), text, { mode: 0o600 });
  for (const [index, { title, type = request.base?.labels.type }] of request.drafts.entries()) {
    const front = `title: ${title}${type ? `\ntype: ${type}` : ""}`;
    const text = `---\n${front}\n---\n${filedBody(request, index)}\n`;
    await write(`drafts/${place(index)}-ticket.md`, text);
  }
  const filed = Object.entries(file?.filed ?? {}).map(([at, number]) => `${at} ${number}\n`);
  await write("drafts/filed.txt", filed.join(""));
  await runGroup({
    ...{ command: "bash", cwd: dir, stdin: "", signal, started },
    args: [await placeScript(rules, join(dir, "rules")), drafts, ...(file ? ["--file"] : [])],
    env: {
      ...env,
      ...{ PATH: ghPath(env.PATH), GH_REPO: request.repo, GH_PROMPT_DISABLED: "1" },
      ISTACK_NAMES_CHECKED: "1", // refuseDrafts, before anything is filed
      TMPDIR: dir,
    },
  });
}

/** What the script would turn the drafts down for, or null; it only reads the repo's labels and files. */
export async function dryRun(request: AlfredRequest, folders: string[], run: FilingRun) {
  try {
    await runScript(request, run, null);
    return null;
  } catch (error) {
    run.signal.throwIfAborted();
    const why = clean((error as Error).message, 500, folders).replace(/^bash exited \d+: /, "");
    const failed = /gh (label list|api) failed/.exec(why)?.[1];
    if (!failed) return why;
    log(error);
    const what = failed === "api" ? "files" : "labels";
    throw new Shown(`Alfred couldn't read the repo's ${what} from GitHub. Try again.`);
  }
}

/** The issues the script has filed so far, by draft. */
export async function readFiled(dir: string): Promise<Record<string, number>> {
  const text = await readFile(join(dir, "drafts", "filed.txt"), "utf8").catch(() => "");
  const rows = [...text.matchAll(/^(\d+) (\d+)$/gm)];
  return Object.fromEntries(rows.map(([, at = "", number]) => [at, Number(number)]));
}

export const PREFIXES = {
  type: "Type",
  risk: "Risk",
  complexity: "Complexity",
  size: "Size",
} as const;
const LABELS = Object.entries(PREFIXES) as [keyof Labels, string][];

/** The label a body's section asks for, read as `file-drafts.sh` reads it: its first word. */
export function labelOf(body: string, name: string): string | null {
  const first = (section(body, `### ${name}`) ?? []).find((line) => line.trim())?.trim();
  return first?.split(/\s+/)[0]?.replace(/[^A-Za-z0-9_-]+$/, "") || null;
}

/** The label a draft asks for: its type is beside its text, but for one in the format before this. */
const asked = ({ type, body }: Draft, prefix: keyof Labels, name: string) =>
  (prefix === "type" && type) || labelOf(body, name);

/** The labels of an issue that say something else than its text: someone set them on GitHub. */
export const labelsApart = ({ body, labels }: Base): string[] =>
  LABELS.filter(([prefix, name]) => {
    const said = labelOf(body, name);
    return said !== null && labels[prefix] !== null && said !== labels[prefix];
  }).map(([, name]) => name);

/**
 * The labels an issue should have once it has the draft: those it had, but for a section the draft
 * changes or a label that is missing. So one the user set on GitHub outlives a change to the rest.
 */
export function labelsAfter(draft: Draft, { body, labels }: Base): Labels {
  const after = { ...labels };
  for (const [prefix, name] of LABELS) {
    const said = asked(draft, prefix, name);
    if (said && (said !== labelOf(body, name) || !labels[prefix])) after[prefix] = said;
  }
  return after;
}

/** The issue as GitHub has it now, with what its labels say. */
export interface IssueNow extends Draft {
  labels: Labels;
  triaged: boolean;
}

/** Whether the issue has the draft's text already: an earlier try wrote it. */
export const written = (now: Draft, draft: Draft) =>
  now.title === draft.title && same(now.body, draft.body);

/** Whether the issue reads as it did when Alfred read it, or as an earlier try to write the draft left it. */
export function untouched(now: IssueNow, draft: Draft, base: Base): boolean {
  const after = labelsAfter(draft, base);
  const ours = LABELS.every(([prefix]) =>
    [base.labels[prefix], after[prefix]].includes(now.labels[prefix]),
  );
  return ours && (written(now, draft) || written(now, base));
}

/** Writes a changed ticket's title, body and labels to its issue; nothing when it has them all. */
export async function writeChange(
  { repo, drafts }: AlfredRequest,
  base: Base,
  now: IssueNow,
  { dir, gh, signal }: FilingRun,
): Promise<void> {
  const draft = drafts[0] as Draft;
  const text = join(dir, "body.md");
  await writeFile(text, draft.body, { mode: 0o600 });
  const args = written(now, draft) ? [] : ["--title", draft.title, "--body-file", text];
  if (!now.triaged) args.push("--add-label", TRIAGE_LABEL);
  const after = labelsAfter(draft, base);
  for (const [prefix] of LABELS) {
    const [had, wanted] = [now.labels[prefix], after[prefix]];
    if (!wanted || wanted === had) continue;
    args.push("--add-label", `${prefix}:${wanted}`);
    if (had) args.push("--remove-label", `${prefix}:${had}`);
  }
  if (args.length) await forRepo(gh, repo)(["issue", "edit", String(base.number), ...args], signal);
}
