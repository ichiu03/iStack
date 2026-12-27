// Opens a built iStack on sample data, for trying a version by hand (engine/src/try): sample tickets
// on a pretend GitHub, a pretend claude and a pretend Alfred, all in temp folders.
//   practice.ts <root of the built version> <look> [arguments for the app]
// The fakes are that version's own, so they fit its engine and its store. Sends its parent a message
// once the window is up, and ends, with everything it started, when the window closes: with 0 only when
// it closed, and wasn't killed or gave up.
import { spawn } from "node:child_process";
import { copyFile, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import type { AlfredState } from "../engine/src/api.ts";
import type { Reply } from "./alfred-bridge-fake.ts";
import type { RunIssue } from "./worker-fake.ts";

const [root = "", look = "midnight", ...appArgs] = process.argv.slice(2);
const load = (path: string) => import(pathToFileURL(join(root, path)).href);

const { alfredWorld, draft }: typeof import("./alfred-bridge-fake.ts") = await load(
  "test-support/alfred-bridge-fake.ts",
);
const { REGISTRY }: typeof import("./worker-fake.ts") = await load("test-support/worker-fake.ts");
const { issue, writeWorld }: typeof import("./github-fake.ts") = await load(
  "test-support/github-fake.ts",
);
const { greenWorld, HEAD, TICKET_BODY }: typeof import("./pr-fake.ts") =
  await load("test-support/pr-fake.ts");
const { windowGhBin }: typeof import("./window-gh-cli.ts") = await load(
  "test-support/window-gh-cli.ts",
);
const { seedReady, seedShipped }: typeof import("./window-seed.ts") = await load(
  "test-support/window-seed.ts",
);
const { openStore }: typeof import("../engine/src/conductor/store.ts") = await load(
  "engine/src/conductor/store.ts",
);

/** A sample ticket: `labels` is its type, risk, complexity and size. */
function sample(number: number, labels: string, title: string, text: string[]): RunIssue {
  const [type, risk, complexity, size] = labels.split(" ");
  const all = [`type:${type}`, `risk:${risk}`, `complexity:${complexity}`, `size:${size}`];
  const [goal, why, ...done] = text;
  const criteria = done.map((one) => `- [ ] ${one}`).join("\n");
  const body = `### Goal\n${goal}\n\n### Why\n${why}\n\n### Done criteria\n${criteria}\n`;
  return { ...issue(number, ["status:triage", ...all], { title }), body };
}

const tickets = [
  sample(901, "docs low low S", "Fix a typo in the README", [
    "The README has no spelling mistakes.",
    "It is the first thing people read.",
    "Both misspelled words are fixed. Check: read the page",
  ]),
  sample(902, "feature medium medium M", "Show today's spend in the window title", [
    "The window title shows what was spent today.",
    "I want to see it without opening anything.",
    "The title shows today's dollars. Check: an e2e test",
    "It updates after each run. Check: a unit test",
  ]),
  sample(903, "bugfix low medium S", "Stop the results flickering when I change the dates", [
    "The old numbers stay until the new ones are ready.",
    "The page goes blank for a moment.",
    "Switching dates never shows an empty page. Check: an e2e test",
  ]),
  sample(904, "feature high high M", "Encrypt saved settings on disk", [
    "Settings can't be read without the key in the Mac's keychain.",
    "They are saved as plain text today.",
    "The file is unreadable on its own. Check: a unit test",
    "Old files still open. Check: a unit test",
  ]),
];

const READY = "Remember the last open list";

/** The version's registry with automatic reviews off: there is no pretend reviewer. */
async function sampleRegistry(): Promise<string> {
  const file = join(tmpdir(), "agents.yaml");
  const text = await readFile(REGISTRY, "utf8");
  await writeFile(file, text.replace(/^(review:\n {2}enabled: )\w+/m, "$1false"));
  await copyFile(join(dirname(REGISTRY), "prices.yaml"), join(tmpdir(), "prices.yaml"));
  return file;
}

process.env.ISTACK_REGISTRY = await sampleRegistry();
const world = await alfredWorld(tickets, `look=${look}\nvoice=off\n`);
const { alfred, repo } = world;
const env: Record<string, string> = world.env;
const dir = dirname(env.ISTACK_DB ?? "");
const file = (name: string) => join(dir, name);

const plan = { 901: ["taste-pr"], 902: ["pr"], 903: ["fail", "pr"], 904: ["pr", "denied", "pr"] };
await writeFile(file("plan.json"), JSON.stringify(plan));
/** What the ready ticket's pull request gives to look at: a check from before and after. */
const EVIDENCE = `
## Evidence
**Before:**
\`\`\`text
$ pnpm test engine/test/answer.test.ts
1 failed
\`\`\`
**After:**
\`\`\`text
$ pnpm test engine/test/answer.test.ts
1 passed
\`\`\`
`;
const proof = greenWorld(repo);
const files = [{ path: "engine/src/answer.ts" }];
Object.assign(proof.pr, { number: 107, body: `${proof.pr.body}${EVIDENCE}`, files });
await writeFile(file("proof.json"), JSON.stringify(proof));
const github = { issues: file("world.json"), prs: file("prs.json"), proof: file("proof.json") };
await windowGhBin(file("bin"), github, repo);
await writeFile(`${github.prs}.view`, ""); // so a pick can change the first one's pull request
const store = openStore(env.ISTACK_DB ?? "");
seedReady(repo, 7, HEAD, READY)(store, dir);
seedShipped(repo, 3, "Show the date on each item")(store, dir);
store.close();
// On GitHub only now: the engine would have routed it as new, and it is ready to check.
const labels = ["status:triage", "type:feature", "risk:low", "complexity:low", "size:S"];
tickets.push({ ...issue(7, labels, { title: READY }), body: TICKET_BODY });
await writeWorld(github.issues, ...tickets);

const sentence = (text: string) => {
  const one = text
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[.!?]+$/, "")
    .slice(0, 70);
  return one.charAt(0).toUpperCase() + one.slice(1);
};

/** What the pretend Alfred says next: one question about a short request, else a draft. */
function reply({ messages, revises }: AlfredState): Reply {
  const said = messages
    .filter((one) => one.from === "user")
    .map(({ text, ticked = [] }) => [...ticked, text].filter(Boolean).join("; "));
  const first = said[0] ?? "";
  const asked = messages.some((one) => one.from === "alfred");
  if (!asked && !revises && first.split(/\s+/).length < 5) {
    const choices = ["That it's fast", "That it's simple", "That it never breaks"];
    const all = /tick/i.test(first) && {
      kind: "tick_all" as const,
      recommended: choices.slice(0, 1),
    };
    return { ask: "Practice question: what matters most here?", choices, ...all };
  }
  const change = said.length > 1 ? ` (${said.at(-1)})` : "";
  const reasoning =
    "This is a practice draft. The real Alfred reads your code first and writes this himself.";
  const goal = `${sentence(first)}${change}.`;
  return { drafts: [draft(sentence(first), { goal, reasoning, number: revises?.number ?? null })] };
}

/** He plans what to say as soon as he hears something. */
function answering<T>(hear: (said: T) => Promise<AlfredState>) {
  return async (said: T) => {
    const state = await hear(said);
    alfred.replies = [reply(state)];
    return state;
  };
}
alfred.alfredSend = answering(alfred.alfredSend.bind(alfred));
alfred.alfredRevise = answering(alfred.alfredRevise.bind(alfred));

// Only the window asks for him, once it runs: an app that was just started may still die, or show nothing.
const asked = alfred.alfred.bind(alfred);
alfred.alfred = () => {
  alfred.alfred = asked;
  process.send?.("open");
  return asked();
};

const electron = createRequire(join(root, "package.json"))("electron") as string;
// A mock keychain: with a home folder of its own, the Mac would ask the user for one.
const args = [root, `--user-data-dir=${file("window")}`, "--use-mock-keychain", ...appArgs];
const window = spawn(electron, args, { env, stdio: "inherit" });
process.on("SIGTERM", () => window.kill());
window.once("exit", async (code, signal) => {
  console.log(`closed (${code ?? signal})`); // at once: a test that fails reads it (e2e/try-it.spec.ts)
  await world.close();
  process.disconnect?.();
  process.exitCode = code ?? 1;
});
