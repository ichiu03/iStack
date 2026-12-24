// What a PR loosens: a limit that lets more through, a rule turned off, a check or a test that is
// skipped, deleted or can't fail any more, a comment that silences one. Which files hold checks is the
// test-change guard's own rule (`protectedChanges`), never a second list. It reads GitHub's list of the
// PR's files, so its lines and not its code: whatever it can't tell to be stricter counts as looser, and
// a loosening in a check's logic is the reviewer's to find (docs/architecture.md, "Loosened checks").
import { basename, dirname } from "node:path/posix";
import { bare, blocksOf, type Changed, type Looser, type PrFile } from "./loosened-diff.ts";
import { codeLooser, rulesLooser, silenced, workflowLooser } from "./loosened-others.ts";
import { ignoreLooser, settingsLooser } from "./loosened-settings.ts";
import { testsLooser } from "./loosened-tests.ts";
import { protectedChanges } from "./test-guard.ts";

/** A check a PR loosens, for the user to read. */
export interface Loosened {
  /** Which, in plain words, with the setting where there is one: "the code style check (…)". */
  check: string;
  file: string;
  /** What it was, and what the PR makes it: a value, a line of the file, or words. */
  before: string;
  after: string;
}

/** git's letter for how GitHub says a file changed; any other is a change of its kind (`T`). */
const LETTER: Record<string, string> = {
  ...{ added: "A", modified: "M", removed: "D", renamed: "R100", copied: "C100" },
};
export const letterOf = ({ status }: PrFile) => LETTER[status] ?? "T";

/** A PR's files as `git diff --name-status -z` lists them, which is what the guard's rule reads. */
export const nameStatus = (files: PrFile[]): string =>
  files
    .map((file) => {
      const { filename, previous_filename = filename } = file;
      const letter = letterOf(file);
      const paths = /^[RC]/.test(letter) ? [previous_filename, filename] : [filename];
      return `${[letter, ...paths].join("\0")}\0`;
    })
    .join("");

/** What a file that holds checks is called, and how a change to it is read. */
interface Kind {
  files: RegExp;
  name: string | ((path: string) => string);
  judge: (changed: Changed) => Looser[];
  /** One in a folder stands in for the project's own there. */
  nearest?: true;
}

const KINDS: Kind[] = [
  {
    files: /\.(?:test|spec)\.[cm]?[jt]sx?$|(?:^|\/)test-[^/]*\.sh$/,
    name: (path) => `the tests in ${basename(path)}`,
    judge: testsLooser,
  },
  {
    files: /(?:^|\/)\.(?:git)?ignore$/,
    ...{ name: "the files every check looks at", judge: ignoreLooser, nearest: true },
  },
  {
    files: /(?:^|\/)\.?biome\.jsonc?$/,
    ...{ name: "the code style check", judge: settingsLooser, nearest: true },
  },
  {
    files: /(?:^|\/)(?:ts|js)config[^/]*\.json$/,
    ...{ name: "the type check", judge: settingsLooser, nearest: true },
  },
  { files: /^\.jscpd\.json$/, name: "the duplicate code check", judge: settingsLooser },
  { files: /^(?:vitest|playwright)\.config/, name: "the tests' settings", judge: settingsLooser },
  { files: /^package\.json$/, name: "the project's commands", judge: settingsLooser },
  { files: /^\.istack\/agents/, name: "the limits on agents", judge: settingsLooser },
  {
    files: /^\.istack\/prices/,
    ...{ name: "the prices the money limits count in", judge: settingsLooser },
  },
  { files: /^\.istack\/risk/, name: "the risk rules", judge: settingsLooser },
  {
    files: /^\.github\//,
    name: (path) => `GitHub's checks (${basename(path)})`,
    judge: workflowLooser,
  },
  {
    files:
      /(?:^|\/)(?:AGENTS|REVIEW|CLAUDE(?:\.local)?)\.md$|^\.claude\/skills\/(?:verify-istack|try-it)\//,
    ...{ name: "the rules agents work under", judge: rulesLooser },
  },
  {
    files: /(?:^|\/)(?:\.npmrc|pnpm-workspace\.yaml|\.mcp\.json|settings[^/]*\.json)$/,
    ...{ name: "the settings agents and packages run with", judge: settingsLooser },
  },
  { files: /^ci\/(?!test\/).*\.[jt]s$/, name: "the checks' own code", judge: codeLooser },
  {
    files: /^(?:engine\/src|\.claude)\/.*\.(?:ts|sh)$/,
    ...{ name: "the code that limits and judges agents", judge: codeLooser },
  },
];

const kindOf = (path: string) => KINDS.find(({ files }) => files.test(path));
const nameOf = ({ name }: Kind, path: string) => (typeof name === "string" ? name : name(path));

/** Whether the guard holds a file, so that nobody changes or deletes it without the user. */
const isGuarded = (path: string) =>
  protectedChanges(nameStatus([{ filename: path, status: "removed" }])).length > 0;

/** `the code style check (maxAllowedComplexity)`; the brackets of a name that has some hold both. */
const withPart = (check: string, part?: string) => {
  if (!part) return check;
  return check.endsWith(")") ? `${check.slice(0, -1)} ${part})` : `${check} (${part})`;
};

/** That a file's checks are gone, or run nowhere any more; null while they are still there. */
function lost(kind: Kind, one: PrFile): Loosened | null {
  const { filename, previous_filename, status } = one;
  const file = previous_filename ?? filename;
  const gone = { check: nameOf(kind, file), file, before: "there" };
  if (status === "removed")
    return kind.judge === ignoreLooser ? null : { ...gone, after: "deleted" };
  if (letterOf(one) === "T") return { ...gone, after: "a link, or a file of another kind" };
  const kept = status !== "renamed" || (kindOf(filename) === kind && isGuarded(filename));
  return kept ? null : { ...gone, after: `moved to ${filename}` };
}

/** Whether the whole file of a check is gone, by deleting or moving it or making a link of it. */
export function isLost(one: PrFile): boolean {
  const kind = kindOf(one.previous_filename ?? one.filename);
  return kind !== undefined && lost(kind, one) !== null;
}

/** What a PR does to a file that holds checks. */
function inChecks(one: PrFile, put: ReadonlySet<string>): Loosened[] {
  const { filename: file, previous_filename, status } = one;
  const kind = kindOf(previous_filename ?? file);
  if (!kind || protectedChanges(nameStatus([one])).length === 0) return [];
  if (status === "added" || status === "copied") {
    const after = `settings of its own for ${dirname(file)}/`;
    const own = { check: nameOf(kind, file), file, before: "the project's own settings", after };
    return kind.nearest ? [own] : [];
  }
  const gone = lost(kind, one);
  if (gone) return [gone];
  return kind.judge({ file, blocks: blocksOf(one.patch), put }).map((looser) => ({
    check: withPart(looser.check ?? nameOf(kind, file), looser.part),
    ...{ file, before: looser.before, after: looser.after },
  }));
}

const CODE = /\.(?:[cm]?[jt]sx?|json[c5]?|ya?ml|sh|css|html)$/;

/** What stands for the check where GitHub doesn't show what a file changes. */
export const HIDDEN = "every check";

/** The comments in a file that silence a check, or that GitHub doesn't show whether there are any. */
function silencedIn({ filename: file, status, patch, changes }: PrFile): Loosened[] {
  if (!CODE.test(file) || file === "pnpm-lock.yaml" || status === "removed") return [];
  if (patch === undefined && changes) {
    const after = "GitHub doesn't show what changes, so a silenced check in it can't be ruled out";
    return [{ check: HIDDEN, file, before: "looks at it", after }];
  }
  return silenced({ blocks: blocksOf(patch) }).map(({ check = "", before, after }) => ({
    ...{ check, file, before, after },
  }));
}

/** The checks a PR with these files loosens; none when it loosens nothing that can be seen. */
export function loosened(files: PrFile[]): Loosened[] {
  const put = new Set(
    files.flatMap(({ patch }) => blocksOf(patch).flatMap((block) => block.put.map(bare))),
  );
  return files.flatMap((file) => [...inChecks(file, put), ...silencedIn(file)]);
}
