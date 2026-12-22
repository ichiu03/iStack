// Filing, the only part of Alfred that writes to GitHub, and only once the user pressed File it: new
// tickets through the skill's own `file-drafts.sh`, a changed one through `gh issue edit`. Each can
// be run again after any failure without writing anything twice. See docs/architecture.md, "Alfred".
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { TRIAGE_LABEL } from "../conductor/sync.ts";
import { forRepo, type Gh, ghPath, type TicketLabels } from "../gh.ts";
import { runGroup } from "../review/claude.ts";
import { section } from "../review/markdown.ts";
import { filedBody, mark, place } from "./answer.ts";
import type { AlfredRequest, Base, Draft } from "./rows.ts";
import { placeScript, type Rules } from "./rules.ts";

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

/** Issue text as compared: GitHub's web editor writes CRLF, and a last line break says nothing. */
const same = (a: string, b: string) => normal(a) === normal(b);
const normal = (text: string) => text.replace(/\r\n?/g, "\n").trimEnd();

/**
 * What GitHub already has of the request's new tickets: each draft's issue number, found by its mark
 * or known from an earlier try, and the issue's text as it is now.
 */
export async function alreadyFiled(request: AlfredRequest, gh: Gh, signal: AbortSignal) {
  const rgh = forRepo(gh, request.repo);
  const list = ["issue", "list", "--author", "@me", "--state", "all", "--limit", String(NEWEST)];
  const issues = JSON.parse(await rgh([...list, "--json", "number,body"], signal)) as {
    number: number;
    body: string;
  }[];
  const found: Record<string, { number: number; body: string }> = {};
  for (const index of request.drafts.keys()) {
    const at = place(index);
    const known = request.filed[at];
    const hit = issues.find(
      ({ number, body }) => number === known || body.includes(mark(request.id, at)),
    );
    if (hit) found[at] = hit;
    else if (known !== undefined) {
      const view = ["issue", "view", String(known), "--json", "number,body"];
      found[at] = JSON.parse(await rgh(view, signal));
    }
  }
  return found;
}

type Found = Awaited<ReturnType<typeof alreadyFiled>>;

/**
 * Runs `file-drafts.sh` on the request's drafts, a dry run unless `file` is set. One already filed
 * is handed over with the text GitHub has now, so linking the drafts to each other (the script's
 * last step rewrites a body) never puts back what the user changed there since.
 */
export async function runScript(
  request: AlfredRequest,
  { dir, rules, env, signal, started }: FilingRun,
  file: { found: Found } | null,
): Promise<void> {
  const drafts = join(dir, "drafts");
  await mkdir(drafts, { recursive: true, mode: 0o700 });
  const write = (name: string, text: string) => writeFile(join(dir, name), text, { mode: 0o600 });
  const found = file?.found ?? {};
  for (const [index, { title }] of request.drafts.entries()) {
    const at = place(index);
    const body = found[at] ? normal(found[at].body) : filedBody(request, index);
    await write(`drafts/${at}-ticket.md`, `---\ntitle: ${title}\n---\n${body}\n`);
  }
  const filed = Object.entries(found).map(([at, { number }]) => `${at} ${number}\n`);
  await write("drafts/filed.txt", filed.join(""));
  // Never the repo the script stands in, as it would look for by itself: here there is none.
  if (request.risk !== null) await write("risk.yaml", request.risk);
  await runGroup({
    ...{ command: "bash", cwd: dir, stdin: "", signal, started },
    args: [await placeScript(rules, join(dir, "rules")), drafts, ...(file ? ["--file"] : [])],
    env: {
      ...env,
      ...{ PATH: ghPath(env.PATH), GH_REPO: request.repo, GH_PROMPT_DISABLED: "1" },
      ...{ ISTACK_RISK_FILE: join(dir, "risk.yaml"), TMPDIR: dir },
    },
  });
}

/** The issues the script has filed so far, by draft. */
export async function readFiled(dir: string): Promise<Record<string, number>> {
  const text = await readFile(join(dir, "drafts", "filed.txt"), "utf8").catch(() => "");
  const rows = [...text.matchAll(/^(\d+) (\d+)$/gm)];
  return Object.fromEntries(rows.map(([, at = "", number]) => [at, Number(number)]));
}

const PREFIXES = { type: "Type", risk: "Risk", complexity: "Complexity", size: "Size" } as const;
type Labels = TicketLabels & { complexity: string | null };

/** The label a body's section asks for, read as `file-drafts.sh` reads it: its first word. */
function labelOf(body: string, name: string): string | null {
  const first = (section(body, `### ${name}`) ?? []).find((line) => line.trim())?.trim();
  return first?.split(/\s+/)[0]?.replace(/[^A-Za-z0-9_-]+$/, "") || null;
}

/** gh's arguments that make an issue's labels follow its new body; none when they do already. */
function labelChanges(body: string, now: Labels, triaged: boolean): string[] {
  const changes = triaged ? [] : ["--add-label", TRIAGE_LABEL];
  for (const [prefix, name] of Object.entries(PREFIXES) as [keyof Labels, string][]) {
    const wanted = labelOf(body, name);
    if (!wanted || wanted === now[prefix]) continue;
    changes.push("--add-label", `${prefix}:${wanted}`);
    if (now[prefix]) changes.push("--remove-label", `${prefix}:${now[prefix]}`);
  }
  return changes;
}

/** The issue as GitHub has it now, with what its labels say. */
export interface IssueNow extends Draft {
  labels: Labels;
  triaged: boolean;
}

/** Whether the issue still reads as it did when Alfred read it. */
export const unchanged = (now: Draft, base: Base) =>
  now.title === base.title && same(now.body, base.body);

/** Whether the issue has the change already: an earlier try wrote it. */
export const written = (now: Draft, draft: Draft) =>
  now.title === draft.title && same(now.body, draft.body);

/** Writes a changed ticket's title, body and labels to its issue; nothing when it has them all. */
export async function writeChange(
  { repo, revises, drafts }: AlfredRequest,
  now: IssueNow,
  { dir, gh, signal }: FilingRun,
): Promise<void> {
  const draft = drafts[0] as Draft;
  const text = join(dir, "body.md");
  await writeFile(text, draft.body, { mode: 0o600 });
  const change = written(now, draft) ? [] : ["--title", draft.title, "--body-file", text];
  const args = [...change, ...labelChanges(draft.body, now.labels, now.triaged)];
  if (args.length) await forRepo(gh, repo)(["issue", "edit", String(revises), ...args], signal);
}
