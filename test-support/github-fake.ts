// A fake GitHub for conductor tests: a set of issues, and the `gh` calls sync makes against it.
import type { Gh } from "../engine/src/gh.ts";

export interface FakeIssue {
  number: number;
  title: string;
  labels: string[];
  state: "OPEN" | "CLOSED";
  createdAt: string;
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

/**
 * Answers `gh issue list --label status:triage --state open` and `gh issue view <n>`, which fails
 * as gh does for an issue not in the world (deleted). Every call must end `-R owner/repo`, so gh's
 * working folder never matters.
 */
export function fakeGh(github: () => FakeWorld, calls: string[][] = []): Gh {
  return async (args) => {
    calls.push(args);
    if (args.slice(-2).join(" ") !== `-R ${FAKE_REPO}`) {
      throw new Error(`gh call without -R ${FAKE_REPO} last: gh ${args.join(" ")}`);
    }
    const command = args.slice(0, 2).join(" ");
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
