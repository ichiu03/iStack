// The practice `claude`. It calls no model. Asked as Alfred is (his JSON schema has `drafts`), it
// answers as he would, by the words of the request; every other call goes to the tests' fake
// (test-support/fake-claude.ts), which plays the coding agent.
// claude-shim.ts <the tests' fake claude> <claude's arguments>.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { setTimeout } from "node:timers/promises";

interface Said {
  from: "user" | "alfred";
  text: string;
  ticked?: string[];
}

const [worker = "", ...args] = process.argv.slice(2);
const after = (name: string) => (args.includes(name) ? (args[args.indexOf(name) + 1] ?? "") : "");

const ticket = (goal: string, ...more: string[]) => `### Type
feature

### Goal
${goal}

### Why
This is practice: the real Alfred reads your code first and writes this himself.

### Done criteria
- [ ] It works as asked. Check: an e2e test with a screenshot
${more.map((line) => `\n${line}\n`).join("")}
### Files likely touched
\`README.md\`

### Risk
low

### Complexity
low

### Size
S`;

const words = (text: string) => text.trim().split(/\s+/);
const title = (text: string) => {
  const one = words(text).join(" ").slice(0, 70);
  return one.charAt(0).toUpperCase() + one.slice(1);
};

/** All of the choices can be true when the request has "tick" in it, or one of them. */
const kindFor = (first: string, [best = ""]: string[]) =>
  /tick/i.test(first)
    ? { kind: "tick_all", recommended: [best] }
    : { kind: "pick_one", recommended: [] };

/** One question about a request of under five words, else one draft, or two when it says "two tickets". */
function reply(said: Said[], changes: boolean) {
  const [first = ""] = said.filter(({ from }) => from === "user").map(({ text }) => text);
  const { text: typed = "", ticked = [] } = said.at(-1) ?? {};
  const last = [...ticked, typed].filter(Boolean).join("; ");
  const asked = said.some(({ from }) => from === "alfred");
  if (!asked && !changes && words(first).length < 5) {
    const voice = after("--append-system-prompt").includes("Voice mode is on");
    const choices = ["That it's fast", "That it's simple", "That it never breaks"];
    const text = "Practice question: what matters most here?";
    const question = { text, choices: voice ? [] : choices, ...(!voice && kindFor(first, choices)) };
    return { say: "", question, drafts: [] };
  }
  const goal = said.length > 1 ? `${title(first)} (${last}).` : `${title(first)}.`;
  const drafts = [{ title: title(first), body: ticket(goal) }];
  if (/two tickets/i.test(first)) {
    drafts.push({
      title: `Tests: ${title(first)}`.slice(0, 80),
      body: ticket(goal, "After #T01."),
    });
  }
  return { say: "Here is my practice draft.", question: null, drafts };
}

async function alfred(brief: string) {
  const list = /The conversation so far, oldest first \(JSON\):\n(\[[\s\S]*?\n\])/.exec(brief)?.[1];
  const said = JSON.parse(list ?? "[]") as Said[];
  const last = said.at(-1)?.text ?? "";
  await setTimeout(/\bslowly\b/i.test(last) ? 20_000 : 1_500);
  const failed = /\bfail please\b/i.test(last);
  const answer = reply(said, brief.includes("The ticket to change, as GitHub has it now"));
  process.stdout.write(
    JSON.stringify({
      ...{ type: "result", subtype: failed ? "error_during_execution" : "success" },
      ...{ is_error: failed, modelUsage: { "practice-model": {} }, total_cost_usd: 0.01 },
      structured_output: failed ? null : answer,
    }),
  );
}

if (after("--json-schema").includes('"drafts"')) await alfred(readFileSync(0, "utf8"));
else process.exitCode = spawnSync(worker, args, { stdio: "inherit" }).status ?? 1;
