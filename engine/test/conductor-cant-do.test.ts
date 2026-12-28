// A run that hands in no pull request, or one it can't fully prove: a ticket its agent says can't be
// done, other problems it spotted, a run cut short, and what is kept of its work. Real git, the real
// Claude Code adapter, and a pretend `claude` that does what each test's script says.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ASKS,
  type CantDoWorld,
  COMMITS,
  cantDoWorld,
  ends,
  HANGS,
  KEY,
  WORK,
} from "../../test-support/cant-do-world.ts";
import { leftForYes } from "../src/review/markdown.ts";

let x: CantDoWorld;
beforeEach(async () => {
  x = await cantDoWorld();
});
afterEach(() => x.close());

const TOKEN = `ghp_${"a".repeat(36)}`;
/** Shell that hands in this ticket problem. */
const problem = (why: string) => `cat > "$box/ticket-problem.md" <<'EOF'\n${why}\nEOF\n`;
/** Shell that hands in this list of other problems. */
const drafts = (list: string) => `cat > "$box/drafts.md" <<'EOF'\n${list}\nEOF\n`;

/** Runs the ticket with `script`, which hangs at its end, until its time is up. */
async function goesQuiet(script: string) {
  await x.start(`${script}${HANGS}`);
  await vi.waitFor(() => expect(existsSync(x.file("hanging"))).toBe(true), 20_000);
  x.timing.minuteMs = 0.001;
  await x.runner.idle();
  x.timing.minuteMs = 60_000;
  return x.attempts().at(-1);
}

describe("a ticket its agent says can't be done", () => {
  const WHY = "The page it names, `docs/old.md`, was removed in May. Which page should change?";
  const SAYS = `The agent's own words: “${WHY}”`;

  it("goes straight to the user with the agent's own reason, and isn't a failed try", async () => {
    const attempt = await x.run(`${problem(WHY)}${ends()}`);
    expect(attempt).toMatchObject({ outcome: "ticket_problem", reason: WHY, pr: null });
    const ticket = await x.shown();
    expect(ticket.state).toBe("needs_user");
    expect(ticket.last_try).toMatchObject({ outcome: "ticket_problem", failures: 0, why: SAYS });
    expect(x.failures()).toBe(0);
    const labelled = x.calls.filter((args) => args.includes("status:needs-user"));
    expect(labelled.map((args) => args.slice(0, 3))).toEqual([["issue", "edit", "7"]]);
  });

  it("opens no pull request, even when it asked for one, and keeps its work", async () => {
    await x.run(`${WORK}${problem(WHY)}${ASKS}${ends()}`);
    expect(x.calls.some((args) => args[1] === "create")).toBe(false);
    expect(x.saved()).toEqual(expect.arrayContaining(["committed.txt", "uncommitted.txt"]));
    expect((await x.shown()).last_try?.why).toBe(
      `${SAYS} What it had done is saved for the next try.`,
    );
  });

  it("counts as one however the run then ended, but for the user's own stop", async () => {
    const cut = await goesQuiet(problem(WHY));
    expect(cut).toMatchObject({ outcome: "ticket_problem", reason: WHY });
    await x.runner.idle();
    x.requeue();
    await rm(x.file("hanging"));
    await x.start(`${problem(WHY)}${HANGS}`);
    await vi.waitFor(() => expect(existsSync(x.file("hanging"))).toBe(true), 20_000);
    await x.runner.stopRun(KEY);
    await x.runner.idle();
    expect(x.attempts().at(-1)?.outcome).toBe("stopped");
  });

  it("says when the issue changed since, so the ticket can be tried as it now is", async () => {
    await x.run(`${problem(WHY)}${ends()}`);
    expect((await x.shown()).last_try?.changed).toBeUndefined();
    x.github.issue.body = "Change docs/new.md instead.";
    await x.sync();
    expect((await x.shown()).last_try?.changed).toBe(true);
  });

  it("shows no secret or path of this Mac that it wrote there", async () => {
    await x.run(`${problem(`The key ${TOKEN} is wrong.`)}${ends()}`);
    expect(x.attempts()[0]?.reason).toBe("(left out: it holds what looks like a GitHub token)");
    x.requeue();
    await x.run(`echo "See $PWD/docs/a.md and /home/me/secret.txt." > "$box/ticket-problem.md"
${ends()}`);
    const { reason } = x.attempts()[1] ?? {};
    expect(reason).toContain("See docs/a.md and ");
    expect(reason).not.toContain("/home/me");
  });

  it("isn't one when the file is empty, and says so when it can't be read", async () => {
    const empty = await x.run(`echo > "$box/ticket-problem.md"\n${ends()}`);
    expect(empty.outcome).toBe("failed");
    await writeFile(x.file("private.txt"), "not the worker's to read\n");
    const linked = await x.run(`ln -s "$here/private.txt" "$box/ticket-problem.md"\n${ends()}`);
    expect(linked).toMatchObject({ outcome: "ticket_problem" });
    expect(linked.reason).toMatch(/^It gave a reason iStack couldn't read: /);
    expect(linked.reason).not.toContain("not the worker's");
  });
});

describe("other problems a run spotted", () => {
  const LIST = `Two things.\n\n## The footer link is dead\nIt points at /old, in \`docs/index.md\`.\n
## Typo in the title\n`;

  it("are kept for draft tickets, whatever became of the run's own work", async () => {
    const attempt = await x.run(`${WORK}${drafts(LIST)}${ASKS}${ends()}`);
    expect(attempt.outcome).toBe("pr");
    const kept = x.read((store) => store.spotted(KEY.repo));
    expect(kept).toMatchObject([
      { ...KEY, attempt: 1, n: 1, title: "The footer link is dead" },
      { ...KEY, attempt: 1, n: 2, title: "Typo in the title", body: "" },
    ]);
    expect(kept[0]?.body).toContain("docs/index.md");
    expect(x.read((store) => store.spotted("octo/other"))).toEqual([]);
  });

  it("aren't a silent failure when they are all it handed in", async () => {
    const { reason, outcome } = await x.run(`${drafts(LIST)}${ends()}`);
    expect(outcome).toBe("failed");
    expect(reason).toBe("it ended without asking for a PR, but listed 2 other problems");
    expect((await x.shown()).again?.why).toBe(
      "It listed other problems it spotted, but handed in no work for this ticket.",
    );
    expect(await readFile(x.attempts()[0]?.log as string, "utf8")).toContain(
      "it listed 2 other problems",
    );
  });

  it("are one problem in a list with no heading, and never more than 50", async () => {
    await x.run(`${drafts("- The footer link is dead\nSee docs/index.md.")}${ends()}`);
    await x.run(`${drafts(Array.from({ length: 60 }, (_, i) => `## P${i}`).join("\n"))}${ends()}`);
    const kept = x.read((store) => store.spotted(KEY.repo));
    expect(kept.filter((one) => one.attempt === 1)).toMatchObject([
      { title: "The footer link is dead", body: "See docs/index.md." },
    ]);
    expect(kept.filter((one) => one.attempt === 2)).toHaveLength(50);
  });
});

describe("what counts as a failed try", () => {
  const down = new Error("error connecting to api.github.com");

  it("isn't a run whose PR GitHub couldn't take, by the engine's own call", async () => {
    x.github.fails = async (args) => {
      if (args[1] === "create") throw down;
    };
    const attempt = await x.run(`${WORK}${ASKS}${ends()}`);
    expect(attempt).toMatchObject({ outcome: "outside", pr: null });
    expect(x.failures()).toBe(0);
    expect((await x.shown()).state).toBe("approved"); // it goes on by itself
    expect(x.saved()).toContain("uncommitted.txt");
  });

  it("is one whose worker says in its result that GitHub couldn't be reached", async () => {
    const result = { subtype: "error_during_execution", is_error: true, result: String(down) };
    expect((await x.run(`${ends(result)}exit 1\n`)).outcome).toBe("failed");
    expect(x.failures()).toBe(1);
  });

  it("is one whose worker says so in the title of a PR that GitHub refuses", async () => {
    x.github.fails = async (args) => {
      if (args[1] === "create")
        throw new Error(`Command failed: gh ${args.join(" ")}\nGraphQL: No commits between`);
    };
    const asks = ASKS.replace("Its title", "Fix the connection refused error");
    expect((await x.run(`${WORK}${asks}${ends()}`)).outcome).toBe("failed");
    expect(x.failures()).toBe(1);
  });

  it.each([
    ["a usage limit", { api_error_status: 429, result: "limit" }],
    ["Claude's API being down", { api_error_status: 529, result: "Overloaded" }],
  ])("isn't a run cut short by %s", async (_what, event) => {
    const result = { subtype: "success", is_error: true, terminal_reason: "api_error", ...event };
    const attempt = await x.run(`${WORK}${ends(result)}exit 1\n`);
    expect(attempt.outcome).toBe("outside");
    expect(x.failures()).toBe(0);
    expect(x.saved()).toContain("uncommitted.txt");
  });

  it("is a run that went quiet for the second time in a row with nothing to show, and not one whose work is kept", async () => {
    expect((await goesQuiet(""))?.outcome).toBe("quiet");
    expect(x.failures()).toBe(0);
    await rm(x.file("hanging"));
    expect((await goesQuiet(""))?.outcome).toBe("failed");
    expect(x.failures()).toBe(1);
    await rm(x.file("hanging"));
    expect((await goesQuiet(WORK))?.outcome).toBe("quiet");
    expect(x.failures()).toBe(1);
    expect((await x.shown()).again).toMatchObject({
      try: 2,
      why: "Nothing was heard of it for long, so iStack stopped it. What it had done is saved for the next try.",
    });
  });

  it("isn't one the user stopped, whose work is kept too", async () => {
    await x.start(`${WORK}${HANGS}`);
    await vi.waitFor(() => expect(existsSync(x.file("hanging"))).toBe(true), 20_000);
    await x.runner.stopRun(KEY);
    await x.runner.idle();
    expect(x.attempts()[0]?.outcome).toBe("stopped");
    expect(x.failures()).toBe(0);
    expect(x.saved()).toContain("uncommitted.txt");
    expect((await x.shown()).last_try).toMatchObject({ outcome: "stopped", saved: true });
  });
});

describe("the work of a run that was cut short", () => {
  it("is saved, committed or not, before its clone goes, and the next try can get at it", async () => {
    const attempt = await goesQuiet(WORK);
    expect(existsSync(attempt?.worktree as string)).toBe(false);
    expect(x.saved()).toEqual(expect.arrayContaining(["committed.txt", "uncommitted.txt"]));
    const log = await readFile(attempt?.log as string, "utf8");
    expect(log).toContain(`saved its work: git fetch ${x.mirror} refs/istack/saved/7-1`);
    expect((await x.shown()).again?.why).toContain("What it had done is saved for the next try.");

    await x.run(
      `git show saved-work:uncommitted.txt > "$here/seen"\nls > "$here/files"\n${ends()}`,
    );
    expect(await readFile(x.file("seen"), "utf8")).toBe("rest\n");
    expect(await readFile(x.file("files"), "utf8")).toContain("committed.txt"); // put back in its clone
    const brief = await x.brief();
    expect(brief).toContain("Attempt 1 on this ticket left work it never handed in.");
    expect(brief).toContain("git diff HEAD...saved-work");
  });

  it("is saved when Claude Code itself stops it at its dollar budget", async () => {
    const result = { subtype: "error_max_budget_usd", is_error: true };
    const attempt = await x.run(`${WORK}${ends(result)}exit 1\n`);
    expect(attempt.outcome).toBe("killed");
    expect(x.saved()).toContain("uncommitted.txt");
    expect(x.failures()).toBe(0);
  });

  it("isn't offered to a try after one that handed in its work", async () => {
    await x.run(`${WORK}${ends()}`);
    expect(x.read((store) => store.lastSaved(KEY.repo, 7))).toBe(1);
    await x.run(`${WORK}${ASKS}${ends()}`);
    expect(x.read((store) => store.lastSaved(KEY.repo, 7))).toBeUndefined();
  });

  it("never holds a secret: the file with it is left out, and the user is told", async () => {
    const attempt = await goesQuiet(`${WORK}echo 'key = "${TOKEN}"' > .config\n`);
    expect(x.saved()).toEqual(expect.arrayContaining(["committed.txt", "uncommitted.txt"]));
    expect(x.saved()).not.toContain(".config");
    expect((await x.shown()).again?.why).toContain(
      "What it had done is saved for the next try, but for .config (it holds something that looks like a password or a key).",
    );
    expect(await readFile(attempt?.log as string, "utf8")).not.toContain(TOKEN);
  });

  it("keeps no commit that holds a secret, even one a later commit takes out: only the files", async () => {
    const secret = `echo 'key = "${TOKEN}"' > a.txt\n${COMMITS}rm a.txt\necho b > b.txt\n${COMMITS}`;
    await goesQuiet(secret);
    expect(x.saved()).toContain("b.txt");
    expect(x.inMirror("log", "-p", "refs/istack/saved/7-1")).not.toContain(TOKEN);
    expect(x.failures()).toBe(0);
    expect((await x.shown()).again?.why).toContain(
      "Its last 2 commits are kept as uncommitted changes: something in them looks like a password or a key.",
    );
  });

  it("leaves out ignored files, packages and repositories inside it", async () => {
    await x.run(`echo ignored.txt > .gitignore
echo no > ignored.txt
mkdir -p a/node_modules/p inner && echo no > a/node_modules/p/i.js && echo yes > a/b.txt
git init -q inner && echo no > inner/file.txt
${ends()}`);
    expect(x.saved()).toEqual(expect.arrayContaining([".gitignore", "a/b.txt"]));
    expect(x.saved().filter((path) => /ignored\.txt|node_modules|inner/.test(path))).toEqual([]);
  });

  it("runs nothing the worker planted, and reads nothing outside the clone", async () => {
    await writeFile(x.file("private.txt"), "not the worker's to read\n");
    const script = `printf '#!/bin/sh\\ntouch "%s/ran"\\ncat\\n' "$here" > run.sh && chmod +x run.sh
for hook in .git/hooks/*; do cp run.sh "\${hook%.sample}"; done
echo '* filter=evil' > .gitattributes
ln -s "$here/private.txt" link
`;
    await x.run(`${script}${ends()}`);
    expect(x.saved()).toContain("run.sh");
    expect(x.saved()).not.toContain("link");
    expect((await x.shown()).again?.why).toContain("but for link (it is a link)");
    expect(existsSync(x.file("ran"))).toBe(false);

    await x.run(`${script}git config filter.evil.clean "$PWD/run.sh"
git config core.fsmonitor "$PWD/run.sh"
${ends()}`);
    expect((await x.shown()).again?.why).toContain("What it had done couldn't be saved");
    expect(existsSync(x.file("ran"))).toBe(false);
  });

  it("isn't taken from a file that is also another file, which it may not be allowed to read", async () => {
    await writeFile(x.file("private.txt"), "not the worker's to read\n");
    await x.run(`${WORK}ln "$here/private.txt" hard.txt\n${ends()}`);
    expect(x.saved()).toEqual(expect.arrayContaining(["committed.txt", "uncommitted.txt"]));
    expect(x.saved()).not.toContain("hard.txt");
    expect((await x.shown()).again?.why).toContain(
      "but for hard.txt (it is also another file, which may be outside the clone)",
    );
  });

  it("isn't read with a submodule in its branch, which git would run in", async () => {
    await x.run(`git init -q sub
git -C sub -c user.name=w -c user.email=w@example.com commit -q --allow-empty -m s
git add sub 2>/dev/null && ${COMMITS}echo rest > uncommitted.txt
${ends()}`);
    expect(x.saved()).toContain("sub");
    expect(x.saved()).not.toContain("uncommitted.txt");
    expect((await x.shown()).again?.why).toContain("What it had committed is saved");
  });

  it("leaves nothing of the saving behind in the mirror", async () => {
    await x.run(`${WORK}${ends()}`);
    expect(x.saved()).toContain("uncommitted.txt");
    expect((await readdir(x.mirror)).filter((name) => name.startsWith("saving-"))).toEqual([]);
  });
});

describe("a finished run's words", () => {
  it("message nobody: not in its commits, nor in its pull request's title or body", async () => {
    const says = COMMITS.replace("Its work", "Thank @octocat");
    const asks = ASKS.replace("Its title", "For @octocat").replace("Its body", "cc @octo/core");
    const attempt = await x.run(`echo a > a.txt\n${says}${asks}${ends()}`);
    expect(attempt).toMatchObject({ outcome: "pr", pr: 107 });
    const pushed = ["-C", x.w.origin, "log", "-1", "--format=%B", attempt.branch];
    expect(execFileSync("git", pushed, { encoding: "utf8" }).trim()).toBe("Thank @\u200boctocat");
    const create = x.calls.find((args) => args.includes("create")) ?? [];
    expect(create[create.indexOf("--title") + 1]).toBe("For @\u200boctocat");
    const handed = await readFile(attempt.log.replace(/\.log$/, ".pr-body.md"), "utf8");
    expect(handed).toContain("cc @\u200bocto/core");
  });

  it("close no other ticket: not in its commits, nor in its pull request's title", async () => {
    const says = COMMITS.replace("Its work", "Tidy up, and fixes #31 and octo/core#5 too");
    const asks = ASKS.replace("Its title", "Closes: #31, for the page");
    const attempt = await x.run(`echo a > a.txt\n${says}${asks}${ends()}`);
    expect(attempt).toMatchObject({ outcome: "pr", pr: 107 });
    const pushed = ["-C", x.w.origin, "log", "-1", "--format=%B", attempt.branch];
    const message = execFileSync("git", pushed, { encoding: "utf8" }).trim();
    expect(message).toBe("Tidy up, and #31 and octo/core#5 too");
    const create = x.calls.find((args) => args.includes("create")) ?? [];
    expect(create[create.indexOf("--title") + 1]).toBe("#31, for the page");
    const handed = await readFile(attempt.log.replace(/\.log$/, ".pr-body.md"), "utf8");
    expect(handed).toMatch(/^Closes #7$/m); // its own still is
  });
});

describe("a done criterion its agent says it couldn't prove", () => {
  it("is finished work waiting for the user, not a failed try", async () => {
    const row = "| C2 | inconclusive | It needs a Mac, and there is none here. |";
    let handed = "";
    x.github.fails = async (args) => {
      if (args[1] === "create")
        handed = await readFile(args[args.indexOf("--body-file") + 1] as string, "utf8");
    };
    const body = `echo 'T' > "$box/pr-title.txt"\necho '${row}' > "$box/pr-body.md"\n`;
    const attempt = await x.run(`${WORK}${body}${ends()}`);
    expect(attempt).toMatchObject({ outcome: "pr", pr: 107 });
    const ticket = await x.shown();
    expect([ticket.state, ticket.last_try]).toEqual(["in_review", undefined]);
    expect(x.failures()).toBe(0);
    expect(handed).toContain(row); // where the window reads the reason (core-view.ts)
    expect(await x.brief()).toMatch(/That is an honest answer, not a failed try/);
  });
});

describe("the brief", () => {
  it("gives the words for a part left for the user's yes that its review knows it by", async () => {
    await x.run(ends());
    const [, words = ""] = /in these words:\s+`([^`]+)`/.exec(await x.brief()) ?? [];
    expect(leftForYes(`C2: ${words}`)).toBe(true);
    expect(leftForYes("C2: inconclusive: no time left")).toBe(false);
  });

  it("says what to do with a gap, a ticket problem, an unproven criterion and other problems", async () => {
    await x.run(ends());
    const brief = await x.brief();
    const [, outbox] = /`([^`]+)\/ticket-problem\.md`/.exec(brief) ?? [];
    expect(outbox).toBeTruthy();
    expect(brief).toContain(`${outbox}/drafts.md`);
    expect(brief).toMatch(/small gap in the ticket.*undone later: decide, and note it/);
    expect(brief).toMatch(/wrong, impossible, or too unclear/);
    expect(brief).toMatch(/can't prove a done criterion, say so: mark it inconclusive/);
    expect(brief).not.toContain("saved-work");
  });

  it("has what always asks the user left as a draft, which waits while the rest goes out as a pull request", async () => {
    const title = "Needs your yes: drop the old users table";
    const list = `## ${title}\nRun \`DROP TABLE users\` on the live store.\n**Door:** one-way: its rows\n`;
    const attempt = await x.run(`${WORK}${drafts(list)}${ASKS}${ends()}`);
    const brief = await x.brief();
    const at = brief.indexOf("## What waits for the user's yes");
    expect(at).toBeGreaterThan(0);
    const part = brief.slice(at, brief.indexOf("\n## ", at + 5)).replace(/\s+/g, " ");
    for (const said of [
      "Never in this run, even if the ticket asks for it: deleting data, deploying or publishing, force-pushing, messaging other people, and changing an existing test",
      "Finish the rest, so that it stands and passes without that part.",
      "drafts.md` as `## Needs your yes: <what>`",
      "mark its criterion inconclusive",
      "that is no reason to stop, whatever AGENTS.md says of such acts",
      "Only a ticket of which nothing stands without that part is impossible",
    ])
      expect(part).toContain(said);
    expect(brief).not.toContain("it is impossible as written");
    expect(brief.replace(/\s+/g, " ")).toContain(
      "If nothing of the ticket can be done without it,",
    );
    expect(attempt).toMatchObject({ outcome: "pr", pr: 107 });
    expect((await x.shown()).state).toBe("in_review");
    const [kept] = x.read((store) => store.spotted(KEY.repo));
    expect(kept).toMatchObject({ ...KEY, title });
    expect(kept?.body).toContain("DROP TABLE users");
    expect(kept?.body).toContain("**Door:** one-way: its rows");
  });
});
