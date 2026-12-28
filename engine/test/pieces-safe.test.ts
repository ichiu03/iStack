// What a small pull request may hold and who may hand it in: everything is checked before any of it is
// pushed, as for the big one, and a run that hands in none is as it was.
import { execFileSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { FAKE_REPO } from "../../test-support/github-fake.ts";
import {
  ALL_IN,
  closeWorlds,
  OWN,
  type PieceWorld,
  part,
  pieceOf,
  ranWorld,
  WHOLE,
} from "../../test-support/piece-world.ts";
import { pushFrom } from "../src/conductor/isolation.ts";
import { piecesRule } from "../src/conductor/piece-brief.ts";
import { pieceTicket } from "../src/conductor/piece-check.ts";
import { EVERY, smallBody } from "../src/conductor/piece-github.ts";
import type { PieceRow } from "../src/conductor/piece-rows.ts";
import { PIECE_LIMITS, readPiece } from "../src/conductor/piece-take.ts";
import { reviewTicket } from "../src/review/gather.ts";

afterEach(closeWorlds);
const opened = (...turns: string[]) => ranWorld(turns);
const LONG = { timeout: 60_000 };
// Put together here, so that no scan of this file takes it for one.
const KEY = `AKIA${"Q7".repeat(8)}`;
const inShell = `printf 'AKIA%s' ${"Q7".repeat(8)}`;

describe("a small pull request that may not be public", LONG, () => {
  const refused = async (bad: string, why: RegExp, others: string[] = []) => {
    const w = await ranWorld([`${part(1)}${bad}${part(3)}${WHOLE}`, WHOLE], { others });
    expect(w.pieces()).toEqual(["1 handed", "2 no", "3 stopped"]);
    expect(w.rows()[1]?.reason).toMatch(why);
    await w.settle();
    expect(w.pieces()).toEqual(["1 landed", "2 no", "3 stopped"]);
    // Only the first was ever pushed.
    expect(w.github.prs.map(({ head }) => head)).toEqual([pieceOf(1, 1)]);
    expect(w.github.at(pieceOf(1, 2))).toBe("");
    expect(w.subjects("--all")).toEqual(["Part 1"]);
    return w;
  };

  it("changes nothing in .github/, and its agent is told why in its next run", async () => {
    const w = await refused(part(2, { file: ".github/workflows/x.yml" }), /\.github/);
    await w.go();
    expect(w.brief(2)).toMatch(/- 2, "Title 2", got a no[\s\S]+\.github/);
  });

  it("holds no secret in its commits, also when a later one takes it out", async () => {
    const bad = `${inShell} > key.txt\ngit add . && git -c user.name=w -c user.email=w@example.com commit -qm Key\nrm key.txt\n`;
    await refused(`${bad}${part(2)}`, /secret/);
  });

  it("holds no secret in its words", async () => {
    const bad = `${part(2)}sed -i.old "s/Body 2/$(${inShell})/" "$box/pieces/2.json" && rm -f "$box/pieces/2.json.old"\n`;
    const w = await refused(bad, /secret/);
    expect(JSON.stringify(w.rows())).not.toContain(KEY);
  });

  it("names no other repo of the user's that may be private, in its words or its commits", async () => {
    const words = part(2).replace("Body 2", "As in octo/second");
    await refused(words, /its words name another of your repos/, ["octo/second"]);
    const inFile = part(2, { text: "See octo/second." });
    await refused(inFile, /its commits name another of your repos/, ["octo/second"]);
  });

  it("isn't pushed, nor is the big one, when it names a repo the user added while it waited", async () => {
    const w = await opened(`${part(1, { text: "See octo/second." })}${WHOLE}`);
    w.github.others.push("octo/second");
    await w.settle();
    await w.look(3);
    expect(w.pieces()).toEqual(["1 folded"]);
    expect(w.attempts()[0]?.reason).toContain("its commits name another of your repos");
    expect(w.github.prs).toEqual([]);
    expect([w.github.at(pieceOf(1, 1)), w.subjects("--all")]).toEqual(["", []]);
  });

  it("may change a file that names such a repo on GitHub already, as the big one may", async () => {
    const more = `${part(2, { file: "notes.md", text: "One more line." })}${WHOLE}`;
    const w = await opened(part(1, { file: "notes.md", text: "See octo/second." }), more);
    await w.settle();
    expect(w.pieces()).toEqual(["1 landed"]);
    w.github.others.push("octo/second");
    await w.go();
    await w.settle();
    expect(w.pieces(2)).toEqual(["2 landed"]);
    expect(w.github.prs.map(({ head }) => head)).toEqual([pieceOf(1, 1), pieceOf(2, 2), OWN]);
    expect(w.subjects(OWN)).toEqual(["Part 1", "Part 2", "The rest"]);
  });

  it("comes after the one below it", async () => {
    const bad = `${part(2)}cp "$box/pieces/1.json" "$box/pieces/2.json"\n`;
    await refused(bad, /doesn't come after the piece below it/);
  });

  it("comes after it also when another history was merged in", async () => {
    const other = `own=$(git branch --show-current)\ngit checkout -q --orphan other\n${part(2)}git checkout -q "$own"\n`;
    const merged =
      "git -c user.name=w -c user.email=w@example.com merge -q --allow-unrelated-histories -X ours -m M other\n";
    await refused(`${other}${merged}`, /doesn't come after the piece below it/);
  });

  it("is on the branch its run was given, which it may not rename", async () => {
    const w = await opened(`${part(1)}git branch -m mine\n`);
    expect(w.attempts()).toMatchObject([{ outcome: "failed" }]);
    expect(w.pieces()).toEqual([]);
  });

  it("is on the run's own branch", async () => {
    const other = `git checkout -q -b other\n${part(2)}git checkout -q -\n`;
    await refused(other, /isn't on the run's branch/);
  });
});

describe("a small pull request iStack couldn't look at", LONG, () => {
  /** Shell that has the engine's git fail once, as on a full disk, at its first command that has `what`. */
  const gitFailsAt = (what: string) => `cat > "$here/bin/git" <<'END'
#!/bin/sh
if printf '%s' "$*" | grep -q -- '${what}' && rm "$(dirname "$0")/fails" 2> /dev/null; then
  echo 'fatal: sha1 file write error: No space left on device' >&2
  exit 128
fi
exec '${execFileSync("sh", ["-c", "command -v git"]).toString().trim()}' "$@"
END
touch "$here/bin/fails"
chmod +x "$here/bin/git"
`;

  it.each([
    ["the run's commits", "rev-list [0-9a-f]"],
    ["what a piece comes after", "rev-list --max-count=1"],
    ["what it adds", "disk-usage"],
  ])("got no no, nor its run a failed try, when git can't read %s", async (_, what) => {
    const w = await opened(`${part(1)}${part(2)}${WHOLE}${gitFailsAt(what)}`, WHOLE);
    expect(w.exists("bin/fails")).toBe(false);
    expect(w.attempts()).toMatchObject([{ outcome: "outside" }]);
    expect(w.attempts()[0]?.reason).toContain("No space left on device");
    expect(w.pieces()).toEqual([]);
    expect(w.read((s) => s.failedTries(FAKE_REPO, 7))).toBe(0);
    w.pass(10 * 60_000);
    await w.go(); // from what was saved
    expect(w.state()).toBe("in_review");
    expect(w.subjects(w.attempts()[1]?.branch ?? "")).toEqual([
      "Part 1",
      "Part 2",
      "The rest",
      "The rest",
    ]);
  });
});

describe("what a small pull request brought", LONG, () => {
  it("never has the engine install its packages, outside any sandbox, for the next run", async () => {
    const w = await ranWorld([part(1, { file: "sub/package.json", text: "{}" }), WHOLE]);
    await w.settle();
    expect(w.pieces()).toEqual(["1 landed"]);
    await w.go();
    expect(w.brief(2)).toContain(
      "the engine installed no packages: its PR changes sub/package.json",
    );
  });
});

describe("a pull request that got a secret once it was open", LONG, () => {
  /** Someone puts it in the text of the pull request that was opened last. */
  const leaks = (w: PieceWorld, isIt: (args: string[]) => boolean) => {
    w.github.after = (args) => {
      if (args[1] !== "create" || !isIt(args)) return;
      const last = w.github.prs.at(-1)?.number ?? 0;
      w.github.after = () => {};
      w.github.change(last, { body: KEY });
    };
  };

  it("is the user's, and isn't checked or landed, when it is a small one", async () => {
    const w = await opened(`${part(1)}${WHOLE}`);
    leaks(w, (args) => args.includes("--base"));
    await w.settle();
    expect(w.state()).toBe("needs_user");
    expect(w.pieces()).toEqual(["1 no"]);
    expect(w.route()).toContain("its PR #201 holds what looks like a secret");
    expect([w.seen, w.subjects(OWN)]).toEqual([[], []]);
  });

  it("is the user's, and doesn't go to review, when it is the big one", async () => {
    const w = await opened(`${part(1)}${WHOLE}`);
    leaks(w, (args) => !args.includes("--base"));
    await w.settle();
    expect(w.state()).toBe("needs_user");
    expect(w.route()).toContain("its PR #202 holds what looks like a secret");
    expect(w.attempts()).toMatchObject([{ outcome: "waiting", pr: null }]);
  });
});

describe("what iStack pushes to the ticket's branch", LONG, () => {
  it("comes after what is there, or it isn't pushed", async () => {
    const w = await opened(`${part(1)}${WHOLE}`);
    await w.look(2);
    const landed = w.github.at(OWN);
    const mirror = w.file(`mirrors/${FAKE_REPO}.git`);
    const other = w.github.at("main");
    const pushed = pushFrom(mirror, other, { branch: OWN, from: landed }, w.w.env);
    await expect(pushed).rejects.toThrow(`${other} doesn't come after ${landed}`);
    expect(w.github.at(OWN)).toBe(landed);
  });
});

describe("the words of a small pull request", LONG, () => {
  it("close no issue, in its title, its text or its checks", async () => {
    const closing = part(1)
      .replace("Title 1", "Fixes #5")
      .replace("Body 1", "Closes #6")
      .replace("Part 1 works", "It resolves #8");
    const w = await opened(`${closing}${WHOLE}`);
    await w.look();
    const [{ title, body } = { title: "", body: "" }] = w.github.prs;
    expect(title).toBe("#5");
    expect(body).toContain("#6");
    expect(body).toContain("It #8");
    expect(`${title} ${body}`).not.toMatch(/(?:fixes|closes|resolves) #/i);
  });
});

describe("how a piece is read", () => {
  const good = { commit: "a".repeat(40), title: "T", body: "B", checks: ["It works"] };
  const read = (change: object) => readPiece(1, JSON.stringify({ ...good, ...change }), "/clone");

  const ticket = { number: 7, title: "Show prices", type: "feature", size: "M" as const };
  /** What the one who checks it is given of it and of its ticket. */
  const judgedBy = (change: object, approved = "Never show a price without its tax.") =>
    reviewTicket(pieceTicket(ticket, read(change), approved));

  it.each([
    ["an open comment in its title", { title: "Show prices <!--" }],
    ["one in a check", { checks: ["It works <!--", "It is fast"] }],
    [
      "one opened in its title and closed in a check",
      { title: "Show prices <!--", checks: ["It works -->", "It is fast"] },
    ],
  ])("can't hide the ticket or a check from who checks it with %s", (_, change) => {
    const { goal, known, criteria } = judgedBy({ checks: ["It works", "It is fast"], ...change });
    expect(goal).toContain("One part of ticket #7");
    expect(known).toContain("Never show a price without its tax.");
    expect(criteria.map(({ text }) => text)).toEqual([
      expect.stringContaining("It works"),
      expect.stringContaining("It is fast"),
      ...EVERY.map((one) => expect.stringContaining(one.replace(/\.$/, ""))),
    ]);
  });

  it("has its checks read whatever comment the ticket's own text leaves open", () => {
    const { known, criteria } = judgedBy({}, "Prices <!-- hint\nNever without tax.");
    expect(known).toContain("Never without tax.");
    expect(criteria).toHaveLength(1 + EVERY.length);
  });

  it("shows whole on GitHub, whatever comment its words open", () => {
    const words = { title: "T <!--", body: "B <!-- hidden", checks: ["It works <!--"] };
    const { commit: _, ...piece } = read(words);
    const text = smallBody({ ...piece, number: 7 } as unknown as PieceRow, FAKE_REPO);
    expect(`${piece.title}\n${text}`).not.toMatch(/<!--|-->/);
    expect(text).toContain("hidden");
  });

  it("is by its commit, its words and its checks", () => {
    expect(read({})).toEqual({ n: 1, ...good });
    expect(read({ body: "In /clone/a.ts, @someone" }).body).not.toMatch(/\/clone\/|@someone/);
  });

  it.each([
    ["a short commit", { commit: "abc" }],
    ["an option for a commit", { commit: "--upload-pack=x" }],
    ["no title", { title: " " }],
    ["no body", { body: undefined }],
    ["no checks", { checks: [] }],
    ["too many checks", { checks: Array(PIECE_LIMITS.checks + 1).fill("a") }],
    ["a check that is no text", { checks: [1] }],
  ])("isn't with %s", (_, change) => {
    expect(read(change).problem).toContain("pieces/1.json can't be used");
  });

  it("isn't when it is no JSON, or null", () => {
    expect(readPiece(1, "{", "/clone").problem).toContain("isn't JSON");
    expect(readPiece(1, "null", "/clone").problem).toContain("can't be used");
  });
});

describe("a run that hands in none", LONG, () => {
  it("opens its one pull request itself, as it ends", async () => {
    const w = await opened(WHOLE);
    expect(w.state()).toBe("in_review");
    expect(w.github.writes).toEqual([`opens ${OWN} into main`]);
    expect(w.attempts()).toMatchObject([{ outcome: "pr", pr: 201 }]);
    expect(w.pieces()).toEqual([]);
    await w.look(2);
    expect(w.github.writes).toHaveLength(1);
  });

  it("is a failed try when it asked for nothing at all", async () => {
    const w = await opened("echo half > half.md\n", ALL_IN);
    expect(w.attempts()).toMatchObject([{ outcome: "failed" }]);
  });
});

describe("what a worker is told of them", LONG, () => {
  it("is how to hand one in, and that all the rest is iStack's", async () => {
    const w = await opened(WHOLE);
    const log = w.attempts()[0]?.log as string;
    expect(w.brief(1)).toContain(piecesRule(log));
    const rule = piecesRule(log).replace(/\s+/g, " ");
    expect(rule).toContain(`${log.replace(/\.log$/, "")}.out/pieces/1.json`);
    expect(rule).toContain(
      "You never push, open, stack, rebase, retarget, merge or land one yourself",
    );
    expect(rule).toContain("For a trivial change, or work that is one part, hand in none");
  });
});
