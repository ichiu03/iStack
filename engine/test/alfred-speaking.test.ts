// Alfred's words while he writes them: what the user sees of them, never a draft or a part of a
// secret, and nothing left of them once he is stopped, fails, tries again or his engine is gone.
import { afterEach, describe, expect, it } from "vitest";
import {
  type AlfredWorld,
  alfredWorld,
  drafts,
  question,
  REPO,
  ticketBody,
} from "../../test-support/alfred-world.ts";
import { adds, begins, ends, writer } from "../../test-support/alfred-writer.ts";
import { isAlive } from "../../test-support/alive.ts";
import { listener } from "../src/alfred/speaking.ts";
import { ROUTES } from "../src/api.ts";
import type { StreamEvent } from "../src/review/claude.ts";

/** Everything the user is shown while those events come. */
function shownOf(events: StreamEvent[], folders: string[] = []): string[] {
  const shown: string[] = [];
  const hear = listener(folders, (words) => shown.push(words));
  for (const event of events) hear(event);
  return shown;
}
/** Each character on its own, so whatever is split anywhere is split here. */
const letters = (kind: "text" | "answer", text: string) => [
  begins(kind),
  ...[...text].map((letter) => adds(kind, letter)),
  ends,
];

describe("what shows of his words", () => {
  it("grows a word at a time, from his first line to his question, as it will read", () => {
    const text = 'Both "fast" and caf\u00e9?\nOr \\ neither: \u{1F600} say.';
    const first = "I'll look at how search works.";
    const json = JSON.stringify(question(text)).replace("\u00e9", "\\u00e9");
    const shown = shownOf([...letters("text", first), ...letters("answer", json)]);
    const from = shown.indexOf("Both");
    expect(shown.slice(0, 3)).toEqual(["I'll", "I'll look", "I'll look at"]);
    expect(shown[from - 1]).toBe(first);
    expect(shown.at(-1)).toBe(text);
    for (const words of shown.slice(from)) expect(text.startsWith(words)).toBe(true);
  });

  it("is his `say` when he drafted, and never a draft", () => {
    const answer = drafts("DRAFT title");
    const body = ticketBody({ Goal: "DRAFT goal" });
    const whole = { ...answer, drafts: [{ title: "DRAFT title", body }] };
    const say = shownOf(letters("answer", JSON.stringify(whole)));
    expect(say.at(-1)).toBe("Here is what I drafted.");
    expect(say.join("\n")).not.toContain("DRAFT");
    // In an order of his own, nothing shows rather than the wrong part.
    const { say: words, question: none, drafts: written } = whole;
    const turned = JSON.stringify({ drafts: written, question: none, say: words });
    expect(shownOf(letters("answer", turned))).toEqual([]);
    const inside = JSON.stringify({ drafts: [{ body: 'x "say": "DRAFT", "text": "DRAFT"' }] });
    expect(shownOf(letters("answer", inside))).toEqual([]);
  });

  it("is only his first line of plain text, and not one that starts like a draft", () => {
    const shown = shownOf([
      ...letters("text", "I'll read the search.\nDRAFT title"),
      begins("text"),
      ...letters("text", "DRAFT goal"),
    ]);
    expect(shown.at(-1)).toBe("I'll read the search.");
    expect(shown.join("\n")).not.toContain("DRAFT");
    const two = shownOf([...letters("text", "I'll read it."), ...letters("text", " DRAFT goal")]);
    expect(two.at(-1)).toBe("I'll read it.");
    for (const draft of ["### Goal DRAFT", '{"title": "DRAFT"}', "- [ ] DRAFT", "**DRAFT** one"]) {
      expect(shownOf(letters("text", draft))).toEqual([]);
    }
  });

  it("has none of this run's folders, not even a part of one whose name has a space", () => {
    const folder = "/tmp/Some One/istack-alfred-1/clone";
    const shown = shownOf(letters("text", `It is in ${folder}/src/a.ts now.`), [folder]);
    expect(shown.at(-1)).toBe("It is in src/a.ts now.");
    expect(shown.join("\n")).not.toContain("Some");
  });

  // Put together here, so that no scan takes this file for a leak. Each is what must not show.
  const some = (length: number) => "a1B2c3D4e5".repeat(8).slice(0, length);
  it.each<[string, string, string]>([
    ["a GitHub token", "", `ghp_${some(36)}`],
    ["a GitLab token", "", `glpat-${some(20)}`],
    ["an npm token", "", `npm_${some(36)}`],
    ["an npm auth token", "_authToken = ", some(30)],
    ["an AWS access key", "", `AKIA${some(16).toUpperCase()}`],
    ["an AWS secret key", "aws_secret_access_key = ", some(40)],
    ["a private key", `-----BEGIN RSA ${"PRIVATE"} KEY-----\n`, some(60)],
    ["a Slack token", "", `xoxb-${some(12)}`],
    ["a Stripe key", "", `sk_live_${some(24)}`],
    ["an Anthropic key", "", `sk-ant-${some(30)}`],
    ["an OpenAI key", "", `sk-proj-${some(40)}`],
    ["a Google key", "", `AIza${some(35)}`],
    ["a password in a URL", "", `https://me:${some(12)}@example.com/x`],
    ["a token with unseen characters in it", "", `ghp_\u200b${some(36)}`],
  ])("never holds a part of %s, however it is split", (_what, before, secret) => {
    const text = `The file has ${before}${secret} in it. Is that right?`;
    const answers = [JSON.stringify(question(text)), JSON.stringify({ ...drafts("x"), say: text })];
    const asShown = secret.replace("\u200b", "");
    for (const events of [
      letters("text", text.replaceAll("\n", " ")),
      ...answers.map((json) => letters("answer", json)),
    ]) {
      const shown = shownOf(events);
      expect(shown).toContain("The file has");
      expect(shown.at(-1)).toBe(""); // taken back once it is found
      for (const words of shown) expect(words).not.toContain(asShown.slice(0, 4));
    }
  });
});

describe("in the engine", () => {
  let a: AlfredWorld;
  let claude: Awaited<ReturnType<typeof writer>>;
  afterEach(async () => {
    await a.close();
    for (const pid of await a.w.pids()) if (isAlive(pid)) process.kill(pid, "SIGKILL");
  });
  /** He is asked for a thing, and has said his first line. */
  async function speaking(): Promise<void> {
    a = await alfredWorld([]);
    claude = await writer(a.w.dir, a.w.bin);
    await a.call(ROUTES.alfredSend, { text: "a thing" });
    await claude.write(0, begins("text"), adds("text", "I'll look at the readme."), ends);
    await said("I'll look at the readme.");
  }
  const said = (words: string | undefined) =>
    expect.poll(async () => (await a.state()).speaking, { timeout: 15_000 }).toBe(words);
  const stored = () => JSON.stringify(a.store((store) => store.alfredRequest(REPO)));
  /** Nothing he said shows, or was kept as his words. */
  async function nothingLeft(): Promise<void> {
    const now = await a.state();
    expect(now).not.toHaveProperty("speaking");
    expect(now.messages.filter(({ from }) => from === "alfred")).toEqual([]);
    expect(stored()).not.toContain("look at the readme");
  }

  it("he is heard before he is done, and his answer takes the place of that", async () => {
    await speaking();
    expect(await a.state()).toMatchObject({ phase: "thinking", question: null });
    expect((await a.state()).messages).toHaveLength(1);
    expect(stored()).not.toContain("look at the readme");
    const answer = question("Which page do you mean?");
    const json = JSON.stringify(answer);
    await claude.write(0, begins("answer"), adds("answer", json.slice(0, json.indexOf("mean"))));
    await said("Which page do you");
    await claude.end(0, answer);
    await a.alfred.idle();
    const now = await a.state();
    expect(now).not.toHaveProperty("speaking");
    expect(now.messages.map(({ text }) => text)).toEqual(["a thing", "Which page do you mean?"]);
    expect(now.usd).toBe(0.25);
  });

  it("a cancel leaves nothing of it", async () => {
    await speaking();
    const { request } = await a.state();
    const { body } = await a.call(ROUTES.alfredCancel, { request });
    expect(body).not.toHaveProperty("speaking");
    await a.alfred.idle();
    await nothingLeft();
  });

  it("a failure leaves nothing of it", async () => {
    await speaking();
    await claude.end(0, undefined, { is_error: true, subtype: "error_during_execution" });
    await a.alfred.idle();
    expect(await a.state()).toMatchObject({ phase: "failed" });
    await nothingLeft();
  });

  it("claude dying in the middle fails the request, at what was seen of its cost", async () => {
    await speaking();
    for (const pid of await a.w.pids()) process.kill(pid, "SIGKILL");
    await a.alfred.idle();
    const error = "Alfred stopped without an answer. Try again.";
    expect(await a.state()).toMatchObject({ phase: "failed", error, usd: 0 });
    await nothingLeft();
  });

  it("his second try starts with nothing of the first", async () => {
    await speaking();
    await claude.end(0, { ...question("Which?"), drafts: drafts("x").drafts }); // both: refused
    await expect.poll(async () => (await claude.runs()).length, { timeout: 15_000 }).toBe(2);
    await nothingLeft();
    await claude.end(1, question("Which?"));
    await a.alfred.idle();
    expect((await a.state()).messages.map(({ text }) => text)).toEqual(["a thing", "Which?"]);
  });

  it("the engine's stop leaves nothing of it, and another engine never has it", async () => {
    await speaking();
    expect(a.newAlfred().state()).not.toHaveProperty("speaking");
    await a.alfred.stop();
    await nothingLeft();
    expect(a.newAlfred().state()).not.toHaveProperty("speaking");
  });
});

it("he is told which repo he is in, and not to describe the rest of the app", async () => {
  const a = await alfredWorld([{ answer: question("Which?") }]);
  await a.say("a thing");
  const [call] = await a.claudeCalls();
  expect(call?.stdin.split("\n")[0]).toBe(`You are in the repository ${REPO}.`);
  const system = call?.args[(call?.args.indexOf("--append-system-prompt") ?? 0) + 1];
  expect(system).toContain("Never describe any other part of it");
  await a.close();
});
