// A fake GitHub for conductor tests: a set of issues, and the `gh` calls sync makes against it.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Gh } from "../engine/src/gh.ts";

export interface FakeIssue {
  number: number;
  title: string;
  labels: string[];
  state: "OPEN" | "CLOSED";
  createdAt: string;
  /** When it was closed, for the cleanup's `gh issue view`. */
  closedAt?: string;
}

export type FakeWorld = Map<number, FakeIssue>;

export function issue(number: number, labels: string[], overrides: Partial<FakeIssue> = {}) {
  return {
    number,
    title: `Issue ${number}`,
    labels,
    state: "OPEN",
    createdAt: "2026-12-01T00:00:00Z",
    ...overrides,
  } satisfies FakeIssue;
}

export function world(...issues: FakeIssue[]): FakeWorld {
  return new Map(issues.map((one) => [one.number, one]));
}

const asJson = (one: FakeIssue) => ({ ...one, labels: one.labels.map((name) => ({ name })) });

export const FAKE_REPO = "owner/repo";

/** Which `gh` command a call is, such as "issue view"; it must name `repo` last. */
export function commandFor(repo: string, args: readonly string[]): string {
  if (args.slice(-2).join(" ") !== `-R ${repo}`) {
    throw new Error(`gh call without -R ${repo} last: gh ${args.join(" ")}`);
  }
  return args.slice(0, 2).join(" ");
}

/**
 * Answers `gh issue list --label status:triage --state open` and `gh issue view <n>`, which fails
 * as gh does for an issue not in the world (deleted). Every call must end `-R <repo>`, so gh's
 * working folder never matters.
 */
export function fakeGh(github: () => FakeWorld, calls: string[][] = [], repo = FAKE_REPO): Gh {
  return async (args) => {
    calls.push(args);
    const command = commandFor(repo, args);
    if (command === "issue list") {
      const open = [...github().values()].filter(
        (one) => one.state === "OPEN" && one.labels.includes("status:triage"),
      );
      return JSON.stringify(open.map(asJson));
    }
    if (command !== "issue view") throw new Error(`unexpected gh call: ${args.join(" ")}`);
    const viewed = github().get(Number(args[2]));
    if (viewed) return JSON.stringify(asJson(viewed));
    throw new Error(
      `GraphQL: Could not resolve to an issue or pull request with the number of ${args[2]}.`,
    );
  };
}

/** For engines in tests that never sync: any gh call fails the test. */
export const ghUnused: Gh = async (args) => {
  throw new Error(`this test expects no gh call, got: gh ${args.join(" ")}`);
};

/**
 * Puts a fake `gh` in `bin` for a process to find on PATH (the app's engine, in e2e tests). It
 * answers as `fakeGh` does for `repo`, from the issues in `worldFile`, read on every call, so a
 * test changes GitHub by rewriting that file (`writeWorld`).
 */
export async function fakeGhBin(bin: string, worldFile: string, repo: string): Promise<void> {
  const cli = join(import.meta.dirname, "github-fake-cli.ts");
  const run = [process.execPath, cli, worldFile, repo].map((arg) => JSON.stringify(arg));
  await mkdir(bin, { recursive: true });
  await writeFile(join(bin, "gh"), `#!/bin/sh\nexec ${run.join(" ")} "$@"\n`, { mode: 0o755 });
}

export const writeWorld = (worldFile: string, ...issues: FakeIssue[]) =>
  writeFile(worldFile, JSON.stringify(issues));
