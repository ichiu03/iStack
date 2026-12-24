// The user's corrections through Alfred: what they correct is offered as a ticket of its own for
// docs/mistakes.md, one at a time, and the second of a kind as a ticket for a check. Nothing is written
// before the user's yes, and the rows hold nothing that is private or that hides something from them.
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ClaudeTurn } from "../../test-support/alfred-claude-cli.ts";
import {
  type AlfredWorld,
  alfredWorld,
  drafts,
  issue,
  question,
  REPO,
  ticketBody,
} from "../../test-support/alfred-world.ts";
import { pushLog } from "../../test-support/mistakes-log.ts";
import { hasPath, inert, MOST_BYTES, namesPath, pastMistakes } from "../src/alfred/mistakes.ts";
import { ROUTES } from "../src/api.ts";
import { readRows, rowLine } from "../src/mistakes.ts";

const OLD = {
  ...{ date: "2026-12-20", what: "A test slept for a second. Fix: wait for it" },
  ...{ by: "the user, sending back #3", check: "none yet" },
};
const LABELS = ["docs", "chore"].map((type) => `type:${type}`);
const SET = ["status:triage", "risk:low", "risk:medium", "complexity:low", "complexity:medium"];
const COMMENT = "Dana at Initech hates this: no sleeping in tests!!";
const mistake = (over = {}) => ({
  ...{
    entry: null,
    what: "A new test waits with a fixed sleep.",
    fix: "wait for the thing itself",
  },
  ...{ kind: "sleeps in tests", files: ["docs/mistakes.md"], ticket: null, like: null },
  ...over,
});
const WHAT =
  "A new test waits with a fixed sleep. In `docs/mistakes.md`. Fix: wait for the thing itself";
const row = (by: string, check = "none yet") =>
  `| 2026-12-23 | ${WHAT} | the user, ${by} | ${check} |`;
const key = { repo: REPO, number: 7 };
/** He changes the ticket, and says what was corrected. */
const changed = (...mistakes: object[]): ClaudeTurn => ({
  answer: { ...drafts("Wait for it"), mistakes },
});
/** He answers with only the list of corrections. */
const list = (...mistakes: object[]): ClaudeTurn => ({ answer: { ...drafts(), mistakes } });

let a: AlfredWorld | undefined;
afterEach(async () => {
  await a?.close();
  a = undefined;
});

/** Alfred on a repo whose log is `log` (null: it keeps none), with ticket #7 sent back. */
async function world(turns: ClaudeTurn[], log: string[] | null = [rowLine(OLD)]) {
  const now = () => new Date("2026-12-23T12:00:00Z");
  const labels = [...LABELS, ...SET, "size:S"];
  const w = await alfredWorld(turns, { issues: [issue(7)], labels, deps: { now } });
  a = w;
  if (log) await pushLog(w.w.checkout, log);
  const { conductorSync, conductorRoute, conductorSendBack } = ROUTES;
  for (const path of [conductorSync, conductorRoute, conductorSendBack]) await w.call(path, key);
  return {
    ...w,
    sendBack: async () => (await w.after(ROUTES.alfredRevise, { ...key, text: COMMENT })).now,
    /** The user's yes, and what they are asked next. */
    yes: async () => (await w.fileIt()).now,
    cancel: async () =>
      (await w.after(ROUTES.alfredCancel, { request: (await w.state()).request })).now,
    issues: async () => (await w.github()).issues,
    asked: async () => (await w.claudeCalls()).at(-1)?.stdin ?? "",
    /** Ticket `number` is done, as the conductor has it. */
    merged: (number: number) =>
      w.store((store) => {
        for (const to of ["approved", "running", "in_review", "merged"] as const)
          store.setState(REPO, number, to, now());
      }),
  };
}
const rowsIn = (body = "") => readRows(body).map(rowLine);

describe("a correction", () => {
  it("leaves the ticket it came with alone, and is offered as a log ticket of its own", async () => {
    const w = await world([changed(mistake())]);
    expect((await w.sendBack()).drafts[0]?.body).toBe(ticketBody());
    const offer = await w.yes();
    expect((await w.issues())[0]?.body).toBe(ticketBody());
    expect(offer).toMatchObject({ phase: "drafted", revises: null, filed: [] });
    expect(offer.messages[0]?.text).toMatch(/^Changed #7\. .*which anyone can read/);
    const [log] = offer.drafts;
    expect(log?.title).toBe("Log a mistake: sleeps in tests");
    expect(log?.reasoning).toContain(row("sending back #7")); // whole, before their yes
    expect(await w.count("issue create")).toBe(0);

    expect(await w.yes()).toMatchObject({ phase: "filed", filed: [41] });
    const filed = (await w.issues()).at(-1);
    expect(rowsIn(filed?.body)).toEqual([row("sending back #7")]);
    expect(filed?.body).not.toMatch(/Dana|Initech/); // never the user's own words
    expect(filed?.labels).toEqual(expect.arrayContaining(["type:docs", "risk:low"]));
  });

  it("can be reworded or taken out before it is filed: his list takes the last one's place", async () => {
    const w = await world([
      changed(mistake({ what: "Dana's test sleeps." }), mistake({ kind: "other" })),
    ]);
    await w.sendBack();
    await w.yes();
    await w.answer([list(mistake({ entry: 1, what: "A test sleeps." }), mistake({ entry: 2 }))]);
    const reworded = await w.more("it names Dana");
    expect(await w.asked()).toContain("Dana's test sleeps.");
    expect(rowsIn(reworded.drafts[0]?.body)).toHaveLength(2);
    expect(reworded.drafts[0]?.body).not.toContain("Dana");
    // Reworded, it is still the one made by sending back #7.
    expect(reworded.drafts[0]?.body).toContain("A test sleeps. In");
    expect(reworded.drafts[0]?.body.match(/sending back #7/g)).toHaveLength(2);

    await w.answer([list(mistake({ entry: 2 }))]);
    expect(rowsIn((await w.more("take the first one out")).drafts[0]?.body)).toEqual([
      row("sending back #7"),
    ]);
    await w.answer([list()]);
    const none = await w.more("take that out too");
    expect(none).toMatchObject({ phase: "cancelled", drafts: [] });
    expect(none.messages.at(-1)?.text).toContain("No mistake is left to log");
    expect(await w.count("issue create")).toBe(0);
  });

  it("given again with changed drafts is one row, not two", async () => {
    const w = await world([{ answer: drafts("Add a test") }, changed(mistake())]);
    await w.say("add a test");
    await w.more(COMMENT);
    await w.answer([changed(mistake({ entry: 1 }))]);
    await w.more("and say why");
    const offer = await w.yes();
    expect(rowsIn(offer.drafts[0]?.body)).toEqual([row("changing the plan for #41")]);
  });

  it("waits while a log ticket is open, and goes in the next one with the others", async () => {
    const w = await world([list(mistake())]);
    await w.say("log this");
    await w.yes();
    for (const what of ["Second.", "Third."]) {
      await w.answer([{ answer: { ...drafts(what), mistakes: [mistake({ what })] } }]);
      await w.say(what);
      expect((await w.yes()).phase).toBe("filed"); // #41 is open: nothing is asked
    }
    w.merged(41);
    await w.answer([{ answer: drafts("More") }]);
    await w.say("more");
    const { drafts: next } = await w.yes();
    expect(next[0]?.title).toBe("Log 2 mistakes");
    expect(rowsIn(next[0]?.body).join()).toMatch(/Second\..*#42.*Third\..*#43/);
  });

  it('"log this" is a log ticket at once, which no reader reads and which waits for one still open', async () => {
    const w = await world([list(mistake({ ticket: 12 }))]);
    const now = await w.say(`log this: ${COMMENT}`);
    expect(rowsIn(now.drafts[0]?.body)).toEqual([row("on #12")]);
    expect(now.drafts[0]?.body).toContain("### Depends on\nnone");
    expect(await w.readerCalls()).toEqual([]);
    await w.yes();
    await w.answer([list(mistake())]);
    const next = await w.say("log this too");
    expect(rowsIn(next.drafts[0]?.body)).toEqual([row("telling Alfred")]);
    expect(next.drafts[0]?.body).toContain("### Depends on\n#41");
  });

  it("isn't lost when a fresh reader's finding makes him ask", async () => {
    const w = await world([changed(mistake()), { answer: question("Which test?") }]);
    await w.reader({ answer: { gaps: ["1: which test?"] } });
    expect((await w.sendBack()).phase).toBe("asking");
    await w.answer([{ answer: drafts("Wait for it") }]);
    await w.more("a.test.ts");
    expect(rowsIn((await w.yes()).drafts[0]?.body)).toEqual([row("sending back #7")]);
  });

  it("is dropped with the log ticket the user cancels", async () => {
    const w = await world([changed(mistake({ like: 1 }))]);
    await w.sendBack();
    await w.yes();
    expect((await w.cancel()).phase).toBe("cancelled");
    expect(w.store((store) => store.corrections(REPO))).toEqual([]);
    expect(await w.count("issue create")).toBe(0);
  });

  it("is kept once when filing fails part-way, whether the rest is filed or cancelled", async () => {
    const w = await world([{ answer: { ...drafts("A", "B"), mistakes: [mistake()] } }]);
    await w.setGithub({ fail: { create: 2 } });
    await w.say("a and b");
    expect(await w.yes()).toMatchObject({ phase: "drafted", filed: [41] });
    expect(rowsIn((await w.yes()).drafts[0]?.body)).toHaveLength(1);
    await w.cancel();

    await w.answer([{ answer: { ...drafts("C", "D"), mistakes: [mistake()] } }]);
    await w.setGithub({ fail: { create: 2 } });
    await w.say("c and d");
    expect((await w.yes()).phase).toBe("drafted");
    await w.cancel();
    expect(w.store((store) => store.corrections(REPO))).toHaveLength(1);
  });

  it("isn't asked for in a repo with no log", async () => {
    const w = await world([changed(mistake())], null);
    await w.sendBack();
    expect(JSON.stringify((await w.claudeCalls())[0]?.args)).not.toContain('"mistakes"');
    expect(await w.asked()).not.toContain("mistakes logged");
    expect((await w.yes()).phase).toBe("filed");
  });
});

describe("a second of its kind", () => {
  it("is asked about after its row is in a ticket, both cases side by side, and is no claim in the row", async () => {
    const w = await world([changed(mistake({ like: 1 }))]);
    await w.sendBack();
    expect(await w.asked()).toContain(OLD.what);
    const log = await w.yes();
    expect(rowsIn(log.drafts[0]?.body)).toEqual([row("sending back #7")]);
    const now = await w.yes();
    expect(now).toMatchObject({ phase: "drafted", after: { request: log.request, filed: [41] } });
    const [said, check] = [now.messages[0]?.text, now.drafts[0]];
    expect(said).toContain(`1. 2026-12-20, the user, sending back #3: ${OLD.what}`);
    expect(said).toContain("2. 2026-12-23, the user, sending back #7: A new test waits");
    expect(check?.reasoning).toContain(OLD.what);
    expect(check?.done[1]?.text).toContain("fails on the real mistake, as it was made in case 2");
    expect(check?.body).toContain("### Depends on\n#41"); // the second's row
    expect(rowsIn(check?.body)).toEqual([]); // it adds none itself
    // Advice, and pstack's own files, are not what it changes.
    expect(check?.reasoning).toMatch(/Out of scope: .*AGENTS\.md.*a skill or a playbook.*pstack/);
    expect(await w.count("issue create")).toBe(1);
    expect(await w.yes()).toMatchObject({ phase: "filed", filed: [42] });
    expect((await w.issues()).at(-1)?.labels).toContain("type:chore");
  });

  it("is asked about once: a match the user turns down stays a row", async () => {
    const w = await world([changed(mistake({ like: 1 }))]);
    await w.sendBack();
    await w.yes();
    await w.yes();
    await w.cancel();
    await w.answer([{ answer: drafts("More") }]);
    await w.say("more");
    expect(await w.yes()).toMatchObject({ phase: "filed", filed: [42] });
  });

  it("counts a first whose log ticket is open: the check waits for it, and its own row says so later", async () => {
    const w = await world([list(mistake({ kind: "first" }))], []);
    await w.say("log this");
    await w.yes();
    await w.answer([{ answer: { ...drafts("B"), mistakes: [mistake({ what: "B.", like: 1 })] } }]);
    await w.say("b");
    const check = await w.yes();
    expect(check.drafts[0]?.title).toBe("Add a check for: sleeps in tests");
    expect(check.drafts[0]?.body).toContain("### Depends on\n#41\n");
    await w.yes();
    w.merged(41);
    await w.answer([{ answer: drafts("More") }]);
    await w.say("more");
    expect(rowsIn((await w.yes()).drafts[0]?.body)[0]).toContain("| none yet: #43 adds one |");
  });

  it("is none for a number he makes up", async () => {
    const w = await world([list(mistake({ like: 9 }))], [rowLine(OLD)]);
    await w.say("log this");
    expect((await w.yes()).phase).toBe("filed");
    expect(w.store((store) => store.corrections(REPO))[0]?.like).toBeNull();
  });
});

describe("a row in public", () => {
  it("can hide nothing: markup does nothing in it, and all of the ticket is on show", async () => {
    const what = "It left <!-- TODO in ![x](https://e.org/p.png), says @dana, `a.";
    const w = await world([list(mistake({ what, kind: "<b>tags</b>" }))]);
    const [log] = (await w.say("log this")).drafts;
    expect(log?.reasoning).toContain("It left ‹!-- TODO in !");
    expect(log?.reasoning).toContain("wait for the thing itself");
    expect(log?.done).toHaveLength(1);
    expect(log?.body.replace(/<!-- istack:alfred .*-->/, "")).not.toMatch(/<|https:|@/);
    expect(log?.title).toBe("Log a mistake: ‹b›tags‹/b›");
  });

  it.each([
    ["see [it](https://e.org/x) or www.e.org", "see [it] (a link or a link"],
    ["ask @dana, or dana@initech.example", "ask dana, or an address"],
    ["like initech/secret#4, not #4", "like another repo's issue, not #4"],
    ["the code `a < b` and a\\|b", "the code a ‹ b and a|b"],
  ])("%s becomes harmless", (text, wanted) => expect(inert(text)).toBe(wanted));

  it("names only files the repo has, through no link", async () => {
    const files = [
      ["docs", "docs/mistakes.md", "other-app/src/x.ts", "../x"],
      ["/etc/passwd", "a`b"],
    ];
    const w = await world([list(...files.map((some) => mistake({ files: some })))]);
    const [log] = (await w.say("log this")).drafts;
    expect(log?.reasoning).toContain("sleep. In `docs`, `docs/mistakes.md`. Fix:");
    expect(log?.reasoning).toContain("sleep. Fix:"); // none of the second's

    const dir = w.file("linked");
    await mkdir(join(dir, "real"), { recursive: true });
    await writeFile(join(dir, "real", "a.ts"), "");
    await symlink(join(dir, "real"), join(dir, "way"));
    const paths = ["real/a.ts", "real/", "way", "way/a.ts"];
    expect(paths.map(hasPath(dir))).toEqual([true, true, false, false]);
  });

  it.each([
    [
      "a path of a machine",
      `It read ${homedir()}/My Work/Initech plans/x.md.`,
      "path of a machine",
    ],
    ["a secret", `It used gh${"p"}_${"A1b2C3d4E5".repeat(4)}.`, "what looks like"],
  ])("with %s goes back to him, and none of it is kept", async (_, what, told) => {
    const w = await world([list(mistake({ what })), list(mistake())]);
    const now = await w.say("log this");
    expect(await w.asked()).toContain(told);
    expect(rowsIn(now.drafts[0]?.body)).toEqual([row("telling Alfred")]);
  });

  it("that he can't put right costs the user no draft", async () => {
    const w = await world([changed(mistake({ what: "It read /etc/passwd." }), mistake())]);
    expect((await w.sendBack()).drafts).toHaveLength(1);
    expect(rowsIn((await w.yes()).drafts[0]?.body)).toEqual([row("sending back #7")]);
  });

  it.each(["/Users/My Name/x", "~/x", "/root/x", "C:\\x", "$HOME/x", "/srv/x"])(
    "takes %s for a machine's path",
    (path) =>
      expect([namesPath(`in ${path}.`), namesPath("in engine/src/a.ts, and/or b")]).toEqual([
        true,
        false,
      ]),
  );

  it("with others too long to be shown whole goes back to him", async () => {
    const long = Array.from({ length: 10 }, () =>
      mistake({ what: "x".repeat(300), fix: "y".repeat(200) }),
    );
    const w = await world([list(...long), list(mistake())]);
    expect((await w.say("log this")).phase).toBe("drafted");
    expect(await w.asked()).toContain("too long together to be shown whole");
  });

  it("has the user's own day", async () => {
    const zone = process.env.TZ;
    process.env.TZ = "Pacific/Kiritimati"; // 14 hours ahead: already the 24th there
    try {
      const w = await world([list(mistake())]);
      expect((await w.say("log this")).drafts[0]?.reasoning).toContain("| 2026-12-24 |");
    } finally {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
  });
});

describe("the log he compares with", () => {
  const logged = async (text: string) => {
    a = await alfredWorld([]);
    const dir = a.file("repo");
    await mkdir(join(dir, "docs"), { recursive: true });
    await writeFile(join(dir, "docs", "mistakes.md"), text);
    return pastMistakes(dir, []);
  };

  it("is cut row by row and in all, the newest kept, each with its fix", async () => {
    const one = (n: number) =>
      rowLine({ ...OLD, what: `${n} ${"x".repeat(n === 99 ? 700_000 : 2_000)} Fix: wait` });
    const past = (await logged(Array.from({ length: 100 }, (_, n) => one(n)).join("\n"))) ?? [];
    expect(JSON.stringify(past).length).toBeLessThan(25_000);
    expect(past.at(-1)?.what).toMatch(/^99 x+… Fix: wait$/);
    expect(past.length).toBeGreaterThan(20);
  });

  it("is none when the file is over a megabyte", async () => {
    const text = `${rowLine(OLD)}\n`;
    expect(await logged(text.padEnd(MOST_BYTES))).toHaveLength(1);
    await a?.close();
    expect(await logged(text.padEnd(MOST_BYTES + 1))).toBeNull();
  });
});
