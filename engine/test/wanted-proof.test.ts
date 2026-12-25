// The proof the user wants to see, from the ticket Alfred files to the worker's brief, the fresh agent's
// check and what the window is given; and a ticket from before tickets had it, which still goes all the way.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type AlfredWorld, alfredWorld } from "../../test-support/alfred-world.ts";
import {
  ADA,
  type CheckedPr,
  checked,
  GREETS,
  PASS,
  problem,
  said,
} from "../../test-support/check-world.ts";
import { type MergeWorld, MINUTE, mergeWorld } from "../../test-support/merge-world.ts";
import { answer, PR } from "../../test-support/review-world.ts";
import { systemPrompt } from "../src/alfred/prompt.ts";
import { readRules, rulesPath } from "../src/alfred/rules.ts";
import type { Attempt } from "../src/api.ts";
import { type BriefInput, buildBrief } from "../src/conductor/brief.ts";
import { resumedBrief } from "../src/conductor/brief-again.ts";
import { cantStart } from "../src/conductor/last-try.ts";
import { facts } from "../src/problems/draft.ts";
import { system } from "../src/problems/prompt.ts";
import type { CheckAnswer } from "../src/review/check-answer.ts";
import { ticketText } from "../src/review/claude.ts";
import { reviewTicket } from "../src/review/gather.ts";
import { ticketBrief } from "../src/review/markdown.ts";

const VIDEO = "A video of the title as a ticket is approved.";
const TOLD = "The ticket says what proof the user wants to see";
const ASKED = "ticket.md says what proof the user wants to see";

const CANT = "It hands in a picture, as a call on the user's own phone takes a paid service.";
const WAITS = `It waits for you, as not all of it is proven. No agent could make the proof you want: ${CANT}`;

const fixture = async (name: string) =>
  (await readFile(join(import.meta.dirname, "fixtures", name), "utf8")).trim();

let a: AlfredWorld | undefined;
let m: MergeWorld | undefined;
afterEach(async () => {
  await a?.close();
  await m?.close();
  a = m = undefined;
});

/** The ticket as it is on GitHub and in the store once the user has said yes to that draft. */
async function filed(fixtureName: string) {
  const body = await fixture(fixtureName);
  const draft = { title: "Count what waits", type: "feature", body };
  a = await alfredWorld([{ answer: { say: "One ticket.", question: null, drafts: [draft] } }]);
  expect(await a.say("show what waits in the title")).toMatchObject({ phase: "drafted" });
  const { now } = await a.fileIt();
  expect(now).toMatchObject({ phase: "filed", error: null });
  const [issue] = (await a.github()).issues;
  const [ticket] = a.store((store) => store.routedTickets());
  return { now, ticket, text: issue?.body ?? "", labels: issue?.labels };
}

const inputFor = (body: string): BriefInput => ({
  attempt: {
    ...{ repo: "owner/repo", number: 41, attempt: 1, branch: "istack/41/claude-code/1" },
    ...{ effort: "medium", minutes: 120, usd_budget: 25, log: "/runs/issue-41-1.log" },
  } as Attempt,
  ...{ title: "Count what waits", body, agents: null, hardMultiplier: 1.5, scripts: [] },
});
const briefFor = (body: string) => buildBrief(inputFor(body));

/** What the fresh agent is given and told of a pull request for that ticket, and what came of it. */
async function check(body: string, proof?: CheckAnswer["proof"], more: Partial<CheckAnswer> = {}) {
  const given: CheckedPr = { ticket: { body } };
  const { input, calls, result } = await checked(
    { answer: said({ ...more, ...(proof && { proof }) }) },
    given,
  );
  const [, second] = calls();
  return { result, ticket: ticketText(input), told: second?.args.join("\n").replace(/\s+/g, " ") };
}

describe("a ticket that says what proof the user wants", () => {
  it("is filed without a size or complexity, runs as a medium one, and its proof reaches the brief", async () => {
    const { ticket, text, labels } = await filed("ticket-short.md");
    expect(labels).toEqual(["type:feature", "risk:medium", "status:triage"]);
    expect(ticket).toMatchObject({
      ...{ state: "awaiting_approval", size: null, complexity: null },
      route: { agent: "claude-code", effort: "medium", minutes: null, usd: null },
    });
    expect(ticket?.route?.reason).not.toMatch(/size|complexity/);
    const brief = briefFor(text);
    expect(brief).toContain(TOLD);
    expect(brief.slice(brief.indexOf("## The ticket"))).toContain(`### Proof wanted\n\n${VIDEO}`);
  });

  it("shows it to the user apart from the rest, on the draft and on the ticket", async () => {
    const body = await fixture("ticket-short.md");
    const answer = { say: "", question: null, drafts: [{ title: "T", type: "feature", body }] };
    a = await alfredWorld([{ answer }]);
    const { drafts } = await a.say("a thing");
    expect(drafts[0]).toMatchObject({ proof_wanted: VIDEO });
    expect(ticketBrief(body)).toMatchObject({
      ...{ proof_wanted: VIDEO, text: null },
      reasoning: expect.stringMatching(
        /^The user leaves.*\n\nAlready known:\nDecided: .*\nGuesses: .*\n\nLimits:\nThe Dock badge/s,
      ),
    });
    // A section the user left empty in GitHub's form is no part of its own.
    const empty = `### Goal\nG\n\n### Why\nW\n\n### Done criteria\n- [ ] D\n\n### Proof wanted\n_No response_\n\n### Already known\n_No response_\n\n### Limits\nNone.\n`;
    const { proof_wanted, reasoning } = ticketBrief(empty);
    expect([proof_wanted, reasoning]).toEqual([undefined, "W"]);
    expect(briefFor(empty)).not.toContain(TOLD);
  });
});

describe("what a ticket says of its proof is kept whole", () => {
  const bare = "### Goal\nG\n\n### Why\nW\n\n### Done criteria\n- [ ] D";
  const asking = (wanted: string) =>
    `${bare}\n\n### Proof wanted\n${wanted}\n\n### Limits\nNone.\n`;

  it.each([
    ["only a code block", "```sh\nnode count.mjs --all\n```"],
    ["words and a code block", "The real output of:\n\n~~~\nnode count.mjs\n### done\n~~~"],
    ["a heading of its own", "# The title\nA video of it.\n## And\n#### then\na picture"],
  ])("with %s", (_name, wanted) => {
    const body = asking(wanted);
    const facts = { number: 41, title: "", risk: "low", size: null, body };
    expect(reviewTicket(facts).wanted).toBe(wanted);
    expect(ticketBrief(body)).toMatchObject({ proof_wanted: wanted, reasoning: "W" });
    expect(briefFor(body)).toContain(TOLD);
  });

  it("and told again to a run that goes on once the ticket is another one", () => {
    const news = {
      resume: { attempt: 1, file: "", log: "", since: [], planned: false },
      ...{ dir: "/w", playbooks: "/p", steps: "", changed: "" },
    };
    const again = (body: string, rewritten: boolean) =>
      resumedBrief(inputFor(body), { ...news, rewritten });
    expect(again(asking(VIDEO), true)).toContain(TOLD);
    expect(again(asking(VIDEO), false)).not.toContain(TOLD);
    expect(again(bare, true)).not.toContain(TOLD);
  });
});

it("neither Alfred nor his help with an agent's problem may split a result into steps", async () => {
  const skill = join(import.meta.dirname, "../../.claude/skills/alfred/SKILL.md");
  const flat = (text: string) => text.replace(/\s+/g, " ");
  expect(flat(await readFile(skill, "utf8"))).toContain(
    "Never split a result into steps, or into a smaller first version and the rest, however big it is",
  );
  const rules = await readRules(rulesPath(import.meta.dirname));
  const changed = flat(system(rules, true));
  expect(changed).toContain("Draft that ticket again, whole, so that an agent can do it");
  const beside = flat(system(rules, false));
  expect(beside).toContain("Draft one new ticket for it, whole, never a step of it.");
  for (const told of [changed, beside]) expect(told).not.toMatch(/split (?:it )?into steps/i);
});

it("an old ticket stopped only for having no size is said to need none", () => {
  const stopped = (reason: string) => cantStart(`attempt 1 failed; ${reason}: too big: split it`);
  expect(stopped("no size")).toBe("It had no size, which tickets no longer need: try again.");
  expect(stopped("size L")).toMatch(/^Its size label stops it: take that off on GitHub/);
});

describe("the fresh agent's check", { timeout: 60_000 }, () => {
  it("is given the proof the user wants, what they know and the limits, and passes that kind", async () => {
    const proof = { status: "as asked", why: "greet/video.webm" } as const;
    const { result, ticket, told } = await check(await fixture("ticket-short.md"), proof);
    expect(ticket).toContain(`## Proof the user wants to see\n${VIDEO}`);
    expect(ticket).toMatch(
      /## Already known \(a guess is Alfred's, not a decision\)\nDecided: the number is left out/,
    );
    expect(ticket).not.toContain("Decisions already made");
    expect(ticket).toContain("## Scope\nThe Dock badge and notifications stay as they are.");
    expect(told).toContain(ASKED);
    expect(result).toMatchObject({ verdict: "ship", findings: [] });
  });

  it("reads what they already know for a word on tests turned off, which are then theirs to judge", async () => {
    const off = 'import { it } from "vitest";\nit.skip("greets", () => {});\n';
    const files = { "greet.mjs": GREETS, "greet.test.mjs": off };
    const body = await fixture("ticket-short.md");
    const of = async (known: string) =>
      (
        await checked(
          { answer: said({ proof: { status: "as asked", why: "greet/video.webm" } }) },
          { files, ticket: { body: body.replace(/^Decided: .*$/m, known) } },
        )
      ).result.verdict;
    expect(await of("Decided: the greeting test is skipped for now.")).toBe("block");
    expect(await of("Decided: the number is left out.")).toBe("fix");
  }, 60_000);

  it("says so, and sends the work back, when what was handed in is another kind of proof", async () => {
    const proof = { status: "other", why: "It names two passing tests." } as const;
    const { result } = await check(await fixture("ticket-short.md"), proof);
    expect(result).toMatchObject({ verdict: "fix", findings: [{ severity: "major" }] });
    const [finding] = result.findings;
    expect(finding?.title).toBe("The proof the user wants to see wasn't handed in");
    expect(finding?.body).toBe(
      `The user wants: ${VIDEO}\nWhat was handed in: It names two passing tests.`,
    );
  });

  it("waits for the user, with nothing to fix, when no agent could make that proof", async () => {
    const proof = { status: "can't", why: CANT } as const;
    const body = await fixture("ticket-short.md");
    const { result, told } = await check(body, proof);
    expect(result).toMatchObject({ verdict: "block", findings: [] });
    expect(result.summary).toBe(`${WAITS}\nBoth greetings work.`);
    expect(told).toContain(
      "That it takes long, that the tests cover it, or no reason at all, is `other`.",
    );
    expect(briefFor(body).replace(/\s+/g, " ")).toContain("Only when no agent could make it");
    // What isn't proven besides is said with it, and a problem shown is still a builder's to fix.
    const [first] = PASS.criteria;
    const alone = await check(body, proof, { criteria: first ? [first] : [] });
    expect(alone.result).toMatchObject({ verdict: "block", findings: [] });
    expect(alone.result.summary).toMatch(/^It waits .* paid service\.; C2 is unproven: /);
    const finding = problem({ shown: { command: ADA, output: "Hello, Ada!" } });
    const broken = await check(body, proof, { verdict: "FAIL", findings: [finding] });
    expect(broken.result).toMatchObject({ verdict: "fix", findings: [{ title: finding.title }] });
  });

  it("says that no agent could make it under a block for another reason too", async () => {
    const proof = { status: "can't", why: CANT } as const;
    const { result } = await check(await fixture("ticket-short.md"), proof, { verdict: "FAIL" });
    expect(result.verdict).toBe("block");
    expect(result.summary).toMatch(
      /^The fresh agent said FAIL, but .*\nNo agent could make the proof/,
    );
  });

  it("doesn't count when it leaves out whether that proof is there", async () => {
    const { result } = await check(await fixture("ticket-short.md"));
    expect(result.verdict).toBe("error");
    expect(result.summary).toContain("doesn't say whether the proof the user wants was handed in");
  });
});

/** The ticket after a review that passes all, with merging by itself on and hours gone by since. */
async function afterReview(cant?: string) {
  const review = async () => ({ raw: answer("ship"), model: "fake-1", costUsd: 1, cant });
  m = await mergeWorld([], { reviewers: [{ name: "claude", review }] });
  await m.set("on");
  for (let look = 0; look < 3; look++) {
    await m.w.review();
    m.pass(60 * MINUTE);
    await m.merges.poll();
  }
  return m;
}

it("work whose proof no agent could make never merges by itself, and costs no try and no fix round", async () => {
  const passed = await afterReview();
  expect(passed.asked()).toHaveLength(1); // the same review without it merges
  await passed.close();
  const { w, state, asked, catchUp } = await afterReview(CANT);
  expect([state(), asked()]).toEqual(["needs_user", []]);
  const { repo, number } = w.key;
  const spent = w.inStore((s) => [s.failedTries(repo, number), s.fixRounds(repo, number)]);
  expect(spent).toEqual([0, 0]);
  expect(w.runs).toHaveLength(1);
  const why = `the review of PR #${PR} was blocked: ${WAITS}`;
  expect((await w.board()).tickets[0]?.reason).toContain(WAITS);
  expect((await catchUp()).waiting).toMatchObject([
    { why, recommended: { pick: "Look at what isn't proven first." } },
  ]);
}, 60_000);

describe("a ticket from before tickets said it, with a size and a complexity", {
  timeout: 60_000,
}, () => {
  it("is filed with its labels, runs by its size and is checked, with nothing said of proof on the way", async () => {
    const { ticket, text, labels } = await filed("ticket-sized.md");
    expect(labels?.toSorted()).toEqual(
      ["type:feature", "risk:medium", "complexity:low", "size:S", "status:triage"].toSorted(),
    );
    expect(ticket).toMatchObject({
      state: "awaiting_approval",
      route: { agent: "claude-code", effort: "medium", minutes: null, usd: null },
    });
    expect(ticketBrief(text)).not.toHaveProperty("proof_wanted");
    expect(ticketBrief(text)).toMatchObject({ text: null });
    expect(briefFor(text)).not.toContain(TOLD);
    // Whatever the fresh agent says of its proof counts for nothing.
    const proof = { status: "other", why: "None." } as const;
    const { result, ticket: given, told } = await check(text, proof);
    expect(result).toMatchObject({ verdict: "ship", findings: [] });
    expect(given).not.toContain("Proof the user wants");
    expect(told).not.toContain(ASKED);
  });
});

it("nothing Alfred is told has him split a result, or rate its size or complexity", async () => {
  const rules = await readRules(rulesPath(import.meta.dirname));
  const his = systemPrompt(rules, { voice: true, revises: true, logs: true, makes: true });
  for (const told of [his, system(rules, false), system(rules, true)]) {
    expect(told).toContain("### Proof wanted");
    expect(told).not.toMatch(/### (Size|Complexity)|one change|split anything|the size,/i);
  }
});

it("a draft from an agent says its size and complexity only when it has them", async () => {
  const [short, sized] = await Promise.all(["ticket-short.md", "ticket-sized.md"].map(fixture));
  const of = (body = "") =>
    facts({ repo: "owner/repo", base: null, draft: { title: "T", type: "feature", body } });
  expect(of(short)).toEqual(["Type: feature", "Risk: medium", "Waits for: nothing"]);
  expect(of(sized)).toEqual([
    ...["Type: feature", "Risk: medium", "Complexity: low", "Size: S", "Waits for: nothing"],
  ]);
});
