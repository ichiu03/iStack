// The evidence files a pull request names as its proof, against those iStack kept of its ticket's runs: the
// engine's own look, whatever the fresh agent says of them, and what the done check makes of a row that
// names one. The fresh agent's claude is a pretend one that really runs its commands.
import { describe, expect, it } from "vitest";
import {
  ADA,
  type CheckedPr,
  checked,
  GREETS,
  PASS,
  problem,
  said,
} from "../../test-support/check-world.ts";
import { greenWorld, PR_BODY, PR_REPO, prFakeGh } from "../../test-support/pr-fake.ts";
import type { CheckAnswer } from "../src/review/check-answer.ts";
import { doneCheck } from "../src/review/done-check.ts";
import { readFacts } from "../src/review/facts.ts";
import { namedAsProof, shownFacts } from "../src/review/shown-files.ts";

const SLOW = { timeout: 60_000 };
const WANTED = "\n### Proof wanted\nA video of the greeting.\n";
const TICKET =
  "### Goal\nIt greets.\n\n### Done criteria\n- [ ] It greets by name.\n- [ ] It greets nobody.\n";
const KEPT = ["greeting/video.webm", "greeting/output.txt"];
const AS_ASKED = { status: "as asked", why: "greeting/video.webm" } as const;
const OTHER = { status: "other", why: "It names two passing tests." } as const;
const CANT = { status: "can't", why: "It takes the user's phone." } as const;

const prOf = (c1: string, c2 = "`check`") =>
  `Closes #3\n\n## Done criteria and proof\n- C1 ${c1}\n- C2 ${c2}\n`;

async function check(body: string, over: Partial<CheckAnswer>, given: Partial<CheckedPr> = {}) {
  const w = await checked(
    { answer: said(over) },
    { body, ticket: { body: TICKET + WANTED }, kept: KEPT, ...given },
  );
  const [, second] = w.calls();
  return { result: w.result, told: second?.brief ?? "" };
}

describe("a file the pull request names as its proof", SLOW, () => {
  it.each([
    ["the fresh agent takes it as asked", "PASS", AS_ASKED],
    ["the fresh agent says nobody could make another", "PASS", CANT],
    ["the fresh agent says FAIL and shows nothing", "FAIL", AS_ASKED],
  ] as const)("that nobody made sends the work back, though %s", async (_how, verdict, proof) => {
    const { result, told } = await check(prOf("`check`, `film/video.webm`"), { verdict, proof });
    expect(told).toContain("- named in pr.md, but nobody made them: film/video.webm");
    expect(result).toMatchObject({
      verdict: "fix",
      findings: [
        {
          ...{ severity: "major", category: "proof" },
          title: "The proof the user wants to see wasn't handed in",
          body: expect.stringContaining(
            "names a file that iStack didn't keep, as no run of this ticket left it: film/video.webm",
          ),
        },
      ],
    });
    expect(result.summary).not.toMatch(/No agent could make|nothing to send back/);
  });

  it("that iStack kept is proof named, and the fresh agent is told so as the engine's own word", async () => {
    const { result, told } = await check(prOf("`greeting/video.webm`", "`output.txt`"), {
      proof: AS_ASKED,
    });
    expect(told).toContain("by iStack's own record and not the author's word");
    expect(told).toContain(
      "- kept of this ticket's runs: greeting/video.webm, greeting/output.txt",
    );
    expect(told).toContain("- named in pr.md, but nobody made them: none");
    expect(result).toMatchObject({ verdict: "ship", findings: [] });
    expect(result.criteria.map(({ status }) => status)).toEqual(["met", "met"]);
  });

  it("that iStack kept proves no line the fresh agent's own checks don't", async () => {
    const [first] = PASS.criteria;
    const { result } = await check(prOf("`greeting/video.webm`", "`greeting/output.txt`"), {
      ...{ proof: AS_ASKED, criteria: first ? [first] : [] },
    });
    expect(result.verdict).toBe("block");
    expect(result.criteria.map(({ status }) => status)).toEqual(["met", "unproven"]);
  });

  it("isn't needed for output the text quotes, nor one when it is the repo's own", async () => {
    const quoted = `${prOf("`check`")}\n\`\`\`\n$ node greet.mjs Ada > made/output.txt\nHello, Ada!\n\`\`\`\n`;
    const first = await check(quoted, { proof: AS_ASKED });
    expect(first.result.verdict).toBe("ship");
    const files = { "greet.mjs": GREETS, "clips/old.webm": "a sample" };
    const second = await check(
      prOf("`check` plays `clips/old.webm`"),
      { proof: AS_ASKED },
      { files },
    );
    expect(second.result.verdict).toBe("ship");
  });

  it("is no matter in a ticket that doesn't say what proof it wants, or where nobody can say what was kept", async () => {
    const body = prOf("`check`, `film/video.webm`");
    const old = await check(body, {}, { ticket: { body: TICKET } });
    expect(old.result).toMatchObject({ verdict: "ship", findings: [] });
    expect(old.told).toContain("Check pull request #7");
    expect(old.told).not.toContain("nobody made them");
    const unknown = await check(body, { proof: AS_ASKED }, { kept: undefined });
    expect(unknown.result.verdict).toBe("ship");
    expect(unknown.told).not.toContain("nobody made them");
    const alone = await check(prOf("`greeting/video.webm`"), {}, { ticket: { body: TICKET } });
    expect(alone.result.criteria[0]?.status).toBe("unproven");
  });
});

describe("a FAIL", SLOW, () => {
  it("with another kind of proof than asked goes back to be fixed, as it says", async () => {
    const { result } = await check(prOf("`check`"), { verdict: "FAIL", proof: OTHER });
    expect(result).toMatchObject({ verdict: "fix", findings: [{ category: "proof" }] });
    expect(result.summary).not.toContain("nothing to send back");
  });

  it("with proof no agent could make, and nothing shown, waits for the user with no finding", async () => {
    const { result } = await check(prOf("`check`"), { verdict: "FAIL", proof: CANT });
    expect(result).toMatchObject({ verdict: "block", findings: [] });
    expect(result.summary).toContain(`No agent could make the proof you want: ${CANT.why}`);
  });

  it("with proof no agent could make and a problem shown is still fixed", async () => {
    const finding = problem({ shown: { command: ADA, output: "Hello, Ada!" } });
    const { result } = await check(prOf("`check`"), {
      ...{ verdict: "FAIL", proof: CANT, findings: [finding] },
    });
    expect(result).toMatchObject({ verdict: "fix", findings: [{ title: finding.title }] });
  });
});

describe("which files a text names", () => {
  it.each<[string, string[]]>([
    [
      "`a-page/video.webm`, `a-page/home.png` and a-page/output.txt.",
      ["a-page/video.webm", "a-page/home.png", "a-page/output.txt"],
    ],
    [
      "$EVIDENCE/page/video.webm and /tmp/run.out/evidence/page/shot.png",
      ["page/video.webm", "page/shot.png"],
    ],
    ["the video.webm, demo.mp4, its output.txt", ["video.webm", "demo.mp4", "output.txt"]],
    ["`home.png`, docs/proof/x/home.png, notes.txt, `<name>/video.webm`, *.webm", []],
  ])("%s", (text, names) => {
    expect(namedAsProof(`## Done criteria and proof\n- C1 ${text}\n`)).toEqual(names);
    expect(namedAsProof(text)).toEqual(names); // a text with no such part
  });

  it("only in the parts for proof", () => {
    const body = `## What and why\nIt keeps x/video.webm.\n\n${PR_BODY.slice(PR_BODY.indexOf("## Done"))}`;
    expect(namedAsProof(`${body}\n## Screenshots or video\n[it](y/video.webm)\n`)).toEqual([
      "y/video.webm",
    ]);
  });

  it("and a picture that CI took is no evidence file", async () => {
    const asked = async () => ["home-shows/home.png"];
    const body = "home-shows/home.png and gone/home.png";
    expect(await shownFacts(body, [], [], asked)).toEqual({ kept: [], missing: ["gone/home.png"] });
  });
});

describe("the done check of a row that names only a kept file", () => {
  const page = async (row: string, wanted: string, kept?: string[]) => {
    const world = greenWorld();
    world.pr.body = PR_BODY.replace(/^- C1 .*$/m, row);
    for (const issue of world.issues) issue.body += wanted;
    const facts = await readFacts(
      prFakeGh(() => world),
      PR_REPO,
      world.pr.number,
    );
    return doneCheck({ ...facts, kept }).criteria[0];
  };

  it.each(["video.webm", "output.txt", "shot.png"])("is proven by %s", async (file) => {
    const row = `- C1 \`answer/${file}\` shows it.`;
    expect(await page(row, WANTED, [`answer/${file}`])).toMatchObject({
      status: "proven",
      proof: [{ kind: "shown", name: `answer/${file}`, ok: true }],
    });
    // Not one that nobody kept, nor in a ticket that doesn't ask for proof of a kind.
    for (const [wanted, kept] of [
      [WANTED, []],
      [WANTED, undefined],
      ["", [`answer/${file}`]],
    ] as const)
      expect((await page(row, wanted, kept && [...kept]))?.status).toBe("unproven");
  });

  it("not when a test it names beside it isn't there", async () => {
    const row = "- C1 `answer/video.webm`, `engine/test/gone.test.ts`.";
    expect((await page(row, WANTED, ["answer/video.webm"]))?.status).toBe("unproven");
  });
});
