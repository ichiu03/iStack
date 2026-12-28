// The practice world: a pretend GitHub with sample tickets, a pretend claude, and a store with work
// further along, all in one temp folder. Built from the e2e tests' own fakes (test-support/), so
// the app and its engine are the real ones and only GitHub and claude aren't.
import { copyFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { openStore, type TicketStore } from "../../../engine/src/conductor/store.ts";
import { readRepo } from "../../../engine/src/registry.ts";
import { issue, writeWorld } from "../../../test-support/github-fake.ts";
import { attemptRow, writeLedger } from "../../../test-support/ledger-fixtures.ts";
import { greenWorld, HEAD } from "../../../test-support/pr-fake.ts";
import { SEEDED_AT } from "../../../test-support/review-seed.ts";
import { windowGhBin } from "../../../test-support/window-gh-cli.ts";
import { seedReady, seedShipped } from "../../../test-support/window-seed.ts";
import { engineEnv, REGISTRY, runWorld } from "../../../test-support/worker-fake.ts";

const labels = (type: string, risk: string, complexity: string, size: string) => [
  ...["status:triage", `type:${type}`, `risk:${risk}`],
  ...[`complexity:${complexity}`, `size:${size}`],
];
const body = (goal: string, why: string, ...done: string[]) =>
  `### Goal\n${goal}\n\n### Why\n${why}\n\n### Done criteria\n${done.map((one) => `- [ ] ${one}`).join("\n")}\n`;

const LONG =
  "Let the weekly summary email leave out projects nobody has touched since the last one, and say how many it left out and why";

/** Waiting for a yes: small, medium, one with a very long title and no sections, and a risky one. */
const TICKETS = [
  {
    ...issue(901, labels("docs", "low", "low", "S"), { title: "Fix a typo in the README" }),
    body: body(
      "The README has no spelling mistakes.",
      "It is the first thing people read.",
      "Both misspelled words are fixed. Check: read the page",
    ),
  },
  {
    ...issue(902, labels("feature", "medium", "medium", "M"), {
      title: "Show today's spend in the window title",
    }),
    body: body(
      "The window title shows what was spent today.",
      "I want to see it without opening anything.",
      "The title shows today's dollars. Check: an e2e test",
      "It updates after each run. Check: a unit test",
    ),
  },
  issue(903, labels("feature", "low", "medium", "S"), { title: LONG }),
  {
    ...issue(904, labels("feature", "high", "high", "M"), {
      title: "Encrypt saved settings on disk",
    }),
    body: body(
      "Settings can't be read without the key in the Mac's keychain.",
      "They are saved as plain text today.",
      "The file is unreadable on its own. Check: a unit test",
    ),
  },
];

const READY_TITLE = "Remember the last open list";
/** Ready to check: its pull request proves the second done item and not the first. */
const READY = {
  ...issue(7, labels("feature", "low", "low", "S"), { title: READY_TITLE }),
  body: body(
    "The list that was open is open again after a restart.",
    "I lose my place every time.",
    "The last list opens at start-up. Check: a unit test",
    "The window shows it. Check: an e2e test with a screenshot",
  ),
};

/** What GitHub says of that pull request, #107. */
function readyPull(repo: string) {
  const green = greenWorld(repo);
  const said = green.pr.body.replace(/^- C1 .*$/m, "- C1 I checked by hand.");
  return {
    ...green,
    pr: { ...green.pr, number: 107, title: READY_TITLE, body: said },
    issues: [{ number: 7, title: READY_TITLE, body: READY.body }],
  };
}

/** A ticket whose PR iStack merged by itself, with what it went by, for "What you missed". */
function seedMerged(store: TicketStore, dir: string, repo: string, number: number, title: string) {
  seedReady(repo, number, HEAD, title)(store, dir);
  const [next_at, claimed_at] = [SEEDED_AT.toISOString(), SEEDED_AT.toISOString()];
  const done = [
    { id: "C1", text: "The date shows", status: "proven" as const, why: "", proof: [] },
  ];
  const review = { verdict: "ship" as const, summary: "Small and clear.", findings: [] };
  store.putMerge({
    ...{ state: "merged", why: null, tries: 0, next_at, claimed_at },
    ...{ repo, number, pr: number + 100, head: HEAD, proof: { done, review, notes: [] } },
  });
  store.setState(repo, number, "merged", SEEDED_AT);
}

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
/** Shipped pull requests: its number, its cost, the user's review minutes, and how many days ago. */
const SHIPPED = [
  [1, 0.8, 3, 40],
  [2, 3.1, 9, 10],
  [4, 1.4, 5, 1],
] as const;
const LEDGER = [
  ...SHIPPED.map(([pr, usd, review_minutes, days]) =>
    attemptRow({ pr, ticket: pr, usd, review_minutes, ended_at: daysAgo(days) }),
  ),
  { v: 1, kind: "outcome", recorded_at: daysAgo(0.5), pr: 4, outcome: "reverted" },
];

const script = (...parts: string[]) =>
  `#!/bin/sh\nexec ${parts.map((part) => JSON.stringify(part)).join(" ")} "$@"\n`;

/** Puts the writing half in front of a fake command: the fake moves to `<name>-fake`. */
async function inFront(bin: string, name: string, shim: string, args: (fake: string) => string[]) {
  const fake = join(bin, `${name}-fake`);
  await rename(join(bin, name), fake);
  const command = [process.execPath, join(import.meta.dirname, shim), ...args(fake)];
  await writeFile(join(bin, name), script(...command), { mode: 0o755 });
}

/** Makes it, for an engine on `port` and a window in `look`: its folder, and the app's environment. */
export async function practiceWorld(port: number, look: string) {
  const w = await runWorld();
  const repo = await readRepo(REGISTRY);
  const file = (name: string) => join(w.dir, name);
  const files = { issues: file("world.json"), prs: w.prsFile, proof: file("proof.json") };
  await writeWorld(files.issues, ...TICKETS, READY);
  await writeFile(files.proof, JSON.stringify(readyPull(repo)));
  await windowGhBin(w.bin, files, repo);
  await inFront(w.bin, "gh", "gh-shim.ts", (fake) => [files.issues, fake, repo]);
  await inFront(w.bin, "claude", "claude-shim.ts", (fake) => [fake]);
  await w.plan({ 901: ["held-pr"], 902: ["pr"], 903: ["fail", "pr"], 904: ["pr", "denied", "pr"] });

  const store = openStore(file("conductor.db"));
  seedReady(repo, READY.number, HEAD, READY_TITLE)(store, w.dir);
  seedShipped(repo, 3, "Show the date on each item")(store, w.dir);
  const question = { question: "Newest or oldest item first?", options: ["Newest", "Oldest"] };
  store.keepTastes({ repo, number: 3, attempt: 1 }, [question]);
  seedMerged(store, w.dir, repo, 5, "Sort lists by when they changed");
  store.close();
  await writeLedger(file("ledger.jsonl"), LEDGER);
  await copyFile(REGISTRY, file("agents.yaml"));
  await copyFile(join(dirname(REGISTRY), "prices.yaml"), file("prices.yaml"));
  await writeFile(file("settings"), `look=${look}\nvoice=off\n`);
  const env = { ...engineEnv(w, port), ISTACK_NO_FOCUS: "1", ISTACK_REGISTRY: file("agents.yaml") };
  return { temp: w.dir, env };
}
