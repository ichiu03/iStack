// The golden set (`bench/golden/<id>/`): frozen tickets from this repo's history, each with the
// tests its real PR added, held back. See bench/golden/README.md for the format.
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";

export type GoldenCase = {
  id: string;
  /** The case's folder, holding meta.yaml, ticket.md and hidden-tests.patch. */
  dir: string;
  sourcePr: number;
  sourceIssue: number;
  /** The merge base the PR was cut from: every arm starts here. */
  baseCommit: string;
  /** The PR's merge commit. */
  fixCommit: string;
  type: string;
  risk: string;
  size: string;
  complexity: string;
  frozen: string;
  /** Shell commands, run from the checkout root after the patch is applied. */
  hiddenTests: string[];
  /** Full names of base-suite tests that flake; they're left out of the suite runs. */
  flakyTests: string[];
};

const SCALARS = [
  "id",
  "source_pr",
  "source_issue",
  "base_commit",
  "fix_commit",
  "type",
  "risk",
  "size",
  "complexity",
  "frozen",
] as const;

type Meta = { scalars: Map<string, string>; lists: Map<string, string[]> };

/**
 * meta.yaml's fixed shape: `key: value` lines and `key:` lists of `  - item` lines. Whole-line
 * comments only, so a value may hold " #".
 */
export function parseMeta(text: string, file: string): Meta {
  const meta: Meta = { scalars: new Map(), lists: new Map() };
  let list: string[] | undefined;
  for (const [index, raw] of text.split("\n").entries()) {
    if (/^\s*(#.*)?$/.test(raw)) continue;
    const item = /^ {2}- (.+)$/.exec(raw);
    const pair = /^([a-z_]+):(?: +(.*\S))? *$/.exec(raw);
    if (item && list) {
      list.push(item[1] as string);
    } else if (pair) {
      list = metaPair(meta, pair[1] as string, pair[2]);
    } else {
      throw new Error(`${file} line ${index + 1}: can't read "${raw.trim()}"`);
    }
  }
  return meta;
}

/** Stores `key: value`, or starts the list `key:` and returns it for the items that follow. */
function metaPair(meta: Meta, key: string, value: string | undefined): string[] | undefined {
  if (value !== undefined) {
    meta.scalars.set(key, value);
    return undefined;
  }
  const list: string[] = [];
  meta.lists.set(key, list);
  return list;
}

function positive(file: string, key: string, value: string): number {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number <= 0)
    throw new Error(`${file}: ${key} must be a number`);
  return number;
}

function commit(file: string, key: string, value: string): string {
  if (!/^[0-9a-f]{40}$/.test(value)) throw new Error(`${file}: ${key} must be a full commit id`);
  return value;
}

/** Reads and checks one case folder; throws naming the file and the field that's wrong. */
export async function readCase(dir: string): Promise<GoldenCase> {
  const file = join(dir, "meta.yaml");
  const { scalars, lists } = parseMeta(await readFile(file, "utf8"), file);
  const get = (key: (typeof SCALARS)[number]) => {
    const value = scalars.get(key);
    if (value === undefined) throw new Error(`${file}: ${key} is missing`);
    return value;
  };
  const hiddenTests = lists.get("hidden_tests") ?? [];
  if (hiddenTests.length === 0) throw new Error(`${file}: hidden_tests lists no command`);
  for (const name of ["ticket.md", "hidden-tests.patch"]) {
    await stat(join(dir, name)).catch(() => {
      throw new Error(`${dir}: ${name} is missing`);
    });
  }
  return {
    id: get("id"),
    dir,
    sourcePr: positive(file, "source_pr", get("source_pr")),
    sourceIssue: positive(file, "source_issue", get("source_issue")),
    baseCommit: commit(file, "base_commit", get("base_commit")),
    fixCommit: commit(file, "fix_commit", get("fix_commit")),
    type: get("type"),
    risk: get("risk"),
    size: get("size"),
    complexity: get("complexity"),
    frozen: get("frozen"),
    hiddenTests,
    flakyTests: lists.get("flaky_tests") ?? [],
  };
}

/** Every case under root (the folders holding a meta.yaml), sorted by id. */
export async function readCases(root: string): Promise<GoldenCase[]> {
  const entries = await readdir(root, { withFileTypes: true });
  const dirs = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(root, entry.name));
  const withMeta = [];
  for (const dir of dirs) {
    if (await stat(join(dir, "meta.yaml")).catch(() => null)) withMeta.push(dir);
  }
  const cases = await Promise.all(withMeta.sort().map(readCase));
  for (const one of cases) {
    if (join(root, one.id) !== one.dir)
      throw new Error(`${one.dir}: id must match the folder name`);
  }
  return cases;
}
