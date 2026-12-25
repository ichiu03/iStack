// Which risk merges by itself, and on what: a low or medium change once the fresh agent passed it, a
// high one only by the user. The fresh agent really runs its checks here (test-support/fake-checker.ts
// has no model), over a pretend GitHub, and the board and the report say what iStack merged and why.
import { afterEach, describe, expect, it } from "vitest";
import { both, checkRun, PASS, PLAN } from "../../test-support/check-world.ts";
import type { CheckerScript } from "../../test-support/fake-checker.ts";
import { freshAgentWorld } from "../../test-support/fresh-agent-world.ts";
import { type MergeWorld, MINUTE, mergeWorld } from "../../test-support/merge-world.ts";
import { answer, TICKET } from "../../test-support/review-world.ts";
import { ticketLabels } from "../src/gh.ts";
import type { CheckAnswer } from "../src/review/check-answer.ts";

const FLOW = { timeout: 90_000 };

let m: MergeWorld;
afterEach(() => m?.close());

/** The pull request brings a way to see its page, and the fresh agent's check looks at it. */
const SHOW = `import { readFileSync } from "node:fs";
console.log(readFileSync(new URL("../page-1.md", import.meta.url), "utf8"));
`;
const LOOKS = `import { spawnSync } from "node:child_process";
const looked = spawnSync("node", [\`\${process.argv[2]}/app/show.mts\`], { encoding: "utf8" });
console.log(looked.stdout || looked.stderr);
process.exit(looked.status === 0 ? 0 : 1);
`;
const [K1] = PLAN.checks;
const saw = { did: "Opened it.", happened: "It explains it.", expected: "It explains it." };
const line = (over: object = {}): CheckAnswer["criteria"] => [
  { id: "C1", status: "met", ...saw, ...over },
];
const checks = (over: Partial<CheckAnswer>): CheckerScript => ({
  plan: {
    checks: K1 ? [{ ...K1, file: "looks.mjs" }] : [],
    files: [{ name: "looks.mjs", text: LOOKS }],
  },
  acts: both("K1", "looks.mjs"),
  answer: { ...PASS, criteria: line(), ...over },
});
const SMALL: CheckAnswer["findings"] = [
  {
    ...{ file: "page-1.md", line: 1, severity: "minor", title: "A typo", category: "wording" },
    ...{ did: "Read it.", happened: "It says teh.", expected: "It says the." },
    shown: { command: checkRun("K1", "after", "looks.mjs"), output: "The page" },
  },
];

const HELD = "it is high risk, so it waits for you";
const last = () => m.w.inStore((store) => store.latestReview(m.w.key.repo, TICKET));
/** Its ticket, the only one there. */
const onBoard = () => m.w.board().then(({ tickets: [only] }) => only);
/** A look after everything kept from the last one has run out, and why it didn't merge. */
async function look() {
  m.pass(5 * MINUTE);
  await m.merges.poll();
  const { why = null } = m.row() ?? {};
  return why;
}

/** The ticket of this risk, its pull request looked at once by that reviewer, and the switch on. */
async function reviewed(world: Promise<MergeWorld>, risk: string) {
  m = await world;
  m.rate(risk);
  await m.w.review();
  await m.set("on");
}
const freshly = (over: Partial<CheckAnswer>, risk: string) =>
  reviewed(freshAgentWorld(checks(over), { "app/show.mts": SHOW }), risk);
const scripted = (said: unknown, risk = "low") => reviewed(mergeWorld([said, said]), risk);
/** A reviewer's word on it that is no pass; the last can't be read, so nobody knows (`error`). */
const NO_PASS: [string, unknown, string][] = [
  ["asks for a fix", answer("fix", ["major"]), "approved"],
  ["blocks it", answer("block"), "needs_user"],
  ["can't be read", "no answer", "needs_user"],
];

describe("a proven change of low or medium risk", FLOW, () => {
  it.each([
    ["low", "PASS", {}, "passed it"],
    ["medium", "PASS", {}, "passed it"],
    ["low", "PASS+NOTES", { verdict: "PASS+NOTES", findings: SMALL }, "passed it with notes"],
    ["medium", "PASS+NOTES", { verdict: "PASS+NOTES", findings: SMALL }, "passed it with notes"],
  ] as [string, string, Partial<CheckAnswer>, string][])(
    "merges by itself: %s risk, on the fresh agent's %s, and says why",
    async (risk, word, over, passed) => {
      await freshly(over, risk);
      expect(last()).toMatchObject({ verdict: "ship", adapter: "fresh-agent", done: true });
      expect(m.w.github.comments[0]?.body).toContain(`### iStack review: ${word}\n`);
      expect(await look()).toBeNull();
      expect({ asked: m.asked().length, state: m.state() }).toEqual({ asked: 1, state: "merged" });

      const why_merged = `iStack merged it by itself. It was ${risk} risk, which needs no yes from you once it is proven: the final check ${passed}, on the newest code, and every required check was green.`;
      expect(await onBoard()).toMatchObject({ state: "merged", why_merged });
      expect((await m.catchUp()).merged).toMatchObject([{ number: TICKET, risk, why_merged }]);
    },
  );

  it("has the risk of its files told, not its label's, also once the label is another", async () => {
    await scripted(answer("ship"));
    m.github.files = [{ filename: "AGENTS.md", status: "modified" }];
    m.userApproves();
    expect(await look()).toBeNull();
    const why_merged = expect.stringContaining("It was medium risk, which needs no yes");
    expect(await onBoard()).toMatchObject({ risk: "low", why_merged });
    expect((await m.catchUp()).merged).toMatchObject([{ risk: "medium", why_merged }]);
  });

  it("says its label's risk, and claims no reason, for a merge from before that was kept", async () => {
    await scripted(answer("ship"));
    await look();
    m.w.inStore((store) => {
      const row = m.row();
      if (!row?.proof) throw new Error("not merged");
      const { risk, ...proof } = row.proof;
      store.putMerge({ ...row, proof });
    });
    const [merged] = (await m.catchUp()).merged;
    expect(merged).toMatchObject({ risk: "low" });
    expect(merged).not.toHaveProperty("why_merged");
    expect(await onBoard()).not.toHaveProperty("why_merged");
  });
});

describe("a high-risk change", FLOW, () => {
  it.each([
    ["PASS", {}],
    ["PASS+NOTES", { verdict: "PASS+NOTES", findings: SMALL }],
  ] as [string, Partial<CheckAnswer>][])(
    "waits for the user after a %s, saying why, and is theirs once they merged it",
    async (word, over) => {
      await freshly(over, "high");
      expect(m.w.github.comments[0]?.body).toContain(`### iStack review: ${word}\n`);
      expect(await look()).toBe(HELD);
      expect((await onBoard())?.run?.merge_wait).toBe(HELD);
      expect((await m.catchUp()).waiting).toMatchObject([
        { for: "check", risk: "high", not_merged: `Not merged: ${HELD}.` },
      ]);
      expect(await look()).toBe(HELD); // however often it looks
      expect(m.asked()).toEqual([]);

      m.w.github.merge(); // their yes: they merge it on GitHub
      await m.w.review();
      const ticket = await onBoard();
      expect(ticket?.state).toBe("merged");
      expect(ticket).not.toHaveProperty("why_merged");
      const { merged, shipped } = await m.catchUp();
      expect([merged, shipped.map((one) => one.number)]).toEqual([[], [TICKET]]);
      expect(m.asked()).toEqual([]);
    },
  );

  it.each(NO_PASS)("isn't merged on a review that %s either", async (_, said) => {
    await scripted(said, "high");
    await look();
    expect(m.asked()).toEqual([]);
    expect(m.state()).not.toBe("merged");
  });

  it.each([
    [["risk:low", "risk:high"], "high"],
    [["risk:high", "risk:medium"], "high"],
    [["risk:low", "risk:medium"], "medium"],
    [["risk:medium", "risk:unsure"], "unsure"],
    [["risk:unsure", "risk:high"], "high"],
    [["type:docs"], null],
  ])("is one by any of its labels: %s is %s", (names, risk) => {
    expect(ticketLabels(names.map((name) => ({ name }))).risk).toBe(risk);
  });

  it.each([
    [["risk:low", "risk:high"], HELD],
    [["risk:unsure"], "its ticket has no risk label iStack knows, so it waits for you"],
  ])("waits, as does one iStack can't rate: %s", async (names, why) => {
    await scripted(answer("ship"));
    const { issue } = m.w.github;
    issue.labels = [...issue.labels.filter((one) => !one.startsWith("risk:")), ...names];
    expect(await look()).toBe(why);
    expect(m.asked()).toEqual([]);
  });
});

describe("a low-risk change nobody has proven", FLOW, () => {
  it("doesn't merge when the fresh agent couldn't check a line of it", async () => {
    const unsure = line({ status: "unproven", happened: "Nothing here can show it." });
    await freshly({ criteria: unsure }, "low");
    await look();
    expect(last()?.done).not.toBe(true);
    expect({ asked: m.asked(), state: m.state() }).toEqual({ asked: [], state: "needs_user" });
  });

  it.each(NO_PASS)("doesn't when its review %s", async (_, said, state) => {
    await scripted(said);
    await look();
    expect({ asked: m.asked(), state: m.state() }).toEqual({ asked: [], state });
  });

  it("doesn't on a required check that was skipped, which GitHub takes for a pass", async () => {
    await scripted(answer("ship"));
    const job = { id: 31, name: "check", status: "completed", conclusion: "skipped", steps: [] };
    const other = {
      ...{ ...job, id: 32, name: "units", conclusion: "success" },
      steps: [{ number: 1, name: "Run pnpm test", status: "completed", conclusion: "success" }],
    };
    m.github.answer = async (args) =>
      args.some((arg) => arg.includes("actions/runs/900/jobs"))
        ? { jobs: [job, other] }
        : undefined;
    expect(await look()).toMatch(
      /^the done check didn't pass: CI hasn't passed on the head: run 900 concluded success, but its job `check` was skipped/,
    );
    expect(m.asked()).toEqual([]);
    m.github.answer = async () => undefined;
    expect(await look()).toBeNull();
    expect(m.state()).toBe("merged");
  });

  it("doesn't on a pass of an older commit", async () => {
    await scripted(answer("ship"));
    await m.w.push({ "more.md": "More.\n" });
    expect(await look()).toBe("no finished review has passed its latest commit");
    expect(m.asked()).toEqual([]);
  });

  it("doesn't with the switch off, whatever it passed", async () => {
    await scripted(answer("ship"));
    await m.set("off");
    await look();
    expect({ asked: m.asked(), state: m.state() }).toEqual({ asked: [], state: "in_review" });
  });
});
