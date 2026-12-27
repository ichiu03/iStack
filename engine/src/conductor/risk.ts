// How risky a finished change is, by the files it really changed and not only by its ticket's label:
// `.istack/risk.yaml` rates paths, and the higher of the two counts. And whether it can be undone, by
// the ticket, the PR and what its lines do. Both only ever raise: what can't be read counts as high.
// See docs/architecture.md, "Merging by itself".
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Gh } from "../gh.ts";
import { uncomment, type YamlLine, yamlLines } from "../lines.ts";
import { packageRoot } from "../registry.ts";
import { isOwnRepo } from "../repos.ts";
import { plain } from "../review/plain.ts";
import type { TicketStore } from "./store.ts";

/** iStack's own rules: those of the package the engine runs from, so never the ones a PR brings. */
export const RISK_FILE = join(packageRoot(import.meta.dirname), ".istack", "risk.yaml");

/** Where a change's rules are: a file here, or what reads them. */
type Rules = string | (() => Promise<string>);

/**
 * The rules a change in `repo` is rated by: iStack's own (`file`), or the ones on another repo's default branch,
 * read now, so never the ones a PR brings.
 */
export async function rulesOf(gh: Gh, repo: string, file = RISK_FILE): Promise<Rules> {
  if (await isOwnRepo(repo)) return file;
  const raw = "Accept: application/vnd.github.raw+json";
  const path = `repos/${repo}/contents/.istack/risk.yaml`;
  const text = await gh(["api", "-H", raw, path]).catch(() => ""); // which has no rules, so all is high
  return async () => text;
}

/** Highest first. */
const LEVELS = ["high", "medium", "low"] as const;
export type RiskLevel = (typeof LEVELS)[number];

export const isLevel = (text: string | null): text is RiskLevel =>
  LEVELS.some((level) => level === text);
const higher = (a: RiskLevel, b: RiskLevel) => LEVELS.indexOf(a) < LEVELS.indexOf(b);

/** How many of a PR's files GitHub lists at most. */
export const MOST_FILES = 3000;

/** A file of a PR, as GitHub lists it. */
export interface ChangedFile {
  filename: string;
  previous_filename?: string;
  status: string;
  /** What names its content now, as git does. */
  sha?: string;
  /** How many lines changed, which GitHub always says: 0 for a binary file. */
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
 * (`file-drafts.sh`), and a leading `**` + `/` also matches at the root. Case doesn't count: on a Mac's disk a
 * new `Conductor/` is the `conductor/` that is there.
 */
function globPattern(glob: string): RegExp {
  const pattern = glob
    .replace(/[.+^$()|]/g, "\\$&")
    .replace(/\?/g, ".")
    .replace(/^\*\*\//, "(?:<any>/)?")
    .replace(/\*+/g, "<any>")
    .replaceAll("<any>", ".*");
  return new RegExp(`^${pattern}$`, "is");
}

/** `except` are the files that no high rule rates, each by its whole path. */
type PathRules = Record<RiskLevel, RegExp[]> & { except: string[] };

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

/** Not a glob: one would leave out a file that nobody thought of. */
function exception(text: string): string {
  const path = unquoted(text.trim());
  if (!path || UNSUPPORTED.test(path) || /[*?]/.test(path))
    throw new Error(`risk.yaml: except names one file, not "${path}"`);
  return path;
}

/** The items of a list, on its key's own line as `[a, b]` or one to a line under it. */
function itemsOf({ value, under }: Block): string[] {
  const inline = /^\[\s*(.*?)\s*\]$/.exec(value ?? "[]")?.[1];
  if (inline === undefined) throw new Error("risk.yaml: paths and except need a list");
  const items = under.map((line) => {
    const item = /^ *- (.+)$/.exec(uncomment(line.raw))?.[1];
    if (item === undefined) throw unread(line);
    return item;
  });
  return [...(inline ? inline.split(",") : []), ...items];
}

/** Each level's `paths:`; throws on anything it can't read, so that no rule is ever left out unseen. */
export function parseRiskRules(text: string): PathRules {
  const levels = blocks(blocks(yamlLines(text), 0).get("levels")?.under ?? [], 2);
  const unknown = [...levels.keys()].find((name) => !isLevel(name));
  if (unknown) throw new Error(`risk.yaml: there is no level "${unknown}"`);
  const paths = (level: RiskLevel) => {
    const list = blocks(levels.get(level)?.under ?? [], 4).get("paths");
    if (!list) throw new Error(`risk.yaml: level ${level} has no paths`);
    return itemsOf(list).map(pathRule);
  };
  const except = blocks(levels.get("high")?.under ?? [], 4).get("except");
  const rules = {
    ...{ high: paths("high"), medium: paths("medium"), low: paths("low") },
    except: except ? itemsOf(except).map(exception) : [],
  };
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
    const rated = level === "high" ? paths.filter((one) => !rules.except.includes(one)) : paths;
    const path = rated.find((one) => rules[level].some((rule) => rule.test(one)));
    if (path) return { level, raised: `it changes ${named(path)}, which is ${level} risk` };
  }
  return { level: null, raised: null };
}

/** A file whose content does nothing, though GitHub shows none of it. */
export const PICTURE_OR_FONT = /\.(?:png|jpe?g|gif|webp|avif|bmp|ico|icns|woff2?|ttf|otf|eot)$/i;
/** Git's name for the content of an empty file. */
export const EMPTY = "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391";

/** Whether GitHub shows fewer of a file's changed lines than it counts. */
export const isCut = ({ patch, changes = 0 }: ChangedFile) =>
  patch !== undefined && patch.split("\n").filter((line) => /^[-+]/.test(line)).length < changes;

/** Whether a PR changes what is in a file and GitHub doesn't show how: a big diff, or a binary file. */
function unshown(file: ChangedFile): boolean {
  const { filename, status, patch, changes, sha } = file;
  if (changes === undefined || harmless(filename)) return false;
  if (patch !== undefined) return isCut(file);
  if (changes > 0) return true;
  const brought = status === "added" || status === "modified";
  return brought && sha !== EMPTY && !PICTURE_OR_FONT.test(filename);
}

const unlisted = (files: ChangedFile[]) =>
  !files.length || files.length >= MOST_FILES || files.some((one) => !one.filename);

/** What GitHub leaves out of a PR's files, so that nobody can say what it does; null for nothing. */
export function leftOut(files: ChangedFile[]): string | null {
  if (unlisted(files)) return "GitHub doesn't list all the files it changes";
  const hidden = files.find(unshown);
  return hidden ? `GitHub doesn't show what it changes in ${named(hidden.filename)}` : null;
}

async function judged(files: ChangedFile[], from: Rules): Promise<ChangeRisk> {
  const high = (why: string): ChangeRisk => ({
    level: "high",
    raised: `${why}, so it counts as high risk`,
  });
  const left = leftOut(files);
  if (left && unlisted(files)) return high(left);
  const rules = await (typeof from === "string" ? readFile(from, "utf8") : from())
    .then(parseRiskRules)
    .catch(() => null);
  if (!rules) return high("the risk rules (.istack/risk.yaml) can't be read");
  const found = byFiles(files, rules);
  return found.level === "high" || !left ? found : high(left);
}

/** The risk of a change to `files` whose ticket is labelled `label`, by `rules`: the files can only raise it. */
export async function changeRisk(
  label: string | null,
  files: ChangedFile[],
  rules: Rules = RISK_FILE,
): Promise<ChangeRisk> {
  const found = await judged(files, rules);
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

/** A command and what it does, with the options that may stand between: `kubectl -n prod delete`. */
const command = (names: string, does: string) =>
  `\\b(?:${names})(?:\\s{1,9}-[^\\s;|&]{1,80}(?:\\s{1,9}[\\w./@*]{1,80})?){0,3}\\s{1,9}(?:${does})\\b`;
const act = (kind: string, ...patterns: string[]): [string, RegExp] => [
  kind,
  new RegExp(patterns.join("|"), "g"),
];
/** The home folder or a whole path of the machine, but what is only temporary or kept to be quick. */
const MACHINE_PATH =
  "(?:(?:~|\\$\\{?HOME\\}?)(?=[\\/\\s\"'`]|$)(?!\\/\\.cache\\b)|\\/(?=[\\w.*$]|\\s?(?:$|[\\n;&\"'`]))(?!(?:private\\/)?(?:tmp|var\\/(?:tmp|cache|lib\\/apt))\\b))";
/** The home folder as code has it, but what is kept there only to be quick. */
const NOT_CACHE = "(?![}\"'`,\\s/]{0,5}\\.cache\\b)";
const HOME =
  "(?:\\w{1,20}\\.)?(?:homedir\\(\\)|(?:process\\.)?env(?:\\.HOME\\b|\\[[\"']HOME[\"']\\]))";
/** `rm` as a shell has it: no other program's (`git rm`), and not an option (`--rm`). */
const RM = "(?<![-\\w.]|\\b(?:git|docker|npm|pnpm|yarn)\\s)rm";
const DELETES = "deletes data";
const MESSAGES = "messages other people";

/**
 * What a change's lines do that can't be undone, by the four kinds that always ask the user
 * (docs/plans/istack-plus-pstack.md). A net for the plain cases, not a proof: the PR's and the
 * ticket's Door lines are for the rest. Every gap is bounded, as a line may be very long.
 */
const FINAL: [string, RegExp][] = [
  act(
    DELETES,
    command("terraform", "destroy"),
    command("kubectl", "delete"),
    command("aws", "s3\\s{1,9}r[bm]"),
    command("gsutil", "r[bm]"),
    command("gh", "(?:repo|release)\\s{1,9}delete"),
    "\\bgh\\s{1,9}api\\s.{0,200}(?:-X|--method)[\\s=]?DELETE\\b(?!.{0,200}\\/(?:labels|assignees|reactions)\\b)",
    command("prisma", "migrate\\s{1,9}reset"),
    "\\bdropDatabase\\b|\\bdropdb\\b|\\b(?:flushall|flushdb|FLUSHALL|FLUSHDB)\\b",
    "\\bdrop_?(?:[Tt]able|[Cc]olumn|[Cc]ollection|[Ss]chema)s?(?:IfExists)?[\"'`]?\\s?\\(|\\bdrop_table\\s:",
    "\\bdeleteMany\\(\\s{0,9}(?:\\{\\s{0,9}\\}\\s{0,9})?\\)",
    "--force-reset\\b|--accept-data-loss\\b",
    `(?:${RM}(?:[ \\t]-[^\\s;|&<>#()]{1,40}){1,5}(?:[ \\t][^\\s;|&<>#()]{1,200}){0,9}?|(?<!\\/)${RM})[ \\t]["']?${MACHINE_PATH}`,
    `${RM}\\s-[^;\\n]{0,100}?[\\s({]${HOME}${NOT_CACHE}`,
    `\\bfind\\s["']?${MACHINE_PATH}[^;|\\n]{0,200}\\s-delete\\b`,
    `\\b(?:(?:rm|rmdir|unlink)(?:Sync)?|rimraf|rmtree|os\\.remove)\\(\\s{0,3}(?:(?:\\w{1,20}\\.){0,2}(?:join|resolve|expanduser)\\(\\s{0,3})?(?:["'\`]${MACHINE_PATH}|(?:\`\\$\\{)?(?:${HOME}|home(?:Dir)?\\b)${NOT_CACHE})`,
    "\\bgit\\b.{0,60}\\bpush\\b.{0,200}(?:[\"'\\s](?:--delete|-d)\\b|[\"'\\s]:[\\w$])",
  ),
  act(
    "deploys or publishes",
    command("npm|pnpm|yarn|cargo|poetry|changeset", "(?:run\\s{1,9})?publish"),
    command("npm|pnpm|yarn", "run\\s{1,9}deploy"),
    "\\b(?:pnpm|yarn)\\s{1,9}deploy\\b",
    "\\b(?:vercel|netlify|wrangler|fly|flyctl|firebase|railway|serverless|cdk|gcloud)\\s(?:.{0,60}\\s)?deploy\\b",
    "\\bvercel\\s.{0,60}--prod\\b|\\s--publish\\s{1,9}always\\b",
    command("terraform", "apply"),
    command("pulumi", "up"),
    command("kubectl", "apply"),
    command("helm", "install|upgrade"),
    command("docker", "(?:compose\\s{1,9})?push"),
    command("twine", "upload"),
    command("gem", "push"),
    command("gh", "(?:release\\s{1,9}create|workflow\\s{1,9}run)"),
    "\\bgh\\s{1,9}api\\s.{0,200}\\/(?:releases|dispatches)\\b.{0,100}\\s(?:-[fFX]|--(?:input|method|field|raw-field))\\b",
    "\\buses:\\s{0,9}[\\w./-]{0,80}(?:deploy|publish|gh-release)",
  ),
  act(
    "force-pushes",
    "\\bpush\\b.{0,200}(?:--force\\b|--mirror\\b|[\"'\\s]-f(?:[\"'\\s]|$))",
    "\\bgit\\b.{0,60}\\bpush\\b.{0,200}[\"'\\s](?:-[a-z]{0,3}f[a-z]{0,3}(?=[\"'\\s]|$)|\\+[\\w$])",
  ),
  act(
    MESSAGES,
    "\\b(?:hooks\\.slack\\.com|chat\\.postMessage|discord(?:app)?\\.com\\/api\\/webhooks|api\\.telegram\\.org)\\b",
    "\\bapi\\.(?:sendgrid|mailgun|twilio|postmarkapp|resend)\\.com\\b",
    "\\b(?:sendMail|SendEmailCommand|smtplib|issues\\.createComment)\\b|\\b(?:emails|sgMail|mailer)\\.send\\(",
    command("gh", "(?:issue|pr)\\s{1,9}(?:comment|review)|issue\\s{1,9}create"),
    "\\bgh\\s{1,9}api\\s.{0,200}\\/comments\\b.{0,100}\\s(?:-[fFX]|--(?:input|method|field|raw-field))\\b",
    "\\bgh\\s{1,9}api\\s.{0,200}(?:-X|--method)[\\s=]?POST\\b.{0,200}(?:\\/(?:comments|issues|reviews)\\b|\\bbody=)",
  ),
];
/** A table's name in SQL, or several: of up to three parts, each in quotes of any kind or none. */
const PART =
  '(?:\\\\?["`[][^"`\\]\\\\\\n]{1,100}\\\\?["`\\]]|[\\w$]{1,100}|\\$\\{[^}\\n]{1,80}\\})';
const TABLE = `(?:only\\s{1,9})?${PART}(?:\\.${PART}){0,2}`;
const TABLES = `${TABLE}(?:\\s?,\\s?${TABLE}){0,9}`;
/**
 * The same for SQL, in any case; `ROWS` is every row: a condition, on the next line too, is ordinary
 * work. "Truncate" is a common word, so in small letters it counts by what stands around it.
 */
const ROWS = `\\bdelete\\s{1,9}from\\s{1,9}${TABLE}["\`]?(?:\\s{0,9}(?:[;')]|--|$|returning\\b)|["\`]\\s{0,9}[;,)]|\\s?\\n(?!\\s{0,9}(?:\\+\\s{0,9}["'\`]\\s{0,9})?(?:where|using)\\b))`;
const KEPT_DATA = "constraint|index|key|primary|foreign|check|default|not|identity|expression";
const FINAL_SQL = [
  new RegExp(ROWS, "gi"),
  /\bdrop\s{1,9}(?:table|database|schema|column)\b|\btruncate\s{1,9}table\b/gi,
  new RegExp(`\\bTRUNCATE\\s{1,9}${TABLES}\\s{0,9}(?:;|$)`, "gm"),
  new RegExp(
    `\\btruncate\\s${TABLES}\\s(?:cascade|restrict|(?:restart|continue)\\sidentity)\\b`,
    "gi",
  ),
  new RegExp(`(?:\\(\\s?|\\bsql\\s?)["'\`]\\s?truncate\\s${TABLES}\\s?;?\\s?["'\`]`, "gi"),
  new RegExp(`^\\s?truncate\\s${TABLES}\\s?;`, "gim"),
  new RegExp(
    `\\balter\\stable\\s(?:if\\sexists\\s)?${TABLE}\\s[^;]{0,200}?\\bdrop\\s(?!(?:${KEPT_DATA})\\b)["\`[\\w]`,
    "gi",
  ),
];

/** Lines as one text, a shell's wrapped line in one piece. */
const joined = (lines: string[]) =>
  lines
    .map((line) => line.slice(1).replace(/\s+/g, " "))
    .join("\n")
    .replace(/ ?\\\n ?/g, " ");
/** A list of words that only `gh` is given, whatever the function here is called that runs it. */
const GH_LIST = /\[\s{0,3}["'`](?=(?:api|issue|pr|release|repo|workflow)\s)/g;
/** The same with a command's words in a list (`"git", ["push"`) as they would be typed. */
const typed = (text: string) =>
  text.replace(/["'`] ?, ?\n? ?(?:\[ ?\n? ?)?["'`]/g, " ").replace(GH_LIST, "gh ");

/** Each such act in the lines: its kind, and with it what is around it on its line. */
function finalActs(lines: string[]): [kind: string, words: string][] {
  const text = joined(lines);
  const find = (kind: string, pattern: RegExp, where: string) =>
    Array.from(where.matchAll(pattern), ({ 0: found, index }): [string, string] => {
      const [before = ""] = /[^\n]*$/.exec(where.slice(Math.max(0, index - 200), index)) ?? [];
      const end = index + found.length;
      const [after = ""] = /^[^\n]*/.exec(where.slice(end, end + 200)) ?? [];
      return [kind, `${before}${found}${after}`.trim()];
    });
  const commands = `${text}\n\n${typed(text)}`;
  return [
    ...FINAL_SQL.flatMap((pattern) => find(DELETES, pattern, text)),
    ...FINAL.flatMap(([kind, pattern]) => find(kind, pattern, commands)),
  ];
}

/**
 * What a part of a change, with the lines around it, does that can't be undone, or null: an act it has
 * and hadn't, word for word. So also one spread over lines, one that loses its condition, and one in
 * place of another.
 */
function newAct(part: string): string | null {
  const lines = part.split("\n").filter((line) => /^[-+ ]/.test(line));
  const had = new Map<string, number>();
  for (const one of finalActs(lines.filter((line) => !line.startsWith("+"))))
    had.set(String(one), (had.get(String(one)) ?? 0) + 1);
  for (const one of finalActs(lines.filter((line) => !line.startsWith("-")))) {
    const left = had.get(String(one)) ?? 0;
    if (!left) return one[0];
    had.set(String(one), left - 1);
  }
  return null;
}

/** What a file's change does that can't be undone, or null. */
function finalAct({ filename, patch }: ChangedFile): string | null {
  if (!patch || harmless(filename)) return null;
  // Never by `^` with `m`: to that, a carriage return in the middle of an added line ends it.
  const found = patch
    .split(/(?:^|\n)@@[^\n]*/)
    .map(newAct)
    .find(Boolean);
  return found ? `${named(filename)} ${found}` : null;
}

/** What may stand between the words of "one-way", or nothing. */
const GAP = "[-\\s\\u2010-\\u2015]?";
const FINAL_DOOR = new RegExp(
  `\\bone${GAP}way\\b|\\birreversib|\\bnot reversible|\\bcan(?:'t|\u2019t|not| not) be (?:undone|reversed)`,
  "i",
);
const TWO_WAY = new RegExp(`^\\W*two${GAP}way\\b(?!\\s*\\?)`, "i");
/** Both words where only two-way is meant: said so, or the choice of `BUILDER_RULES` not made yet. */
const ONLY_TWO_WAY = new RegExp(
  [
    `two${GAP}way,\\s+not\\s+one${GAP}way\\b`,
    "two-way \\(cheap to walk back\\) or one-way(?: \\(destroys something, or is\\s+hard to reverse\\))?",
  ].join("|"),
  "gi",
);
/** "Door" where an answer follows it (not "front door:", nor "two-way door:", which gave it): `Door:`, a table's cell, or alone or before a dash on its line. */
const DOOR_LABEL =
  /(?<!\bfront[\s-]|\btwo[-\s\u2010-\u2015]?way\s)\bdoor[\s#]*[:|=]|^[\W\d]*door[\s#]*(?:$|[-\u2010-\u2015]\s)/gi;

/** A line that isn't the last one wrapped: an empty one, a list's, a heading, a table's, or a Door line. */
const STARTS = /^\s*(?:$|[-+#|>]|\d+[.)])|^[\W\d]*door\b/i;

/** A text's lines that hold something, each with those it was wrapped onto. */
function unwrapped(text: string): string[] {
  const lines: string[] = [];
  let goesOn = false;
  for (const line of text.split(/\r?\n/)) {
    if (goesOn && !STARTS.test(line)) lines.push(`${lines.pop()} ${line}`);
    else if (line.trim()) lines.push(line);
    goesOn = !/^\s*(?:$|#)|\bdoor\W*$/i.test(line);
  }
  return lines;
}

/** What a line answers to "Door", with the line after it where that holds the answer. */
function doorAt(line: string, next = ""): { said: string; answers: string[] } {
  const answers = line.split(DOOR_LABEL).slice(1);
  const below = answers.at(-1)?.trim() === "" || line.trimStart().startsWith("#");
  if (!below) return { said: line, answers };
  return { said: `${line} ${next}`, answers: answers.map((one) => one.trim() || next) };
}

/**
 * What a ticket or PR says of its change that can't be undone, by the lines that say it. It only errs to
 * yes: any line with the word "door" that also says one-way or irreversible, wherever in it, and any
 * answer to `Door:` that isn't plainly two-way. Only `two-way, not one-way` may name both.
 */
export function saysOneWay(text: string | null | undefined): string[] {
  const lines = unwrapped((text ?? "").replace(/[*_`~]/g, "").replace(ONLY_TWO_WAY, "two-way"));
  return lines.flatMap((line, at) => {
    if (!/\bdoor\b/i.test(line)) return [];
    const { said, answers } = doorAt(line, lines[at + 1]);
    const final = FINAL_DOOR.test(said) || answers.some((one) => !TWO_WAY.test(one));
    return final ? [said.trim()] : [];
  });
}

/** What a change is judged by, as GitHub shows it now. */
export interface Undoable {
  /** The ticket's text: as the user approved it, and as it is now. */
  tickets: (string | null | undefined)[];
  /** The PR's description. */
  body: string | null | undefined;
  files: ChangedFile[];
}

/** Why a change can't be undone, by what is said of it and what its lines do, or null. */
export const whyFinal = ({ tickets, body, files }: Undoable): string | null =>
  (tickets.some((text) => saysOneWay(text).length) && "its ticket says so") ||
  (saysOneWay(body).length && "its pull request says so") ||
  files.map(finalAct).find(Boolean) ||
  null;

/**
 * Why a PR's change can't be undone, in plain words, or null when nothing says so. Such a change
 * always waits for the user, whatever else is on: every way of merging by itself asks this. The
 * first reason found is kept for good, so a later edit to the ticket, the PR or its files doesn't
 * lower it; the user lowers it by merging it.
 */
export function cantBeUndone(
  store: TicketStore,
  { repo, pr }: { repo: string; pr: number },
  change: Undoable,
): string | null {
  const kept = store.oneWay(repo, pr);
  if (kept) return kept;
  const why = whyFinal(change);
  if (why) store.setOneWay(repo, pr, why);
  return why;
}
