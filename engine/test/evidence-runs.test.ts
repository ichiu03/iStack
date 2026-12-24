// What a real run's agent shows, here and on GitHub's machines: that it is told how, that its commands
// have $EVIDENCE, and that what it leaves there comes back; and a bug's ticket, shown on the old
// version first. The real adapters and job, a pretend GitHub, and an agent that is a shell script.
import { readFileSync, writeFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { KEY } from "../../test-support/cant-do-world.ts";
import { type CloudWorld, cloudWorld } from "../../test-support/cloud-world.ts";
import { withNote } from "../src/conductor/claude-adapter.ts";
import { NOT_SHOWN, PROVE } from "../src/conductor/evidence.ts";
import { evidenceIn } from "../src/conductor/evidence-kept.ts";
import { triesOf } from "../src/conductor/last-try.ts";

const SLOW = 60_000;
let world: CloudWorld;
afterEach(() => world.close());

/** Claude Code's last line, for one that went well. */
const DONE = `echo '{"type":"result","subtype":"success","is_error":false}'`;
const ASKS = `echo page > page.md; commit 'Page'
echo 'Its title' > "$box/pr-title.txt"; echo 'Its body' > "$box/pr-body.md"`;
const COMMIT = "$(git rev-parse HEAD)";

/** Shell that leaves a proof with one output, as prove.ts does. `steps` are its lines, each with whether it worked. */
const proof = (
  name: string,
  steps: [string, boolean][],
  more = `echo "it says so" > "$at/output.txt"`,
) => {
  const all = {
    ...{ v: 1, name, at: "2026-12-24T08:00:00.000Z", commit: "COMMIT", changed: false },
    steps: steps.map(([line, ok]) => ({ line, ok, answer: "" })),
    ok: steps.every(([, ok]) => ok),
    files: [{ file: "output.txt", kind: "output", says: "" }],
  };
  return `at="$EVIDENCE/${name}"; mkdir -p "$at"
${more}
sed "s/COMMIT/${COMMIT}/" > "$at/proof.json" <<'EOF'
${JSON.stringify(all)}
EOF`;
};

/** A world whose agent does `script`, on GitHub's machines or here; `bug`: its ticket is one, in a repo with the tool. */
async function worldThat(script: string, { cloud = true, bug = false, start = true } = {}) {
  world = await cloudWorld({ script: `${script}\n${DONE}` });
  if (!cloud) writeFileSync(world.file("settings"), "");
  if (bug) {
    const labels = world.github.issue.labels.filter((name) => !name.startsWith("type:"));
    world.github.issue.labels = [...labels, "type:bugfix"];
    await mkdir(join(world.w.checkout, dirname(PROVE)), { recursive: true });
    await writeFile(join(world.w.checkout, PROVE), "");
    await world.merges(PROVE, "Add the tool");
  }
  await world.sync();
  await world.approve();
  if (start) await world.go();
  return world;
}
const evidence = () => evidenceIn(world.file("evidence"));
const brief = () =>
  readFileSync((world.attempts()[0]?.log ?? "").replace(/\.log$/, ".brief.md"), "utf8");

const PLACES: [string, { cloud: boolean }][] = [
  ["on GitHub's machines", { cloud: true }],
  ["on this Mac", { cloud: false }],
];

describe.each(PLACES)("what an agent showed %s", (_, where) => {
  it(
    "is kept here, with the files of its clone named as in the repo",
    async () => {
      // The pretend GitHub's machine has its agent in another home than the real one's.
      const clone = where.cloud ? "/home/agent/repo" : "$PWD";
      const more = `echo "in ${clone}/page.md" > "$at/output.txt"`;
      await worldThat(`${proof("page", [["node page.mjs", true]], more)}\n${ASKS}`, where);
      expect(world.runs()).toHaveLength(where.cloud ? 1 : 0);
      expect(world.attempts()).toMatchObject([{ outcome: "pr", reason: null }]);
      expect(brief()).toContain("run the changed thing itself, on made-up data");
      const [kept] = await evidence().of(KEY);
      expect(kept).toMatchObject({ notes: [], shown: [{ name: "page", ok: true }] });
      const file = await evidence().file({ ...KEY, attempt: 1 }, "page", "output.txt");
      expect(String(file)).toBe("in page.md");
      expect(world.public()).not.toContain("in page.md");
    },
    SLOW,
  );

  it(
    "is asked of a bug's ticket on the old version first, which the user is told when it isn't there",
    async () => {
      await worldThat(`${proof("bug-after", [["see card:1", true]])}\n${ASKS}`, {
        ...{ ...where, bug: true },
      });
      const text = brief();
      const base = /git diff ([0-9a-f]{40})/.exec(text)?.[1];
      expect(text).toContain(`node ${PROVE} bug-before --at ${base} "<steps file>"`);
      expect(text).toContain("It costs no try.");
      const said = "It didn't show the bug on the old version and then the same steps working.";
      expect((await evidence().of(KEY))[0]?.notes).toEqual([said]);
      // Where the user reads it: in the PR's text, and as the ticket's reason.
      expect(world.attempts()).toMatchObject([{ outcome: "pr", reason: said }]);
      expect(
        world.read((store) => store.routedTicket(KEY.repo, KEY.number))?.route?.reason,
      ).toMatch(new RegExp(`; ${said}$`));
      const sent = readFileSync(
        world.attempts()[0]?.log.replace(/\.log$/, ".pr-body.md") ?? "",
        "utf8",
      );
      expect(sent).toContain(`Its body\n\n## A note from iStack\n${said}\n`);
    },
    SLOW,
  );
});

describe.each(PLACES)("what an agent showed %s, when its engine died handing in", (_, where) => {
  it(
    "is still there once the next one has ended the run, with what it says of a bug not shown",
    async () => {
      const script = `${proof("bug-after", [["see card:1", true]])}\n${ASKS}`;
      await worldThat(script, { ...where, bug: true, start: false });
      expect(world.engineThat("killed", "before", "pr create")).toBe("SIGKILL");
      expect(world.attempts()).toMatchObject([{ ended_at: null }]);
      const [before] = await evidence().of(KEY);
      expect(before).toMatchObject({ notes: [NOT_SHOWN], shown: [{ name: "bug-after" }] });
      expect(await world.recover()).toBe(1);
      // A run here is over with its engine; one on GitHub's machines goes on to its PR.
      expect(world.attempts()).toMatchObject([
        where.cloud ? { outcome: "pr", reason: NOT_SHOWN } : { outcome: "orphaned" },
      ]);
      expect(await evidence().of(KEY)).toEqual([before]);
      const file = await evidence().file({ ...KEY, attempt: 1 }, "bug-after", "output.txt");
      expect(String(file)).toBe("it says so");
    },
    SLOW,
  );
});

describe("a bug's ticket", () => {
  const steps = (ok: boolean): [string, boolean][] => [
    ["click card:1", true],
    ["see card:1 done", ok],
  ];

  it(
    "has the bug on the old version and then the same steps working",
    async () => {
      await worldThat(
        `${proof("bug-before", steps(false))}\n${ASKS}\n${proof("bug-after", steps(true))}`,
        { cloud: false, bug: true },
      );
      const [kept] = await evidence().of(KEY);
      expect(kept?.notes).toEqual([]);
      expect(world.attempts()).toMatchObject([{ outcome: "pr", reason: null }]);
      const sent = readFileSync(
        world.attempts()[0]?.log.replace(/\.log$/, ".pr-body.md") ?? "",
        "utf8",
      );
      expect(sent).not.toContain("A note from iStack");
      expect(kept?.shown.map(({ name, ok }) => [name, ok])).toEqual([
        ["bug-after", true],
        ["bug-before", false],
      ]);
      expect(kept?.shown[0]?.commit).not.toBe(kept?.shown[1]?.commit);
    },
    SLOW,
  );

  it(
    "whose bug doesn't show goes back to the user in the agent's words, and costs no try",
    async () => {
      const said = `echo 'I ran it 200 times, twice as slow, and the page never broke.' > "$box/ticket-problem.md"`;
      await worldThat(`${proof("bug-before", steps(true))}\n${said}`, { cloud: false, bug: true });
      expect(world.attempts()).toMatchObject([
        {
          outcome: "ticket_problem",
          reason: "I ran it 200 times, twice as slow, and the page never broke.",
          pr: null,
        },
      ]);
      expect(world.state()).toBe("needs_user");
      expect(world.read((store) => triesOf(store, KEY))).toEqual([]);
      const [kept] = await evidence().of(KEY);
      expect(kept).toMatchObject({ notes: [], shown: [{ name: "bug-before" }] });
    },
    SLOW,
  );
});

describe("the engine's note in a PR's text", () => {
  const body = "## Goal\nA page.\n\n## Test changes\nNone.\n\nCloses #7\n";
  it("comes last, once, and goes from the text a fix began with when it no longer holds", () => {
    const noted = withNote(body, "It is so.");
    expect(noted).toBe(`${body}\n## A note from iStack\nIt is so.\n`);
    expect(withNote(noted, "It is so.")).toBe(noted);
    expect(withNote(noted.replaceAll("\n", "\r\n")).trimEnd()).toBe(
      body.replaceAll("\n", "\r\n").trimEnd(),
    );
    expect(withNote("## A note from iStack\nIt is so.\n\n## Goal\nA page.\n")).toBe(
      "## Goal\nA page.\n",
    );
    expect(withNote(body)).toBe(body);
  });
});

describe("what an agent on GitHub's machines showed", () => {
  it(
    "comes back without what is no proof, a link or too large, and says how much isn't there",
    async () => {
      const more = `echo "it says so" > "$at/output.txt"
echo no > "$at/page.html"; ln -s /etc/hostname "$at/link.txt"
head -c 20000000 /dev/zero > "$at/long.txt"; mkdir "$EVIDENCE/unfinished"`;
      await worldThat(`${proof("page", [["node page.mjs", true]], more)}\n${ASKS}`);
      expect(world.attempts()).toMatchObject([{ outcome: "pr" }]);
      const [kept] = await evidence().of(KEY);
      expect(kept?.shown.map(({ files }) => files.map(({ file }) => file))).toEqual([
        ["output.txt"],
      ]);
      const log = readFileSync(world.attempts()[0]?.log ?? "", "utf8");
      expect(log).toContain("1 files it showed were too large to bring back.");
    },
    SLOW,
  );

  it(
    "stays behind when the run's work leaves it no room, and the work comes",
    async () => {
      const big = `head -c 7000000 /dev/urandom > "$at/one.webm"; head -c 5000000 /dev/urandom > "$at/two.webm"`;
      const work = `head -c 19000000 /dev/urandom > big.bin; head -c 6000000 /dev/zero | tr '\\0' x; echo`;
      await worldThat(`${proof("page", [["node page.mjs", true]], big)}\n${work}\n${ASKS}`);
      expect(world.attempts()).toMatchObject([{ outcome: "pr", reason: null }]);
      const log = readFileSync(world.attempts()[0]?.log ?? "", "utf8");
      expect(log).toContain("What it showed had no room beside the rest of its work.");
      expect(await evidence().of(KEY)).toEqual([]);
    },
    SLOW,
  );
});
