// What the user can see of a pull request (ToSee), read from the "Evidence" and "Done criteria and
// proof" sections of its own description: steps to click, commands with what they print, and a check
// from before and after. The text is untrusted: it is made plain and cut short here, shown only as
// text, and never run.
import type { EvidencePage, Proof, ShownRun, ToSee, TryStep } from "../api.ts";
import { forRepo, type Gh } from "../gh.ts";
import { plain } from "../review/plain.ts";
import { MOST_CLICKS } from "./notes.ts";

/** What works in the sample app whatever the change is, for when nobody wrote steps for it. */
export const PLAIN_STEPS: TryStep[] = [
  {
    do: "Click “Fix a typo in the README”, then approve it.",
    see: "After a few seconds it leaves “Needs you” and a pretend agent starts on it.",
  },
  {
    do: "Type a request to Alfred in the bar at the bottom.",
    see: "He asks one question or shows a draft. Nothing is filed for real.",
  },
  {
    do: "Open Settings and pick another look.",
    see: "The whole window changes, and nothing is missing from it.",
  },
];

/** The same for a web app in another repo, whatever it is. */
export const WEB_STEPS: TryStep[] = [
  {
    do: "Look at the page it opens on.",
    see: "The app, with nothing missing and no error on it.",
  },
  {
    do: "Click your way to each of its main pages, and back.",
    see: "Each one opens, with something on it.",
  },
  {
    do: "Add or change something, then reload the page.",
    see: "What you did is still there.",
  },
];

const MOST_SHOWN = 3;
const MOST_OUTPUT = 1500;
/** The most of a description that is read, in lines and in characters of each. */
const MOST_LINES = 2000;
const MOST_LINE = 2000;

type When = "before" | "after" | null;

/** Some words of the description, and the code block that follows them, if one does. */
interface Entry {
  when: When;
  words: string;
  block: string[] | null;
}

const FENCE = /^\s*(`{3,}|~{3,})/;
const HEADINGS = /^##\s+(?:evidence|done criteria and proof)\s*$/i;
const ITEM = /^\s*(?:[-*+]|\d{1,3}[.)])\s+(?:\[[ xX]\]\s+)?/;
/** "**Before:**" and "**After:**", which may stand anywhere in a line, or a heading that says it. */
const WHEN = /\*\*(before|after)(?:\s?\([^()*]{0,60}\))?:?\*\*:?/gi;
const WHEN_HEADING = /^#{3,6}\s+(before|after)\b.*$/i;

/** The fence after `line`: opened, closed, or as it was. */
function fenceAfter(line: string, fence: string | null): string | null {
  const mark = FENCE.exec(line)?.[1];
  if (!mark) return fence;
  if (fence === null) return mark;
  const closes = mark[0] === fence[0] && mark.length >= fence.length && line.trim() === mark;
  return closes ? null : fence;
}

/** The lines under the two headings, code blocks included, each with whether it is in one. */
function* sectionLines(body: string): Generator<{ line: string; code: boolean; mark: boolean }> {
  const text = body.replace(/\r\n?/g, "\n").split("\n", MOST_LINES);
  let fence: string | null = null;
  let within = false;
  for (const whole of text) {
    const line = whole.slice(0, MOST_LINE);
    const next = fenceAfter(line, fence);
    if (fence === null && /^#{1,2}\s/.test(line)) within = HEADINGS.test(line.trim());
    else if (within) yield { line, code: fence !== null, mark: next !== fence };
    fence = next;
  }
}

/** Collects the entries of a description, line by line. */
class Entries {
  readonly all: Entry[] = [];

  #start(when: When, words: string): void {
    this.all.push({ when, words, block: null });
  }

  /** A block after another belongs to the same time as that one. */
  block(): void {
    const last = this.all.at(-1);
    if (last?.block !== null) this.#start(last?.when ?? null, "");
    const entry = this.all.at(-1);
    if (entry) entry.block = [];
  }

  code(line: string): void {
    this.all.at(-1)?.block?.push(line);
  }

  text(line: string): void {
    // words, "Before", words, "After", words
    const parts = line.replace(WHEN_HEADING, "**$1**").split(WHEN);
    const [first = "", ...labelled] = parts;
    if (ITEM.test(first) || /^#/.test(first)) this.#start(null, first.replace(ITEM, ""));
    else if (first.trim()) this.#add(first);
    for (let i = 0; i < labelled.length; i += 2) {
      const when = labelled[i]?.toLowerCase() === "before" ? "before" : "after";
      this.#start(when, labelled[i + 1] ?? "");
    }
  }

  /** More words of the last entry; after its block they are about something else. */
  #add(words: string): void {
    const last = this.all.at(-1);
    if (last?.block === null) last.words = `${last.words} ${words}`;
    else this.#start(null, words);
  }
}

/** The text without HTML comments: the template's hints aren't the PR's words. */
const withoutComments = (body: string) =>
  body
    .split("<!--")
    .map((part, i) => {
      if (i === 0) return part;
      const end = part.indexOf("-->");
      return end < 0 ? "" : part.slice(end + 3);
    })
    .join("");

function entriesOf(body: string): Entry[] {
  const entries = new Entries();
  for (const { line, code, mark } of sectionLines(withoutComments(body))) {
    if (mark && !code) entries.block();
    else if (code && !mark) entries.code(line);
    else if (!code) entries.text(line);
  }
  return entries.all;
}

/** Words without their marks, on one line. */
const bare = (text: string, max = 300) =>
  plain(
    text
      .replace(/\*\*|`/g, "")
      .replace(/\s+/g, " ")
      .trim(),
    max,
  );

const output = (lines: string[]) => plain(lines.join("\n").trim(), MOST_OUTPUT, true);

/** "$ pnpm ledger report", as a terminal shows it. */
const PROMPT = /^\s*\$\s+(\S.*)$/;
const COMMAND = /^(?:pnpm|npm|npx|node|git|gh|bash|sh|curl|istack|\.\.?\/)(?=\s|\S)/;

/** The command the words name last, as "`pnpm ledger report`" does. */
function namedCommand(words: string): string | null {
  const spans = [...words.matchAll(/`([^`]{2,300})`/g)].map((match) => match[1]?.trim() ?? "");
  return spans.findLast((span) => COMMAND.test(span) && span.includes(" ")) ?? null;
}

/** Each command a block shows with what it printed; without a prompt in it, the one the words name. */
function runsIn({ words, block }: Entry): ShownRun[] {
  const runs: { command: string | null; lines: string[] }[] = [];
  for (const line of block ?? []) {
    const typed = PROMPT.exec(line)?.[1];
    if (typed) runs.push({ command: typed, lines: [] });
    else if (runs.length) runs.at(-1)?.lines.push(line);
    else runs.push({ command: namedCommand(words), lines: [line] });
  }
  return runs.map(({ command, lines }) => ({
    command: command && plain(command),
    output: output(lines),
  }));
}

/** An entry as one run: what its block shows, else its own words. */
function asRun(entry: Entry): ShownRun | null {
  const [first] = runsIn(entry);
  if (first) return first;
  const words = bare(entry.words, MOST_OUTPUT);
  return words ? { command: null, output: words } : null;
}

/** What only checks the code: its output proves something, but it isn't what the user would type. */
const CHECKS = /(?:^|[\s:/])(?:test|tests|e2e|vitest|playwright|lint|dupes|tsc|biome|jscpd)\b/;

/** The commands to type: those shown as they are now, not as they were, with what they print. */
const typed = (entries: Entry[]): ShownRun[] =>
  entries
    .filter((entry) => entry.when !== "before")
    .flatMap(runsIn)
    .filter((run) => run.command !== null && !CHECKS.test(run.command) && run.output)
    .slice(0, MOST_SHOWN);

/** Each "Before" with the "After" that follows it; one without the other has null in its place. */
function pairs(entries: Entry[]): ToSee["checks"] {
  const found: ToSee["checks"] = [];
  for (const entry of entries) {
    const run = entry.when && asRun(entry);
    if (!run) continue;
    const last = found.at(-1);
    if (entry.when === "before") found.push({ before: run, after: null, confirmed: false });
    else if (last?.before && !last.after) last.after = run;
    else found.push({ before: null, after: run, confirmed: false });
  }
  return found.slice(0, MOST_SHOWN);
}

const ACTION =
  /^(?:click|press|open|type|choose|pick|select|drag|hover|scroll|switch|turn|close|quit|go to|tick)\b/i;
const THEN =
  /\s*(?:→|->|=>)\s*|[.,;:]?\s+(?:you should(?: then)? see|you(?:'ll| will) see|expect)\b:?\s+/i;

/** "Press Try it. You should see: a sample window." as a step; null for anything else. */
function step({ words }: Entry): TryStep | null {
  const said = bare(words, 600);
  const then = ACTION.test(said) ? THEN.exec(said) : null;
  if (!then) return null;
  const see = said.slice(then.index + then[0].length);
  if (!see) return null;
  return { do: said.slice(0, then.index), see: see.charAt(0).toUpperCase() + see.slice(1) };
}

/** The steps the description itself gives, at most three. */
export const ownSteps = (body: string): TryStep[] =>
  entriesOf(body)
    .flatMap((entry) => step(entry) ?? [])
    .slice(0, MOST_CLICKS);

/** A file the app is made of, so the change may show in its window. */
const inApp = (file: string) => /^app\/(?!test\/)/.test(file);
/** A file of a web app's repo that nobody sees in the app: its tests, its docs and what GitHub runs. */
const aside = (file: string) =>
  /(?:^|\/)(?:tests?|__tests__|e2e|docs|\.github)\/|\.(?:test|spec)\.\w+$|\.md$/.test(file);
/** `gh pr view` lists no more files than this, so a change this big may touch the app unseen. */
const FILES_LISTED = 100;

const NOTHING = { steps: [], own: false, runs: [], checks: [], missing: null, risk: null };

/** The same of one that changes its app: its own steps, or ones for any change. */
function appToSee(body: string, risk: string, web: boolean): ToSee {
  const steps = ownSteps(body);
  const own = steps.length > 0;
  const missing = own
    ? null
    : "Its pull request doesn't say what to click for this change. These only show that the app still works.";
  const plainSteps = web ? WEB_STEPS : PLAIN_STEPS;
  const see = { ...NOTHING, steps: own ? steps : plainSteps, own, missing, risk };
  return { ...see, kind: "app", ...(web && { web }) };
}

/**
 * What to see of the pull request with this description that changes these files; `web`: its repo is a web
 * app, and not iStack. Without `risk` it has no app that could be opened.
 */
export function toSee(body: string, files: string[], risk: string | null, web = false): ToSee {
  const shows = web ? (file: string) => !aside(file) : inApp;
  if (risk !== null && (files.some(shows) || files.length >= FILES_LISTED))
    return appToSee(body, risk, web);
  const entries = entriesOf(body);
  const runs = typed(entries);
  if (runs.length) return { ...NOTHING, kind: "command", runs };
  const checks = pairs(entries);
  return { ...NOTHING, kind: "check", checks, missing: gapIn(checks) };
}

/** A command that runs tests and nothing else: names and flags follow, and no other program. */
const TESTS =
  /^pnpm (?:(?:run |exec )?(?:test|e2e|vitest run|vitest|playwright test))(?: [\w./:@=-]+)*$/;

/**
 * Whether GitHub ran the test that this check names, on the pull request's commit, and it passed: a
 * proof on the done check's page says so of that very file, or of a whole command.
 */
function ranByCi({ before, after }: ToSee["checks"][number], page: EvidencePage): boolean {
  const command = after?.command ?? before?.command ?? "";
  if (!TESTS.test(command)) return false;
  const named = ({ kind, name }: Proof) =>
    kind === "test" ? command.split(" ").includes(name) : kind === "ci" && name === command;
  return page.criteria.flatMap((one) => one.proof).some((proof) => proof.ok && named(proof));
}

/** The same, with the checks that GitHub ran too marked so. */
export const confirm = (see: ToSee, page: EvidencePage): ToSee => ({
  ...see,
  checks: see.checks.map((check) => ({ ...check, confirmed: ranByCi(check, page) })),
});

/** What the checks shown leave out. */
function gapIn(checks: ToSee["checks"]): string | null {
  if (!checks.length) {
    return "There is nothing to look at, and its pull request doesn't show a check from before and after.";
  }
  if (checks.some((one) => one.before && one.after)) return null;
  const side = checks.some((one) => one.before) ? "after" : "before";
  return `Its pull request doesn't show the check from ${side} the change.`;
}

/** The same, read from GitHub. When that fails, it says so: the rest of the page still stands. */
export async function readToSee(
  gh: Gh,
  repo: string,
  pr: number,
  risk: string | null,
  web = false,
): Promise<ToSee> {
  try {
    const shown = await forRepo(gh, repo)(["pr", "view", String(pr), "--json", "body,files"]);
    const { body, files } = JSON.parse(shown) as { body: string; files: { path: string }[] };
    return toSee(
      body,
      files.map((file) => file.path),
      risk,
      web,
    );
  } catch (error) {
    return unread(pr, error as Error);
  }
}

/** What is shown, and no button, when GitHub couldn't be read. */
export function unread(pr: number, error: Error): ToSee {
  console.error(`istack engine: what PR #${pr} changes: ${error.message}`);
  const missing = "iStack couldn't read from GitHub what its pull request changes.";
  return { ...NOTHING, kind: "check", missing };
}
