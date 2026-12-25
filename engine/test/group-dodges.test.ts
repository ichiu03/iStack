// Several fresh agents on one change (engine/src/review/group.ts) hunt for dodges and keep their checks
// secret as one does, and what the user is shown of a line is one agent's: its words with its pictures.
import { describe, expect, it } from "vitest";
import {
  both,
  checkRun,
  checkWorld,
  GREETS,
  PASS,
  PLAN,
  problem,
  RUNS,
  said,
  script,
} from "../../test-support/check-world.ts";
import { MOST_ON_PAGE } from "../src/review/check-pictures.ts";
import { DODGES, dodgesIn } from "../src/review/dodges.ts";
import { askGroup, GROUP } from "../src/review/group.ts";
import type { AdapterAnswer, Reviewer, ReviewInput } from "../src/review/port.ts";
import type { ReviewerOutput } from "../src/review/result.ts";

const FLOW = { timeout: 90_000 };
const ASKED = { angles: GROUP, why: "its ticket says it is high risk" };
/** Whether what is asked is to break it: the second of them. */
const isBreaking = ({ angle }: ReviewInput) => angle?.runs.join(" ").includes("Break this change");

describe("each of a group", FLOW, () => {
  it("is told to hunt for every kind of dodge", async () => {
    const w = await checkWorld(script());
    await askGroup(w.agent, w.input, ASKED);
    const told = w.calls().filter(({ step }) => step === "check");
    expect(told).toHaveLength(3);
    for (const { args } of told)
      for (const kind of Object.keys(DODGES)) expect(args.join("\n")).toContain(`- \`${kind}\`: `);
  });

  it("fails the change by a dodge that it alone found", async () => {
    const shown = { command: "node '$SCRATCH/own/hides.mjs' after", output: "It says nothing" };
    const text = 'console.log("It says nothing");\nprocess.exit(1);\n';
    const acts = [...RUNS, { write: "$SCRATCH/own/hides.mjs", text }, { run: shown.command }];
    const hides = problem({ category: "hidden-error", title: "It hides an error", shown });
    const [honest, finds] = [
      await checkWorld(script()),
      await checkWorld(script({ acts, answer: said({ findings: [hides] }) })),
    ];
    const reviewer: Reviewer = {
      name: "claude",
      review: (input, started) => {
        const { agent, input: its } = isBreaking(input) ? finds : honest;
        return agent.review({ ...its, angle: input.angle, signal: input.signal }, started);
      },
    };
    const { result } = await askGroup(reviewer, honest.input, ASKED);
    expect(result.verdict).toBe("fix");
    expect(result.group?.checkers.map((one) => one.said)).toEqual(["pass", "fail", "pass"]);
    expect(result.findings).toMatchObject([{ title: "Dodge: It hides an error" }]);
    expect(dodgesIn(result.findings)).toEqual([DODGES["hidden-error"]]);
  });

  it("finds a skipped test, which is told once", async () => {
    const test = 'import { it } from "vitest";\nit.skip("greets", () => {});\n';
    const w = await checkWorld(script(), {
      files: { "greet.mjs": GREETS, "greet.test.mjs": test },
    });
    const { result } = await askGroup(w.agent, w.input, ASKED);
    expect(result.group?.checkers.map((one) => one.said)).toEqual(["fail", "fail", "fail"]);
    expect(result.findings).toMatchObject([{ title: 'Dodge: "greets" never runs' }]);
  });

  it("keeps its check's code, names and crash out of what they all say", async () => {
    const file = "zebraQuartz.mjs";
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a file's own text
    const code = 'const zebraPage = "Okapi-77";\nthrow new Error(`wanted ${zebraPage}`);\n';
    const plan = { ...PLAN, checks: PLAN.checks.map((one) => ({ ...one, file })) };
    const acts = [...both("K1", file), ...both("K2", file)];
    const command = checkRun("K1", "after", file);
    const shown = { command, output: "Error: wanted Okapi-77" };
    const happened = `zebraPage in ${file} stopped.\n${code}`;
    const wrong = problem({ file, shown, happened, title: `By ${file}: it greets nobody` });
    const criteria = PASS.criteria.map((one) => ({ ...one, status: "unmet" as const, shown }));
    const answer = said({
      verdict: "FAIL",
      criteria,
      findings: [wrong],
      summary: `${file} stopped, by zebraPage.`,
    });
    const given = { plan: { ...plan, files: [{ name: file, text: code }] }, acts, answer };
    const w = await checkWorld(script(given));
    const { result } = await askGroup(w.agent, w.input, ASKED);
    expect(result.group?.checkers.map((one) => one.said)).toEqual(["fail", "fail", "fail"]);
    expect(result.findings[0]?.body).toContain("What should have happened: It greets.");
    expect(JSON.stringify(result)).not.toMatch(/zebra|quartz|okapi/i);
  });
});

describe("the pictures of a group", FLOW, () => {
  const answered = (whose: string, unmet: string, size = 1): AdapterAnswer => {
    const criteria = ["C1", "C2"].map((id) => ({
      ...{ id, status: id === unmet ? ("unmet" as const) : ("met" as const) },
      ...{ proof: `${whose} ran it.`, why: "" },
    }));
    const raw: ReviewerOutput = { verdict: "ship", findings: [], criteria, summary: "Fine." };
    const png = Buffer.alloc(size, whose);
    const pictures = ["C1", "C2"].map((criterion) => ({ criterion, png }));
    return { ...{ raw, model: "m", costUsd: 1, pictures }, ran: { commands: 1, dropped: 0 } };
  };
  const shownBy = async (review: (input: ReviewInput) => AdapterAnswer) => {
    const { input } = await checkWorld(script());
    const reviewer: Reviewer = { name: "claude", review: async (given) => review(given) };
    const { result, pictures = [] } = await askGroup(reviewer, input, ASKED);
    const words = result.criteria.map(({ proof }) => proof);
    return { words, pictures: pictures.map((one) => [one.criterion, String(one.png[0])]) };
  };
  const by = (whose: string) => String(whose.charCodeAt(0));

  it("are of the one whose words of the line are told", async () => {
    const shown = await shownBy((input) =>
      isBreaking(input) ? answered("B", "C2") : answered("A", ""),
    );
    expect(shown.words).toEqual(["A ran it.", "B ran it."]);
    expect(shown.pictures).toEqual([
      ["C1", by("A")],
      ["C2", by("B")],
    ]);
  });

  it("are no more than a page takes", async () => {
    const half = MOST_ON_PAGE / 2 + 1;
    const { pictures } = await shownBy((input) =>
      isBreaking(input) ? answered("B", "C2", half) : answered("A", "", half),
    );
    expect(pictures).toEqual([["C1", by("A")]]);
  });
});
