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
import type { Correction } from "../src/alfred/correction-rows.ts";
import {
  hasPath,
  inert,
  MOST_BYTES,
  namesPath,
  pastMistakes,
  readLog,
} from "../src/alfred/mistakes.ts";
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
/** The user asks to log what waits. */
const LOG: ClaudeTurn = { answer: { ...drafts(), mistakes: [], log: true } };
/** A correction iStack keeps, from an earlier request. */
const kept = (what: string, more: Partial<Correction> = {}): Correction => ({
  ...{ date: "2026-12-22", by: "the user, on #3", what, fix: "do it right", kind: "a kind" },
  ...{ files: [], ticket: 3, like: null, ...more },
});
const rowOfKept = (what: string, check = "none yet") =>
  `| 2026-12-22 | ${what} Fix: do it right | the user, on #3 | ${check} |`;
const numbers = (n: number) => Array.from({ length: n }, (_, i) => `Mistake ${i + 1}.`);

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
    /** The user has him on `text`, answered by `turn`, and files what he drafts. */
    async files(text: string, turn: ClaudeTurn = { answer: drafts(text) }) {
      await w.answer([turn]);
      await w.say(text);
      return (await w.fileIt()).now;
    },
    keep: (...some: Correction[]) =>
      w.store((store) => {
        for (const one of some) store.putCorrection(REPO, one);
      }),
    kept: () => w.store((store) => store.corrections(REPO)),
    /** The user closes the issue on GitHub, and iStack hears of it. */
    async closed(number: number) {
      const all = (await w.github()).issues;
      const shut = all.map((one) => (one.number === number ? { ...one, state: "CLOSED" } : one));
      await w.setGithub({ issues: shut as typeof all });
      await w.call(ROUTES.conductorSync, {});
    },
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
  it("costs no second yes: its row waits, and the ticket it came with is as he wrote it", async () => {
    const w = await world([changed(mistake())]);
    expect((await w.sendBack()).drafts[0]?.body).toBe(ticketBody());
    expect(await w.yes()).toMatchObject({ phase: "filed", filed: [7] });
    expect((await w.issues()).map(({ body }) => body)).toEqual([ticketBody()]);
    await w.answer([{ answer: drafts("More") }]);
    await w.say("more");
    // He compares the next one with it.
    expect(await w.asked()).toMatch(/"number": 2,\s+"date": "2026-12-23",\s+"what": "A new test/);
    expect(await w.asked()).toContain('"waits": true');
    expect((await w.yes()).phase).toBe("filed");
  });

  it('goes in one log ticket with all that wait at "log this", filed only after a yes', async () => {
    const w = await world([changed(mistake())]);
    await w.sendBack();
    await w.yes();
    await w.answer([list(mistake({ what: "Another." }))]);
    const now = await w.say(`log this: ${COMMENT}`);
    expect(now.messages.at(-1)?.text).toContain("Also in it, from before: 1.");
    const [log] = now.drafts;
    expect(log?.title).toBe("Log 2 mistakes");
    expect(rowsIn(log?.body)).toEqual([
      row("sending back #7"),
      expect.stringMatching(/Another\..*the user, telling Alfred/),
    ]);
    expect(log?.reasoning).toContain(row("sending back #7")); // whole, before their yes
    expect(await w.readerCalls()).toHaveLength(1); // of the ticket sent back, not of this
    expect(await w.count("issue create")).toBe(0);
    expect(await w.yes()).toMatchObject({ phase: "filed", filed: [41] });
    const filed = (await w.issues()).at(-1);
    expect(filed?.body).not.toMatch(/Dana|Initech/); // never the user's own words
    expect(filed?.labels).toEqual(expect.arrayContaining(["type:docs", "risk:low"]));
    await w.answer([LOG]);
    expect((await w.say("log the rest")).phase).toBe("failed"); // nothing waits any more
  });

  it('is offered for the log after his drafts when the user says "log this" with them', async () => {
    const asks = { answer: { ...drafts("Wait for it"), mistakes: [mistake()], log: true } };
    const w = await world([asks]);
    await w.sendBack();
    const offer = await w.yes();
    expect(offer).toMatchObject({ phase: "drafted", revises: null, filed: [] });
    expect(offer.messages[0]?.text).toMatch(/^Changed #7\. .*which anyone can read/);
    expect(rowsIn(offer.drafts[0]?.body)).toEqual([row("sending back #7")]);
  });

  it("is offered for the log once ten wait, no more than ten at a time, and not again for the same", async () => {
    const w = await world([]);
    w.keep(...numbers(9).map((one) => kept(one)));
    expect((await w.files("a")).phase).toBe("filed");
    w.keep(...["Mistake 10.", "Mistake 11.", "Mistake 12."].map((one) => kept(one)));
    const offer = await w.files("b");
    expect(rowsIn(offer.drafts[0]?.body)).toEqual(numbers(10).map((one) => rowOfKept(one)));
    // All ten can still be reworded in one answer of his.
    const all = numbers(10).map((what, i) => mistake({ entry: i + 1, what, files: [], ticket: 3 }));
    await w.answer([list(...all)]);
    expect(rowsIn((await w.more("shorter")).drafts[0]?.body)).toHaveLength(10);
    await w.cancel();
    expect(w.kept()).toHaveLength(12); // cancelled, they wait on
    expect((await w.files("c")).phase).toBe("filed"); // and the user isn't asked again
  });

  it("is with as many others as the window shows whole", async () => {
    const w = await world([LOG]);
    w.keep(...numbers(10).map((one) => kept(`${one} ${"x".repeat(600)}`)));
    const [log] = (await w.say("log them")).drafts;
    expect(rowsIn(log?.body)).toHaveLength(5);
    expect(log?.reasoning).toContain(rowsIn(log?.body).at(-1));
  });

  it("can be reworded or taken out before it is filed, for good", async () => {
    const w = await world([list(mistake({ what: "A third." }))]);
    w.keep(kept("Dana's test sleeps."), kept("Another"));
    await w.say("log this");
    const own = { files: [], ticket: 3, fix: "do it right" };
    const third = mistake({ entry: 3, what: "A third." });
    const second = mistake({ ...own, entry: 2, what: "Another" });
    await w.answer([list(mistake({ ...own, entry: 1, what: "A test sleeps." }), second, third)]);
    const reworded = await w.more("it names Dana");
    const [logged, listed] = (await w.asked()).split('This request\'s "mistakes"');
    expect(listed).toContain("Dana's test sleeps.");
    expect(logged?.split("mistakes logged so far")[1]).not.toContain("Dana's test sleeps."); // once
    // Reworded, it is still the one made on #3, that day.
    expect(rowsIn(reworded.drafts[0]?.body)[0]).toBe(rowOfKept("A test sleeps."));
    expect(rowsIn(reworded.drafts[0]?.body)[1]).toBe(rowOfKept("Another."));
    expect(rowsIn(reworded.drafts[0]?.body)).toHaveLength(3);
    expect(w.kept().map(({ what }) => what)).toEqual(["A test sleeps.", "Another"]);

    await w.answer([list(mistake({ ...own, entry: 1, what: "A test sleeps." }))]);
    expect(rowsIn((await w.more("only the first")).drafts[0]?.body)).toHaveLength(1);
    await w.answer([list()]);
    const none = await w.more("take that out too");
    expect(none).toMatchObject({ phase: "cancelled", drafts: [] });
    expect(none.messages.at(-1)?.text).toContain("No mistake is left to log");
    expect(w.kept()).toEqual([]);
    expect(await w.count("issue create")).toBe(0);
  });

  it("that waits is dropped when the user tells him to, and nothing is asked", async () => {
    const w = await world([
      { answer: { ...drafts(), say: "Dropped.", mistakes: [], drop: [1, 2, 9] } },
    ]);
    w.keep(kept("Dana's test sleeps."), kept("Another."));
    const now = await w.say("forget the one about Dana");
    expect(now).toMatchObject({ phase: "cancelled", drafts: [] });
    expect(now.messages.at(-1)?.text).toBe("Dropped.");
    expect(w.kept().map(({ what }) => what)).toEqual(["Another."]); // 1 is in the file, 9 is none
  });

  it("given again with changed drafts is one row, not two", async () => {
    const w = await world([{ answer: drafts("Add a test") }, changed(mistake())]);
    await w.say("add a test");
    await w.more(COMMENT);
    await w.answer([changed(mistake({ entry: 1 }))]);
    await w.more("and say why");
    await w.yes();
    expect(w.kept().map(({ by }) => by)).toEqual(["the user, changing the plan for #41"]);
  });

  it("logged while a log ticket is open has one that waits for it", async () => {
    const w = await world([list(mistake({ ticket: 12 }))]);
    const now = await w.say("log this");
    expect(rowsIn(now.drafts[0]?.body)).toEqual([row("on #12")]);
    expect(now.drafts[0]?.body).toContain("### Depends on\nnone");
    await w.yes();
    await w.answer([list(mistake())]);
    const next = await w.say("log this too");
    expect(rowsIn(next.drafts[0]?.body)).toEqual([row("telling Alfred")]);
    expect(next.drafts[0]?.body).toContain("### Depends on\n#41");
    await w.cancel();
    // A row that is in a ticket can't be dropped: it would only be forgotten that it is there.
    await w.answer([{ answer: { ...drafts(), mistakes: [], drop: [2] } }]);
    await w.say("forget it");
    expect(w.kept()).toHaveLength(1);
  });

  it("waits again when its log ticket is closed unmerged, and not once that is merged", async () => {
    const w = await world([list(mistake())]);
    await w.say("log this");
    await w.yes();
    await w.closed(41);
    await w.answer([LOG]);
    const again = await w.say("log what waits");
    expect(rowsIn(again.drafts[0]?.body)).toEqual([row("telling Alfred")]);
    expect(again.drafts[0]?.body).toContain("### Depends on\nnone");
    await w.yes();
    w.merged(42);
    await w.answer([LOG]);
    expect((await w.say("log what waits")).phase).toBe("failed");
  });

  it("isn't lost when a fresh reader's finding makes him ask", async () => {
    const w = await world([changed(mistake()), { answer: question("Which test?") }]);
    await w.reader({ answer: { gaps: ["1: which test?"] } });
    expect((await w.sendBack()).phase).toBe("asking");
    await w.answer([{ answer: drafts("Wait for it") }]);
    await w.more("a.test.ts");
    await w.yes();
    expect(w.kept().map(({ by }) => by)).toEqual(["the user, sending back #7"]);
  });

  it("is kept once when filing fails part-way, whether the rest is filed or cancelled", async () => {
    const w = await world([{ answer: { ...drafts("A", "B"), mistakes: [mistake()] } }]);
    await w.setGithub({ fail: { create: 2 } });
    await w.say("a and b");
    expect(await w.yes()).toMatchObject({ phase: "drafted", filed: [41] });
    expect((await w.yes()).phase).toBe("filed");
    expect(w.kept()).toHaveLength(1);

    await w.answer([{ answer: { ...drafts("C", "D"), mistakes: [mistake()] } }]);
    await w.setGithub({ fail: { create: 2 } });
    await w.say("c and d");
    expect((await w.yes()).phase).toBe("drafted");
    await w.cancel();
    expect(w.kept().map(({ by }) => by)).toEqual(
      [41, 43].map((n) => `the user, changing the plan for #${n}`),
    );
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
  it("is asked about at once, both cases side by side, in one ticket that adds the row that waits", async () => {
    const w = await world([changed(mistake({ like: 1 }))]);
    const { request } = await w.sendBack();
    expect(await w.asked()).toContain(OLD.what);
    const now = await w.yes();
    expect(now).toMatchObject({ phase: "drafted", after: { request, filed: [7] } });
    const [said, check] = [now.messages[0]?.text, now.drafts[0]];
    expect(said).toContain(`1. 2026-12-20, the user, sending back #3: ${OLD.what}`);
    expect(said).toContain("2. 2026-12-23, the user, sending back #7: A new test waits");
    expect(check?.reasoning).toContain(OLD.what);
    expect(check?.done[1]?.text).toContain("fails on the real mistake, as it was made in case 2");
    expect(rowsIn(check?.body)).toEqual([row("sending back #7", "#T01")]);
    expect(check?.done.slice(2).map(({ text }) => text)).toEqual([
      "The table in `docs/mistakes.md` ends with the rows under Why, word for word.",
      "The row of case 1 in `docs/mistakes.md` has #T01 in its Check column.",
    ]);
    expect(check?.body).toContain("### Depends on\nnone");
    expect(check).toMatchObject({ proof_wanted: expect.stringContaining("real output") });
    expect(check?.body).not.toMatch(/### (Size|Complexity)/);
    // Advice, and pstack's own files, are not what it changes.
    expect(check?.reasoning).toMatch(/Out of scope: .*AGENTS\.md.*a skill or a playbook.*pstack/);
    expect(await w.count("issue create")).toBe(0);
    expect(await w.yes()).toMatchObject({ phase: "filed", filed: [41] });
    const filed = (await w.issues()).at(-1);
    expect(filed?.labels).toContain("type:chore");
    expect(rowsIn(filed?.body)).toEqual([row("sending back #7", "#41")]); // its own number
  });

  it("has both rows in its check's ticket when both wait, whole on show, and no log ticket gets them", async () => {
    const w = await world([]);
    const long = { fix: "y".repeat(200), files: Array(4).fill("z".repeat(150)) };
    w.keep(kept("x".repeat(300), long));
    const second = mistake({ what: "x".repeat(300), fix: long.fix, like: 2 });
    const { drafts: check } = await w.files("b", {
      answer: { ...drafts("b"), mistakes: [second] },
    });
    expect(rowsIn(check[0]?.body)).toHaveLength(2);
    expect(check[0]?.done).toHaveLength(3);
    expect(check[0]?.reasoning).toContain("list it as a draft ticket."); // its last words
    await w.yes();
    await w.answer([LOG]);
    expect((await w.say("log what waits")).phase).toBe("failed");
  });

  it("whose first is in an open log ticket has a check that waits for it, and fills in its row", async () => {
    const w = await world([list(mistake())], []);
    await w.say("log this");
    await w.yes();
    const check = await w.files("b", {
      answer: { ...drafts("b"), mistakes: [mistake({ what: "B.", like: 1 })] },
    });
    expect(check.drafts[0]?.body).toContain("### Depends on\n#41\n");
    expect(rowsIn(check.drafts[0]?.body).join()).toMatch(/\| B\. [^|]*\|[^|]*\| #T01 \|$/);
    expect(check.drafts[0]?.done.at(-1)?.text).toContain("The row of case 1 in");
    await w.yes();
    // A log ticket now waits for the check's too: both write at the end of the file.
    await w.answer([list(mistake({ what: "C." }))]);
    const log = await w.say("log this");
    expect(log.drafts[0]?.body).toContain("### Depends on\n#41, #43\n");
  });

  it("logged at once has its check asked about next, which only fills in both rows", async () => {
    const w = await world([list(mistake({ like: 1 }))]);
    await w.say("log this");
    const { drafts: check } = await w.yes();
    expect(rowsIn(check[0]?.body)).toEqual([]);
    expect(check[0]?.done.at(-1)?.text).toContain("The row of case 1 and of case 2 in");
    expect(check[0]?.body).toContain("### Depends on\n#41\n");
    await w.yes();
    // Though it adds no row, it writes in the file: the next waits for it.
    await w.answer([list(mistake())]);
    expect((await w.say("log this")).drafts[0]?.body).toContain("### Depends on\n#41, #42\n");
  });

  it("whose check is turned down, or closed unmerged, is a row that waits, and isn't asked about again", async () => {
    const w = await world([changed(mistake({ like: 1 }))]);
    await w.sendBack();
    const rowWaits = async () => {
      expect((await w.files("more")).phase).toBe("filed");
      await w.answer([LOG]);
      const log = await w.say("log it");
      expect(rowsIn(log.drafts[0]?.body)).toEqual([expect.stringContaining("| none yet |")]);
      await w.cancel();
    };
    await w.yes();
    await w.cancel();
    await rowWaits();
    w.store((store) => {
      for (const { id } of store.corrections(REPO)) store.dropCorrection(id);
    });
    const again = { answer: { ...drafts("b"), mistakes: [mistake({ what: "B.", like: 1 })] } };
    await w.files("b", again);
    const { filed } = await w.yes();
    await w.closed(filed[0] ?? 0);
    await rowWaits();
  });

  it("is none for a number he makes up", async () => {
    const w = await world([list(mistake({ like: 9 }))]);
    await w.say("log this");
    expect((await w.yes()).phase).toBe("filed");
    expect(w.kept()[0]?.like).toBeNull();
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
    await w.yes();
    expect(w.kept().map(({ what }) => what)).toEqual(["A new test waits with a fixed sleep."]);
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
    const rows = await readLog(dir);
    return rows && a.store((store) => pastMistakes(store, { repo: REPO }, rows));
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
