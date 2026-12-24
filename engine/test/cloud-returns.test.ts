// What comes back from GitHub's machine, when it isn't what an honest run hands back: refused as the
// run's own failure, never in the ledger or the next conversation, and read without holding the engine up.
import { existsSync, readFileSync } from "node:fs";
import { gunzipSync, gzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { KEY } from "../../test-support/cant-do-world.ts";
import { type CloudWorld, cloudWorld } from "../../test-support/cloud-world.ts";
import { causeOf, plainWhy } from "../src/conductor/last-try.ts";
import { appendRow, readLedger } from "../src/ledger/ledger.ts";

const SLOW = 60_000;
let world: CloudWorld;
afterEach(() => world?.close());

const DONE = `echo '{"type":"result","subtype":"success","is_error":false}'`;
const ASKS = `echo page > page.md; commit 'Page'; echo T > "$box/pr-title.txt"; echo B > "$box/pr-body.md"`;
const says = (id: string, model: string, input: unknown) =>
  JSON.stringify({
    type: "assistant",
    message: { id, model, content: [], usage: { input_tokens: input, output_tokens: 1 } },
  });
const why = () => world.attempts()[0]?.reason ?? "";

describe("work the engine doesn't take in", () => {
  it(
    "is a failed try, which keeps the conversation and what the agent said",
    async () => {
      world = await cloudWorld({ plan: ["nothing", "pr"] });
      world.tamper((result) => ({ ...result, pack: "AAAA", drafts: "## A typo\nIn it.\n" }));
      await world.approve();
      await world.go();
      expect(world.attempts()).toMatchObject([{ outcome: "failed", usd: 15 }]);
      expect(why()).toContain("the engine refused what came back from GitHub: ");
      expect(world.read((store) => store.failedAttempts(KEY.repo, KEY.number))).toBe(1);
      expect(world.read((store) => store.spotted(KEY.repo))).toMatchObject([{ title: "A typo" }]);
      expect(await world.log(1)).toContain("working, call 1");
      expect(world.conversations()).toHaveLength(1);
      expect(plainWhy(why())).toContain("isn't work iStack can take in");
    },
    SLOW,
  );

  it(
    "is a failed try too when nothing of it can be read, fetched once",
    async () => {
      world = await cloudWorld({ plan: ["pr"] });
      world.tamper(() => "not a sealed file");
      await world.approve();
      await world.go();
      expect(world.attempts()).toMatchObject([{ outcome: "failed" }]);
      const fetched = world.ghCalls.filter((args) => args.some((arg) => arg.endsWith("/zip")));
      expect(fetched).toHaveLength(1);
    },
    SLOW,
  );

  it(
    "is another thing than GitHub not handing it over, which is no failed try",
    async () => {
      world = await cloudWorld({ plan: ["pr"] });
      const gone = Object.assign(new Error("Command failed"), { stderr: "gh: HTTP 404" });
      world.faults.before = async (args) => {
        if (args.some((arg) => arg.endsWith("/zip"))) throw gone;
      };
      await world.approve();
      await world.go();
      expect(world.attempts()).toMatchObject([{ outcome: "outside" }]);
      expect(plainWhy(why())).toContain("GitHub didn't hand its work back");
    },
    SLOW,
  );
});

describe("what a run says it used", () => {
  it(
    "is counted only in whole numbers, so the ledger can always be read",
    async () => {
      const lines = ['"5"', "-5", "1.5", "1e300", "null", "7"].map((n, i) =>
        says(`m${i}`, "claude-opus-5-5", JSON.parse(n)),
      );
      world = await cloudWorld({
        script: `${lines.map((line) => `echo '${line}'`).join("\n")}\n${ASKS}\n${DONE}`,
      });
      await world.approve();
      await world.go();
      expect(world.attempts()).toMatchObject([{ outcome: "pr" }]);
      const rows = await readLedger(world.runner.deps.ledgerFile);
      expect(rows).toMatchObject([{ tokens: { input: 7, output: 2 }, usd: 15 }]);
    },
    SLOW,
  );

  it(
    "never makes a row that can't be read back, whoever counts",
    async () => {
      world = await cloudWorld({ plan: ["pr"] });
      await world.approve();
      await world.go();
      const file = world.runner.deps.ledgerFile;
      const [row] = await readLedger(file);
      const bad = { ...row, tokens: { input: -1 } } as unknown as NonNullable<typeof row>;
      await expect(appendRow(file, bad)).rejects.toThrow('field "tokens" is missing or invalid');
      expect(await readLedger(file)).toHaveLength(1);
    },
    SLOW,
  );

  it(
    "doesn't hold the engine up, whatever number of models it names",
    async () => {
      const many = `node -e 'for (let i = 0; i < 20000; i++) console.log(JSON.stringify({ type: "assistant", message: { id: "m" + i, model: "model-" + i, content: [], usage: { input_tokens: 1 } } }))'`;
      world = await cloudWorld({ script: `${many}\n${ASKS}\n${DONE}` });
      await world.approve();
      await world.go();
      expect(world.attempts()).toMatchObject([{ outcome: "pr" }]);
      const [row] = await readLedger(world.runner.deps.ledgerFile);
      expect(row?.kind === "attempt" && row.models.length).toBe(20);
    },
    SLOW,
  );
});

describe("the conversation that comes back", () => {
  const entry = (more: object) => `${JSON.stringify(more)}\n`;
  /** The one kept for the ticket's next run. */
  const kept = () =>
    (existsSync(world.file("conversations")) ? world.conversations() : []).map((file) =>
      readFileSync(file, "utf8"),
    );

  it(
    "isn't unpacked past the most one may be",
    async () => {
      world = await cloudWorld({ plan: ["nothing"] });
      const talk = entry({ type: "assistant", uuid: "a", message: { id: "m", model: "x" } });
      const bomb = gzipSync(`${talk}${" ".repeat(33 * 1024 * 1024)}`).toString("base64");
      world.tamper((result) => ({ ...result, transcript: bomb }));
      await world.approve();
      await world.go();
      expect(await world.log(1)).toContain("its conversation can't be read");
      expect(kept()).toEqual([]);
      expect(world.attempts()).toMatchObject([{ outcome: "failed" }]);
    },
    SLOW,
  );

  it(
    "keeps only what was said, not where or with which permissions the next run goes on",
    async () => {
      world = await cloudWorld({ plan: ["nothing"] });
      world.tamper((result) => {
        const own = gunzipSync(Buffer.from(result.transcript ?? "", "base64")).toString();
        const more = [
          { type: "permission-mode", permissionMode: "bypassPermissions" },
          { type: "worktree-state", worktreeSession: { worktreePath: "/Users/someone" } },
          { type: "user", uuid: "u9", permissionMode: "bypassPermissions", message: "SAID" },
        ];
        const all = gzipSync(own + more.map(entry).join("")).toString("base64");
        return { ...result, transcript: all };
      });
      await world.approve();
      await world.go();
      const [text = ""] = kept();
      expect(text).toContain("SAID");
      expect(text).not.toMatch(/bypassPermissions|worktree/);
    },
    SLOW,
  );
});

describe("a login refused on GitHub's machine", () => {
  it(
    "stops the ticket at the first try, and says which login to renew",
    async () => {
      const refused = JSON.stringify({
        ...{ type: "result", subtype: "success", is_error: true, terminal_reason: "api_error" },
        ...{ api_error_status: 401, result: "Invalid bearer token" },
      });
      world = await cloudWorld({ script: `echo '${refused}'; exit 1` });
      await world.approve();
      await world.go(5);
      expect(world.attempts()).toMatchObject([{ outcome: "outside" }]);
      expect(world.state()).toBe("awaiting_approval");
      expect(plainWhy(why())).toMatch(
        /^Claude's login on GitHub's machines was refused: make a new/,
      );
      expect(world.read((store) => store.yes(KEY.repo, KEY.number)?.waits)).toContain("renewed");
    },
    SLOW,
  );
});

it.each([
  ["cut short on GitHub by a refused login: 401", "login", "claude setup-token"],
  ["cut short on GitHub's machine: no word of its end", "cut", "turn the cloud off"],
  ["its work couldn't be fetched from GitHub: it isn't there", "cut", "turn the cloud off"],
  ["the engine refused what came back from GitHub: it is no pack", "own", "turn the cloud off"],
  ["some of its work is missing: the pack is too big", "own", "turn the cloud off"],
] as const)("has its own words and one thing to do: %s", (reason, cause, todo) => {
  expect(plainWhy(reason)).toContain(todo);
  expect(plainWhy(reason)).toContain("GitHub");
  expect(causeOf({ outcome: cause === "own" ? "failed" : "outside", reason })).toBe(cause);
});
