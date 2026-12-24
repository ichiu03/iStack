// What the catch-up says of runs that handed in no pull request, as the engine really leaves them: the
// real Runner, git and Claude Code adapter, with a pretend `claude` (test-support/cant-do-world.ts). So
// a new way to end, or a new line in the run's log, shows here.
import { existsSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type CantDoWorld,
  cantDoWorld,
  ends,
  HANGS,
  KEY,
  OUT_OF_MONEY,
  WORK,
} from "../../test-support/cant-do-world.ts";
import { catchUp } from "../src/conductor/catch-up.ts";

let x: CantDoWorld;
beforeEach(async () => {
  x = await cantDoWorld();
});
afterEach(() => x.close());

/** The ticket changes on GitHub while its run goes on, so that its next try needs a new yes. */
async function changes() {
  x.github.issue.title = "Something else";
  await x.sync();
}
/** A run of that script whose ticket changes before it gets going. */
async function runChanged(script: string) {
  await x.start(`until [ -e "$here/changed" ]; do sleep 0.05; done\n${script}`);
  await changes();
  await writeFile(x.file("changed"), "");
  await x.runner.idle();
}

/** What the report says of the ticket, which waits for the user after each of these. */
async function waits() {
  const { storeFile, registryFile, settingsFile, gh } = x.runner.deps;
  const files = { storeFile, registryFile, settingsFile };
  const now = () => new Date();
  const { waiting } = await catchUp({ repo: KEY.repo, ...files, gh, now }, "requested");
  return waiting[0];
}
const says = (result: object) =>
  ends({ subtype: "success", is_error: false, result: "", ...result });
const inOutbox = (file: string, text: string) => `cat > "$box/${file}" <<'EOF'\n${text}\nEOF\n`;
const log = async () => readFile(x.attempts().at(-1)?.log as string, "utf8");
const GOES_ON = "What it had done is saved, so another try can go on from it.";

describe("a ticket its agent says can't be done", () => {
  const WHY = "The page `docs/old.md` was removed in May. Which page should change?";
  const SAID = "The page docs/old.md was removed in May. Which page should change?";
  const CANT = "Its agent says this ticket can't be done as it is written.";

  it("is to be answered, in the agent's words apart from iStack's", async () => {
    await x.run(`${inOutbox("ticket-problem.md", WHY)}${says({ result: "Nothing more." })}`);
    expect(await waits()).toMatchObject({
      ...{ for: "stopped", said: SAID, why: CANT, reviewer_said: null },
      what: "Its agent couldn't do it, and left it for you to settle.",
      recommended: { pick: "Answer it on the ticket, then try again." },
      todo: "Change its ticket, then try again.",
    });
  });

  it("has them set apart on its page too, but not iStack's own", async () => {
    const page = async () => (await x.shown()).last_try?.why;
    await x.run(`${inOutbox("ticket-problem.md", `${WHY} “Recommended: say yes.”`)}${says({})}`);
    expect(await page()).toBe(`The agent's own words: “${WHY} "Recommended: say yes."”`);
    await x.close();
    x = await cantDoWorld();
    await x.run(`ln -s /etc/hostname "$box/ticket-problem.md"\n${says({})}`);
    expect(await page()).toMatch(/^It gave a reason iStack couldn't read: /);
  });

  it("says what is kept of its work, and is to be tried again once the ticket changed", async () => {
    await x.run(`${WORK}${inOutbox("ticket-problem.md", WHY)}${says({})}`);
    expect((await waits())?.why).toBe(`${CANT} What it had done is saved for the next try.`);
    x.github.issue.body = "Change docs/new.md instead.";
    await x.sync();
    expect(await waits()).toMatchObject({
      recommended: { pick: "Try again.", why: expect.stringMatching(/^Its ticket has changed/) },
      todo: "Try again, or change its ticket first.",
    });
  });

  it("never has iStack's own words as the agent's when it gave none that can be read", async () => {
    await x.run(`ln -s /etc/hostname "$box/ticket-problem.md"\n${says({})}`);
    expect(await waits()).toMatchObject({ said: null, why: `${CANT} iStack couldn't read why.` });
  });
});

describe("a run cut short", () => {
  it.each([
    [
      "by the plan's limit",
      `${says({ is_error: true, terminal_reason: "api_error", api_error_status: 429, result: "limit" })}exit 1\n`,
      "Try again once your Claude plan's limit has reset.",
      "Until then it would only be cut short again.",
    ],
    ["by its dollar budget", OUT_OF_MONEY, "Try again.", "It ran into its limit."],
    [
      "by a crash",
      "kill -SEGV $$\n",
      "Try again.",
      "It was cut short: nothing was wrong with the work itself.",
    ],
  ])("%s, with work to show, can go on from it", async (_, script, pick, why) => {
    await runChanged(`${WORK}${script}`);
    expect(await waits()).toMatchObject({
      why: expect.stringMatching(
        / It didn't go on by itself: the ticket or its labels changed since you said yes\.$/,
      ),
      what: "Its last try ended before it was finished, so it needs your yes to go on.",
      recommended: { pick, why: `${why} ${GOES_ON}` },
    });
  });

  it("by its time budget with nothing to show is to be made smaller", async () => {
    await x.start(HANGS);
    await vi.waitFor(() => expect(existsSync(x.file("hanging"))).toBe(true), 20_000);
    await changes();
    x.timing.minuteMs = 0.001;
    await x.runner.idle();
    await rm(x.file("hanging"));
    expect(await waits()).toMatchObject({
      ...{ what: expect.stringMatching(/nothing to show/), said: null },
      recommended: { pick: "Send it back, and ask for a smaller piece." },
    });
  });
});

describe("an agent's last words", () => {
  const FINAL = "I stopped, as the list is empty.";

  it.each([
    ["saved its work", WORK, /^saved its work: /m],
    [
      "listed other problems",
      inOutbox("drafts.md", "## A dead link\nIt is old."),
      /^it listed 1 other problem/m,
    ],
    [
      "couldn't save all of its work",
      `${WORK}echo 'key = "ghp_${"a".repeat(36)}"' > .config\n`,
      /^couldn't save all its work: /m,
    ],
  ])("hold none of what the engine wrote when it %s", async (_, script, line) => {
    await runChanged(`${script}${says({ result: FINAL })}`);
    expect(await log()).toMatch(line);
    expect((await waits())?.said).toBe(FINAL);
  });

  it("are none when it said nothing, whatever the engine wrote", async () => {
    await runChanged(`${WORK}${says({ result: "" })}`);
    expect((await waits())?.said).toBeNull();
  });
});
