// What the user can see of a pull request, read from its own description (engine/src/try/see.ts).
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EvidencePage } from "../src/api.ts";
import { confirm, PLAIN_STEPS, readToSee, toSee } from "../src/try/see.ts";

const RISK = "It runs an agent's code.";
const APP = ["app/src/window/core.ts", "engine/src/api.ts"];
const ENGINE = ["engine/src/ledger/report.ts", "app/test/results.test.ts"];

const read = (evidence: string, files = ENGINE) =>
  toSee(
    `## What and why\nIt works.\n\n## Evidence\n${evidence}\n\n## Test changes\nNone.`,
    files,
    RISK,
  );

describe("a pull request that changes the app", () => {
  it("has its own steps, each with what should happen", () => {
    const see = read(
      "1. Click **Results**. You should see: a new “This year” button.\n" +
        "2. Press `J` → the next ticket opens\n- It is faster now.",
      APP,
    );
    expect(see).toMatchObject({ kind: "app", own: true, missing: null, risk: RISK });
    expect(see.steps).toEqual([
      { do: "Click Results", see: "A new “This year” button." },
      { do: "Press J", see: "The next ticket opens" },
    ]);
  });

  it("takes steps from the done criteria's section too, and no more than three", () => {
    const four = [1, 2, 3, 4].map((n) => `- Open panel ${n}. You should see it.`).join("\n");
    const { steps } = toSee(`## Done criteria and proof\n${four}`, APP, RISK);
    expect(steps.map((one) => one.do)).toEqual(["Open panel 1", "Open panel 2", "Open panel 3"]);
  });

  it("says that it gives no steps, and has those that show the app still works", () => {
    const see = read("- **Before:** it hung. **After:** it doesn't.", APP);
    expect(see).toMatchObject({ kind: "app", own: false, steps: PLAIN_STEPS });
    expect(see.missing).toContain("doesn't say what to click");
  });

  it("isn't one when only the app's tests change, and may be one when GitHub lists no more files", () => {
    expect(read("", ENGINE).kind).toBe("check");
    expect(read("", Array(100).fill("docs/a.md")).kind).toBe("app");
  });
});

describe("a pull request for the command line", () => {
  it("shows the exact command and what it prints now", () => {
    const see = read(
      "**Before:**\n```\n$ pnpm ledger report --window 7d\nerror\n```\n" +
        "**After:**\n```text\n$ pnpm ledger report --window 7d\nOverall  3 shipped\n\n2 undone\n$ pnpm test\nok\n```",
    );
    expect(see).toMatchObject({ kind: "command", missing: null, risk: null });
    expect(see.runs).toEqual([
      { command: "pnpm ledger report --window 7d", output: "Overall  3 shipped\n\n2 undone" },
    ]);
  });

  it("finds a command that the words before its output name", () => {
    const see = read(
      "**After:** `node engine/src/ledger/cli.ts report` prints\n~~~\nAll time\n~~~",
    );
    expect(see.runs).toEqual([
      { command: "node engine/src/ledger/cli.ts report", output: "All time" },
    ]);
  });
});

describe("a pull request with nothing to see", () => {
  it("shows the check that ran, before and after", () => {
    const see = read(
      "**Before:** (the same flags)\n```\n$ pnpm test engine/test/a.test.ts\n1 failed\n```\n" +
        "**After:** (as this PR has them)\n```\n1 passed\n```\nThis agrees with an earlier trial.",
    );
    expect(see).toMatchObject({ kind: "check", missing: null, runs: [] });
    expect(see.checks).toEqual([
      {
        before: { command: "pnpm test engine/test/a.test.ts", output: "1 failed" },
        after: { command: null, output: "1 passed" },
        confirmed: false,
      },
    ]);
  });

  it("reads them where they stand in one line, and as headings", () => {
    const line = read("- **Before:** the engine hung for `21 s`. **After:** about 1 ms.");
    expect(line.checks).toEqual([
      {
        before: { command: null, output: "the engine hung for 21 s." },
        after: { command: null, output: "about 1 ms." },
        confirmed: false,
      },
    ]);
    expect(read("### Before\nred\n### After\ngreen").checks).toHaveLength(1);
  });

  it.each([
    ["none", "All tests pass.", "doesn't show a check from before and after"],
    ["no before", "**After:** green.", "doesn't show the check from before the change"],
    ["no after", "**Before:** red.", "doesn't show the check from after the change"],
    ["only a hint", "<!-- **Before:** x **After:** y -->", "doesn't show a check"],
  ])("says plainly when there is %s", (_, evidence, why) => {
    expect(read(evidence).missing).toContain(why);
  });
});

describe("a check that GitHub ran too", () => {
  const page = {
    criteria: [
      {
        proof: [
          { kind: "test", name: "engine/test/a.test.ts", ok: true },
          { kind: "test", name: "engine/test/red.test.ts", ok: false },
          { kind: "ci", name: "pnpm lint", ok: true },
          { kind: "ci", name: "pnpm test", ok: true },
        ],
      },
    ],
  } as unknown as EvidencePage;
  const confirmed = (command: string) => {
    const see = read(`**After:**\n\`\`\`\n$ ${command}\n9 passed (invented)\n\`\`\``);
    return confirm(see, page).checks.map((check) => check.confirmed);
  };

  it.each([
    ["the test a proof names", "pnpm test engine/test/a.test.ts", true],
    ["a whole command that CI ran", "pnpm test", true],
    ["a test nothing names", "pnpm test engine/test/made-up.test.ts", false],
    ["a test that CI saw fail", "pnpm test engine/test/red.test.ts", false],
    ["another program beside the test", "pnpm test engine/test/a.test.ts | sh", false],
  ])("is marked so for %s, and for nothing else", (_, command, is) => {
    expect(confirmed(command)).toEqual([is]);
  });
});

it("makes hostile text plain and short, quickly", () => {
  const block = `$ node x.js\n${"\u202e\u001b[31m<script>".repeat(5000)}`;
  const long = `**${"before(".repeat(20_000)} ${"`".repeat(30_000)}\nClick ${" ".repeat(50_000)}x`;
  const from = performance.now();
  const see = read(`**After:**\n\`\`\`\n${block}\n\`\`\`\n${long}`);
  expect(performance.now() - from).toBeLessThan(1000);
  expect(see.runs[0]?.output.length).toBeLessThanOrEqual(1500);
  expect(JSON.stringify(see)).not.toMatch(/\\u001b|\u202e/);
});

describe("reading it from GitHub", () => {
  afterEach(() => vi.restoreAllMocks());

  it("asks about that pull request of that repo, once", async () => {
    const calls: string[][] = [];
    const gh = async (args: string[]) => {
      calls.push(args);
      return JSON.stringify({ body: "", files: [{ path: "app/src/main.ts" }] });
    };
    expect(await readToSee(gh, "o/r", 5, RISK)).toMatchObject({ kind: "app", risk: RISK });
    expect(calls).toEqual([["pr", "view", "5", "--json", "body,files", "-R", "o/r"]]);
  });

  it("says so when GitHub can't be read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const see = await readToSee(async () => Promise.reject(new Error("offline")), "o/r", 5, RISK);
    expect(see.missing).toContain("couldn't read from GitHub");
  });
});
