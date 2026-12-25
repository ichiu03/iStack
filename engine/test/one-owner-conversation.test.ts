// One agent owns its ticket: its next run goes on with the conversation the last one had, told only what
// is new, and pays only for itself. The conversation stays private and goes once the ticket is over.
// Claude is a pretend one that reports the whole conversation's cost, as the real one does.
import { readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { KEY } from "../../test-support/cant-do-world.ts";
import { type Act, MARKER } from "../../test-support/fake-resuming-claude.ts";
import {
  approvedWorld,
  filesUnder,
  type OneOwnerWorld,
} from "../../test-support/one-owner-world.ts";
import { takeNewer } from "../../test-support/pstack-world.ts";
import { MOST_BYTES } from "../src/conductor/conversations.ts";
import { decisionsFile } from "../src/conductor/decision-log.ts";
import { inStore } from "../src/conductor/store.ts";

let w: OneOwnerWorld;
const start = async (...plan: Act[]) => {
  w = await approvedWorld(...plan);
};
afterEach(async () => {
  vi.restoreAllMocks();
  await w.close();
});

const flagOf = (args: string[], name: string) => args[args.indexOf(name) + 1];
/** The settings' sandbox rules a call was given. */
const sandboxOf = (args: string[]) =>
  JSON.parse(flagOf(args, "--settings") ?? "{}").sandbox.filesystem;

describe("the next run of a ticket", { timeout: 60_000 }, () => {
  it("goes on with the last one's conversation, on its own branch, told only what is new", async () => {
    await start("nothing", "pr");
    await w.go();
    await w.merges("other.md", "Rename the other page");
    await w.go();
    const [first, second] = await w.calls();
    expect(first?.args).not.toContain("--resume");
    expect(second?.args).toContain("--fork-session");
    expect(second?.before).toContain(MARKER); // the conversation itself
    const [, run] = w.attempts();
    expect(flagOf(second?.args ?? [], "--session-id")).toBe(run?.session);
    expect(run?.branch).toBe("istack/7/claude-code/2");
    const brief = second?.brief ?? "";
    expect(brief).toContain("it ended without asking for a PR"); // what failed
    expect(brief).toContain("Rename the other page"); // what came into the default branch since
    expect(brief).toContain("other.md");
    expect(brief).toContain(run?.branch);
    expect(brief).toContain(second?.cwd);
    // Its new decision log, and what its comment step looks at now: the ones it remembers are gone.
    expect(brief).toContain(decisionsFile(run?.log ?? ""));
    expect(brief).toContain(`git diff ${w.git("rev-parse", "origin/main")}`);
    expect(brief).not.toContain("The body of issue 7."); // the ticket, which it has already
    expect(brief).not.toContain("## AGENTS.md");
    expect(await w.log(2)).toContain("goes on with the conversation of attempt 1");
    expect(w.state()).toBe("in_review");
  });

  it("is told the ticket again when it changed since", async () => {
    await start("nothing", "nothing", "nothing");
    await w.go(3); // two tries and a last look
    w.requeue();
    w.github.issue = { ...w.github.issue, body: "Another thing altogether." };
    await w.sync();
    await w.approve();
    await w.go();
    const last = (await w.calls()).at(-1);
    expect(last?.args).toContain("--resume");
    expect(last?.brief).toContain("Another thing altogether.");
  });

  it("works by the pstack its conversation began with, though a newer one came since", async () => {
    await start("nothing", "pr");
    const store = w.file("conductor.db");
    await takeNewer(store, "The first line.");
    await w.go();
    await takeNewer(store, "The second line.");
    await w.go();
    const [first, second] = await w.calls();
    expect(first?.brief).toContain("The first line.");
    expect(second?.args).toContain("--resume");
    expect(second?.brief).not.toContain("poteto mode"); // it has that already
    const works = /works by pstack .*/.exec(await w.log(1))?.[0];
    expect(works).toBeDefined();
    expect(await w.log(2)).toContain(works);
  });

  it("is told so, with the new router, when the one it began with may be used no more", async () => {
    await start("nothing", "pr");
    const store = w.file("conductor.db");
    await takeNewer(store, "The first line.");
    await w.go();
    inStore(store, (all) => all.answerUpdate(1, "left"));
    await w.go();
    const [, second] = await w.calls();
    expect(second?.args).toContain("--resume");
    expect(second?.brief).toMatch(/^You work in pstack's poteto mode\./);
    expect(second?.brief).not.toContain("The first line.");
    expect(second?.brief).toContain("It has changed since: go by the skill above");
  });

  const whole = (brief = "") => {
    expect(brief).toContain("The body of issue 7.");
    expect(brief).toContain("## AGENTS.md");
  };

  it.each<[string, (file: string) => unknown, string]>([
    ["missing", (file) => rmSync(dirname(file), { recursive: true }), "no earlier conversation"],
    ["unreadable", (file) => writeFileSync(file, "{half a li\n"), "it can't be read"],
    ["too long", (file) => writeFileSync(file, Buffer.alloc(MOST_BYTES + 1)), "it is too long"],
  ])("starts over with the whole brief when the conversation is %s", async (_, spoil, why) => {
    await start("nothing", "pr");
    await w.go();
    spoil(w.conversations()[0] as string);
    await w.go();
    const [, second, third] = await w.calls();
    expect(second?.args).not.toContain("--resume");
    whole(second?.brief);
    expect(third).toBeUndefined();
    expect(await w.log(2)).toMatch(new RegExp(`starts over, with the whole brief: .*${why}`));
    expect(w.state()).toBe("in_review");
  });

  it.each<Act>(["refuses", "too-long"])(
    "starts over in the same run when Claude Code %s the conversation, and says nothing of it",
    async (how) => {
      await start("nothing", how, "pr");
      await w.go(2);
      const [, second, third] = await w.calls();
      expect(second?.args).toContain("--resume");
      expect(third?.args).not.toContain("--resume");
      whole(third?.brief);
      expect(w.attempts().map(({ outcome }) => outcome)).toEqual(["failed", "pr"]);
      const log = await w.log(2);
      expect(log).toContain("starts over, with the whole brief: Claude Code couldn't go on");
      expect(log).not.toContain(MARKER);
      expect(w.ledger()[1]?.tokens.output).toBe(100_000);
    },
  );
});

describe("what a run that goes on costs", { timeout: 60_000 }, () => {
  it("is only its own, in the ledger, the live figure, the day's total and its limit", async () => {
    await start("nothing", "hangs");
    await w.go();
    const [first] = w.attempts();
    const one = first?.usd ?? 0;
    expect(one).toBeGreaterThan(0);
    w.pass(60_000);
    await w.starts.poll();
    await vi.waitFor(() => expect(w.attempts()[1]?.usd).toBeGreaterThan(0), { timeout: 20_000 });
    expect(w.attempts()[1]?.usd).toBeCloseTo(one, 6); // live, while it runs
    await w.runner.stopRun(KEY);
    await w.starts.idle();
    await w.runner.idle();
    const second = (await w.calls())[1];
    expect(second?.before).toContain('"output_tokens":100000'); // the first run's, which it carries
    const [a, b] = w.ledger();
    expect(b.tokens).toEqual(a.tokens);
    expect(b.usd).toBeCloseTo(one, 6);
    expect(b.sessions).toEqual([w.attempts()[1]?.session]);
    expect(Date.parse(b.started_at)).toBeGreaterThan(Date.parse(a.ended_at) - 1);
    expect(w.read((s) => s.spentSince("2000-01-01"))).toBeCloseTo(one * 2, 6);
    // Claude Code's own limit counts the new call alone, so it is the ticket's whole budget again.
    const limit = ({ args = [] as string[] } = {}) => flagOf(args, "--max-budget-usd");
    expect(limit(second)).toBe(limit((await w.calls())[0]));
    expect(w.attempts()[1]?.outcome).toBe("stopped"); // by the user, not by a limit the first one used up
  });
});

describe("a ticket's conversation", { timeout: 60_000 }, () => {
  it("is private to the user, and no worker may read or write it", async () => {
    await start("nothing");
    await w.go();
    const [file = ""] = w.conversations();
    expect(readFileSync(file, "utf8")).toContain(MARKER);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    for (let dir = dirname(file); dir !== w.w.dir; dir = dirname(dir)) {
      expect(statSync(dir).mode & 0o777).toBe(0o700);
    }
    const { args = [] } = (await w.calls())[0] ?? {};
    const folder = w.file("conversations");
    expect(sandboxOf(args).denyRead).toContain(folder);
    expect(sandboxOf(args).denyWrite).toContain(folder);
  });

  it("is nowhere but in its own folder, however the runs went", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await start("nothing", "refuses", "nothing", "looks");
    await w.go(3);
    expect((await w.calls()).map(({ act }) => act)).toEqual([
      ...["nothing", "refuses", "nothing", "looks"],
    ]);
    expect(w.state()).toBe("needs_user");
    // Claude Code's own history (`claude`), and what the pretend one noted for this test.
    const left = filesUnder(w.w.dir, ["conversations", "claude"]).filter(
      (file) => file !== w.file("calls.jsonl"),
    );
    expect(left.filter((file) => readFileSync(file).includes(MARKER))).toEqual([]);
    expect(left.some((file) => file.endsWith(".brief.md"))).toBe(true);
    expect((await w.calls()).filter(({ brief }) => brief.includes(MARKER))).toEqual([]);
    expect(JSON.stringify(await w.shown())).not.toContain(MARKER);
    expect(JSON.stringify(w.ghCalls)).not.toContain(MARKER);
    expect(JSON.stringify(errors.mock.calls)).not.toContain(MARKER);
  });

  it("says nothing of itself when it can't be kept, and the next run starts over", async () => {
    await start("nothing", "nothing");
    await mkdir(w.file("conversations"));
    await writeFile(join(w.file("conversations"), "owner"), "in the way");
    await w.go(2);
    const log = await w.log(1);
    expect(log).toContain("couldn't keep its conversation");
    expect(log).not.toContain(MARKER);
    expect((await w.calls())[1]?.args).not.toContain("--resume");
  });

  it("goes once its ticket has merged, and once it was closed with nothing going on", async () => {
    await start("nothing", "pr");
    await w.go(2);
    expect(w.conversations()).toHaveLength(1);
    w.read((s) => s.setState(KEY.repo, KEY.number, "merged", w.clock.now));
    await w.go();
    expect(w.conversations()).toEqual([]);
    await w.close();

    await start("nothing", "nothing");
    await w.go(3);
    expect(w.conversations()).toHaveLength(1); // its ticket is with the user, who may go on with it
    w.github.issue = { ...w.github.issue, state: "CLOSED" };
    await w.sync();
    await w.go();
    expect(w.conversations()).toEqual([]);
  });
});
