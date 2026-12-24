// How risky a finished change is, by the files it really changed and not only by its ticket's label:
// `.istack/risk.yaml` rates paths, and the higher of the two counts. And whether it can be undone, by
// the ticket, the PR and what its lines do. Both only ever raise: what can't be read counts as high.
// See docs/architecture.md, "Merging by itself".
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { uncomment, type YamlLine, yamlLines } from "../lines.ts";
import { packageRoot } from "../registry.ts";
import { plain } from "../review/plain.ts";
import type { TicketStore } from "./store.ts";

/** The rules of the package the engine runs from, so never the ones a PR brings. */
export const RISK_FILE = join(packageRoot(import.meta.dirname), ".istack", "risk.yaml");

/** Highest first. */
const LEVELS = ["high", "medium", "low"] as const;
export type RiskLevel = (typeof LEVELS)[number];

const isLevel = (text: string | null): text is RiskLevel => LEVELS.some((level) => level === text);
const higher = (a: RiskLevel, b: RiskLevel) => LEVELS.indexOf(a) < LEVELS.indexOf(b);

/** How many of a PR's files GitHub lists at most. */
export const MOST_FILES = 3000;

/** A file of a PR, as GitHub lists it. */
export interface ChangedFile {
  filename: string;
  previous_filename?: string;
  status: string;
  /** How many lines changed. */
  changes?: number;
  /** Its diff; none for a binary file, or for one GitHub finds too big to show. */
  patch?: string;
}

/** Every path a file has or had: a rename touches both. */
export const pathsOf = ({ filename, previous_filename }: ChangedFile): string[] =>
  previous_filename ? [filename, previous_filename] : [filename];

const named = (path: string) => plain(path, 120);

/** What a glob here can't say. Refused, as a rule that never matches would rate nothing. */
const UNSUPPORTED = /^\.?\/|\/$|[[\]{}!\\]/;

/**
 * A path rule as a pattern. `*` also matches `/`, as it does where a draft's paths are checked
 * (`file-drafts.sh`), and a leading `**` + `/` also matches at the root.
 */
function globPattern(glob: string): RegExp {
  const pattern = glob
    .replace(/[.+^$()|]/g, "\\$&")
    .replace(/\?/g, ".")
    .replace(/^\*\*\//, "(?:<any>/)?")
    .replace(/\*+/g, "<any>")
    .replaceAll("<any>", ".*");
  return new RegExp(`^${pattern}$`, "s");
}

type PathRules = Record<RiskLevel, RegExp[]>;

const unquoted = (text: string) => /^(["'])(.*)\1$/.exec(text)?.[2] ?? text;

function pathRule(text: string): RegExp {
  const glob = unquoted(text.trim());
  if (!glob || UNSUPPORTED.test(glob)) throw new Error(`risk.yaml: can't read the path "${glob}"`);
  return globPattern(glob);
}

/** A key of the file with the lines under it. */
interface Block {
  value: string | undefined;
  under: YamlLine[];
}

const unread = ({ number, raw }: YamlLine) =>
  new Error(`risk.yaml line ${number}: can't read "${raw.trim()}"`);

/** The keys at `indent`, each once; throws on a line that isn't under one. */
function blocks(lines: YamlLine[], indent: number): Map<string, Block> {
  const found = new Map<string, Block>();
  let last: Block | undefined;
  for (const line of lines) {
    if (line.key !== null && line.indent === indent && !found.has(line.key)) {
      last = { value: line.value, under: [] };
      found.set(line.key, last);
    } else if (last && (line.key === null || line.indent > indent)) last.under.push(line);
    else throw unread(line);
  }
  return found;
}

/** The globs of a `paths:`, on its own line as `[a, b]` or one to a line under it. */
function pathList({ value, under }: Block): RegExp[] {
  const inline = /^\[\s*(.*?)\s*\]$/.exec(value ?? "[]")?.[1];
  if (inline === undefined) throw new Error("risk.yaml: paths needs a list");
  const items = under.map((line) => {
    const item = /^ *- (.+)$/.exec(uncomment(line.raw))?.[1];
    if (item === undefined) throw unread(line);
    return item;
  });
  return [...(inline ? inline.split(",") : []), ...items].map(pathRule);
}

/** Each level's `paths:`; throws on anything it can't read, so that no rule is ever left out unseen. */
export function parseRiskRules(text: string): PathRules {
  const levels = blocks(blocks(yamlLines(text), 0).get("levels")?.under ?? [], 2);
  const unknown = [...levels.keys()].find((name) => !isLevel(name));
  if (unknown) throw new Error(`risk.yaml: there is no level "${unknown}"`);
  const paths = (level: RiskLevel) => {
    const list = blocks(levels.get(level)?.under ?? [], 4).get("paths");
    if (!list) throw new Error(`risk.yaml: level ${level} has no paths`);
    return pathList(list);
  };
  const rules = { high: paths("high"), medium: paths("medium"), low: paths("low") };
  if (!rules.high.length) throw new Error("risk.yaml: level high has no paths");
  return rules;
}

/** A change's risk. */
export interface ChangeRisk {
  /** The higher of the ticket's label and what its files make it; null when neither says. */
  level: RiskLevel | null;
  /** Why it is higher than the ticket says, in plain words; null when it isn't. */
  raised: string | null;
}

/** What `files` alone make a change, and which of them does. */
function byFiles(files: ChangedFile[], rules: PathRules): ChangeRisk {
  const paths = files.flatMap(pathsOf);
  for (const level of LEVELS) {
    const path = paths.find((one) => rules[level].some((rule) => rule.test(one)));
    if (path) return { level, raised: `it changes ${named(path)}, which is ${level} risk` };
  }
  return { level: null, raised: null };
}

/** Whether GitHub changed lines of a file but doesn't show them. */
const unshown = ({ patch, changes = 0 }: ChangedFile) => patch === undefined && changes > 0;

async function judged(files: ChangedFile[], riskFile: string): Promise<ChangeRisk> {
  const high = (raised: string): ChangeRisk => ({ level: "high", raised });
  if (!files.length || files.length >= MOST_FILES || files.some((one) => !one.filename))
    return high("GitHub doesn't list all the files it changes, so it counts as high risk");
  const rules = await readFile(riskFile, "utf8")
    .then(parseRiskRules)
    .catch(() => null);
  if (!rules)
    return high("the risk rules (.istack/risk.yaml) can't be read, so it counts as high risk");
  const found = byFiles(files, rules);
  const hidden = files.find((one) => unshown(one) && !harmless(one.filename));
  if (found.level === "high" || !hidden) return found;
  return high(
    `GitHub doesn't show what it changes in ${named(hidden.filename)}, so it counts as high risk`,
  );
}

/** The risk of a change to `files` whose ticket is labelled `label`: the files can only raise it. */
export async function changeRisk(
  label: string | null,
  files: ChangedFile[],
  riskFile = RISK_FILE,
): Promise<ChangeRisk> {
  const found = await judged(files, riskFile);
  // No label, or one iStack doesn't know, is no rating to raise: only high says more than that.
  if (!isLevel(label)) return found.level === "high" ? found : { level: null, raised: null };
  const raises = found.level !== null && higher(found.level, label);
  if (!raises) return { level: label, raised: null };
  return { ...found, raised: `${found.raised} though its ticket says ${label}` };
}

/** Files whose lines do nothing once merged: prose, and tests, which CI has already run on the PR. */
const HARMLESS = [
  /\.(?:md|mdx|txt)$/,
  /\.(?:test|spec)\.\w+$/,
  /(?:^|\/)(?:tests?|__tests__|e2e|test-support)\//,
  /(?:^|\/)test-[^/]*\.sh$/,
];
const harmless = (path: string) => HARMLESS.some((one) => one.test(path));

/**
 * What a line does that can't be undone, by the four kinds that always ask the user
 * (docs/plans/istack-plus-pstack.md). A net for the plain cases, not a proof: the PR's and the
 * ticket's Door lines are for the rest. Every gap is bounded, as a line may be very long.
 */
const FINAL: [string, RegExp][] = [
  [
    "deletes data",
    /\b(?:drop\s{1,9}(?:table|database|schema|column)|truncate\s{1,9}table|dropDatabase|terraform\s{1,9}destroy|kubectl\s{1,9}delete|aws\s{1,9}s3\s{1,9}r[bm])\b/i,
  ],
  // Every row: one with a condition is ordinary work.
  ["deletes data", /\bdelete\s{1,9}from\s{1,9}[\w."]{1,100}\s{0,9}(?:[;`')]|"\s{0,9}[;,)]|$)/i],
  [
    "deploys or publishes",
    /\b(?:(?:npm|pnpm|yarn)\s{1,9}publish|(?:vercel|netlify|wrangler|fly|flyctl|firebase|railway|serverless|cdk|gcloud)\s(?:.{0,60}\s)?deploy|vercel\s.{0,60}--prod|terraform\s{1,9}apply|kubectl\s{1,9}apply|helm\s{1,9}(?:install|upgrade)|docker\s{1,9}push|gh\s{1,9}release\s{1,9}create)\b/,
  ],
  ["force-pushes", /\bpush\b.{0,200}(?:--force\b|--mirror\b|["'\s]-f(?:["'\s]|$))/],
  [
    "messages other people",
    /\b(?:hooks\.slack\.com|chat\.postMessage|discord(?:app)?\.com\/api\/webhooks|api\.(?:sendgrid|mailgun|twilio|postmarkapp|resend)\.com|sendMail|gh\s{1,9}(?:issue|pr)\s{1,9}comment)\b/,
  ],
];

/** What a file's new lines do that can't be undone, or null. */
function finalAct({ filename, patch }: ChangedFile): string | null {
  if (!patch || harmless(filename)) return null;
  const added = patch.split("\n").filter((line) => line.startsWith("+"));
  const act = FINAL.find(([, pattern]) => added.some((line) => pattern.test(line)))?.[0];
  return act ? `${named(filename)} ${act}` : null;
}

/** `**Door:** one-way`, or under a `Door` heading: any answer that isn't two-way and says one-way. */
const ONE_WAY =
  /^[^\w\n]{0,20}door\W{1,20}(?=\w)(?!two[-\s\u2010\u2011]way)[^\n]{0,200}\bone[-\s\u2010\u2011]way\b/im;

/** What a change is judged by, as GitHub shows it now. */
export interface Undoable {
  /** The ticket's text: as the user approved it, and as it is now. */
  tickets: (string | null | undefined)[];
  /** The PR's description. */
  body: string | null | undefined;
  files: ChangedFile[];
}

/**
 * Why a PR's change can't be undone, in plain words, or null when nothing says so. Such a change
 * always waits for the user, whatever else is on: every way of merging by itself asks this. The
 * first reason found is kept for good, so a later edit to the ticket, the PR or its files doesn't
 * lower it; the user lowers it by merging it.
 */
export function cantBeUndone(
  store: TicketStore,
  { repo, pr }: { repo: string; pr: number },
  { tickets, body, files }: Undoable,
): string | null {
  const kept = store.oneWay(repo, pr);
  if (kept) return kept;
  const oneWay = (text: string | null | undefined) => ONE_WAY.test(text ?? "");
  const why =
    (tickets.some(oneWay) && "its ticket says so") ||
    (oneWay(body) && "its pull request says so") ||
    files.map(finalAct).find(Boolean) ||
    null;
  if (why) store.setOneWay(repo, pr, why);
  return why;
}
