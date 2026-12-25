// The window's e2e tests with iStack on two repos (e2e/repos.spec.ts): iStack's own and another one, both
// pretend, each with its own GitHub in a folder of its own, and one real engine that works on both. What each
// GitHub is asked to write is kept there, so a test sees which of them a press reached.
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ClaudeTurn } from "./alfred-claude-cli.ts";
import { writeWorld } from "./github-fake.ts";
import { greenWorld } from "./pr-fake.ts";
import { windowGhBin } from "./window-gh-cli.ts";
import { REGISTRY, type RunIssue } from "./worker-fake.ts";

export const DEMO = "octo/demo";

/** What this needs of a window's world (e2e/window.ts, Shown). */
interface World {
  file(name: string): string;
  readonly w: { origin: string; bin: string };
  readonly env: Record<string, string>;
}

export interface TwoRepos {
  own?: string;
  second: string;
  /** Each one's open issues. */
  issues?: { own?: RunIssue[]; second?: RunIssue[] };
  /** Whether the second is on in the settings; it is when not said. */
  on?: boolean;
  /** GitHub refuses the second one: iStack can't work there. */
  refused?: boolean;
  /** What Alfred comes back with, in either repo, first to last. */
  alfred?: ClaudeTurn[];
}

const cli = (name: string, ...args: string[]) =>
  [process.execPath, join(import.meta.dirname, name), ...args].map((one) => `'${one}'`).join(" ");

const LABELS = [
  ...["status:triage", "type:docs", "type:feature", "risk:low", "risk:medium", "risk:high"],
  ...["complexity:low", "complexity:medium", "size:S", "size:M"],
];

/** One repo's GitHub, in the folder `at`; its `gh` is in there too. */
async function github(s: World, at: string, repo: string, issues: RunIssue[]): Promise<void> {
  const file = (name: string) => s.file(join(at, name));
  await mkdir(s.file(at));
  await cp(s.w.origin, s.file(`origins/${repo}.git`), { recursive: true });
  await writeWorld(file("world.json"), ...issues);
  await writeFile(file("prs.json"), "{}");
  await writeFile(file("proof.json"), JSON.stringify(greenWorld(repo)));
  await writeFile(file("gh-calls.jsonl"), "");
  const world = { issues: [], labels: LABELS, private: false };
  await writeFile(file("github.json"), JSON.stringify(world));
  const files = { issues: file("world.json"), prs: file("prs.json"), proof: file("proof.json") };
  await windowGhBin(s.file(at), files, repo);
}

/** Makes `s` a window on two repos, before it opens. */
export async function twoRepos(s: World, setup: TwoRepos) {
  const { own = DEMO, second, issues = {}, on = true, refused = false, alfred = [] } = setup;
  await github(s, "own", own, issues.own ?? []);
  await github(s, "second", second, issues.second ?? []);
  const registry = s.env.ISTACK_REGISTRY ?? REGISTRY;
  const text = await readFile(registry, "utf8");
  await writeFile(registry, text.replace(/^repo: .*$/m, `repo: ${own}`));
  Object.assign(s.env, { ISTACK_REMOTE_URL: s.file("origins/{repo}.git") });
  // Filing a ticket is Alfred's fake GitHub's, which writes down what it was asked; the rest is as with one repo.
  const files = (at: string) => `
    case "$*" in
      "issue create"* | "issue edit"* | "label list"* | "repo view"*) exec ${cli("alfred-gh-cli.ts", s.file(at))} "$@" ;;
      *) exec '${s.file(at)}/gh' "$@" ;;
    esac`;
  const gh = `#!/bin/sh
case "$GH_REPO $*" in
  *" api repos/${second}")
    ${refused ? 'echo "gh: Not Found (HTTP 404)" >&2; exit 1' : `echo '{"permissions":{"push":true}}'`} ;;
  *" api repos/${second}/commits?per_page=1" | *" api repos/${second}/contents/pnpm-lock.yaml") echo '[]' ;;
  *${second}*)${files("second")} ;;
  *)${files("own")} ;;
esac
`;
  await writeFile(join(s.w.bin, "gh"), gh, { mode: 0o755 });
  await writeFile(
    join(s.w.bin, "claude"),
    `#!/bin/sh\nexec ${cli("alfred-claude-cli.ts", s.file("."))} "$@"\n`,
  );
  for (const name of ["claude-calls.jsonl", "reader-calls.jsonl"])
    await writeFile(s.file(name), "");
  await writeFile(s.file("answers.json"), JSON.stringify(alfred));
  const nothing = [{ answer: { gaps: [] }, usd: 0 }];
  await writeFile(s.file("reader-answers.json"), JSON.stringify(nothing));

  /** Turns the second one on or off, beside whatever else the settings say. */
  async function turn(line: string): Promise<void> {
    const settings = await readFile(s.file("settings"), "utf8");
    const rest = settings.split("\n").filter((one) => one && !one.startsWith("repo."));
    await writeFile(s.file("settings"), `${[...rest, line].join("\n")}\n`);
  }
  if (on) await turn(`repo.${second}=on`);
  return {
    turn,
    /** What was filed in that repo, by title. */
    async filed(at: "own" | "second"): Promise<string[]> {
      const { issues } = JSON.parse(await readFile(s.file(`${at}/github.json`), "utf8"));
      return (issues as { title: string }[]).map((one) => one.title);
    },
  };
}
