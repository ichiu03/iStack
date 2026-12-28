// What comes back from GitHub's machine, when it isn't what an honest run hands back: refused as the
// run's own failure, never in the ledger or the next conversation, and read without holding the engine up.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { KEY } from "../../test-support/cant-do-world.ts";
import { keyFile, logFile, loginFile } from "../../test-support/cloud-github.ts";
import { type CloudWorld, cloudWorld, isAsk } from "../../test-support/cloud-world.ts";
import { apiFailure, prFiles, type ResultEvent } from "../src/conductor/claude-worker.ts";
import { newKeys } from "../src/conductor/cloud-seal.ts";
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
const isFetch = (args: string[]) => args.some((arg) => arg.endsWith("/zip"));
const REFUSED = "the engine refused what came back from GitHub: ";
const why = () => world.attempts()[0]?.reason ?? "";

describe("work the engine doesn't take in", () => {
  it(
    "is a failed try, which keeps the conversation and what the agent said",
    async () => {
      world = await cloudWorld({ plan: ["nothing", "pr"] });
      world.tamper((result) => ({ ...result, pack: "AAAA", drafts: "## A typo\nIn it.\n" }));
      await world.approve();
      await world.go();
      expect(world.attempts()).toMatchObject([{ outcome: "failed", usd: 37.5 }]);
      expect(why()).toContain(REFUSED);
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
      expect(world.ghCalls.filter(isFetch)).toHaveLength(1);
    },
    SLOW,
  );

  it(
    "is another thing than GitHub not handing it over, which is no failed try",
    async () => {
      world = await cloudWorld({ plan: ["pr"] });
      const gone = Object.assign(new Error("Command failed"), { stderr: "gh: HTTP 404" });
      world.faults.before = async (args) => {
        if (isFetch(args)) throw gone;
      };
      await world.approve();
      await world.go();
      expect(world.attempts()).toMatchObject([{ outcome: "outside" }]);
      expect(plainWhy(why())).toContain("GitHub didn't hand its work back");
    },
    SLOW,
  );

  it(
    "is a failed try too when the engine can't put it in place, fetched once",
    async () => {
      world = await cloudWorld({ plan: ["pr"] });
      world.faults.before = async (args) => {
        if (!isFetch(args)) return;
        const { title } = prFiles(world.attempts()[0]?.log ?? "");
        mkdirSync(title, { recursive: true }); // where its PR's title is to go
      };
      await world.approve();
      await world.go();
      expect(why()).toContain(REFUSED);
      expect(world.attempts()).toMatchObject([{ outcome: "failed", usd: 37.5 }]);
      expect(world.ghCalls.filter(isFetch)).toHaveLength(1);
      expect(await world.calls()).toHaveLength(1);
    },
    SLOW,
  );

  const odd: [string, object][] = [
    ["a message with nothing in it", { type: "assistant", message: { content: [null] } }],
    ["a result that is no text", { type: "result", subtype: "success", result: 5 }],
    ["a cost that is no number", { type: "result", subtype: "success", total_cost_usd: "5" }],
    ["a denial of nothing", { type: "result", subtype: "success", permission_denials: [null] }],
  ];
  it.each(odd)(
    "isn't lost to one odd line it printed: %s",
    async (_name, line) => {
      world = await cloudWorld({ script: `${ASKS}\necho '${JSON.stringify(line)}'` });
      await world.approve();
      await world.go(2);
      expect(world.attempts()).toMatchObject([{ outcome: "pr", usd: 37.5 }]);
      expect(await world.log(1)).toContain("passed over a line it printed: ");
      expect(world.runs()).toHaveLength(1);
    },
    SLOW,
  );
});

const NO_LOGIN =
  "the Claude login on GitHub is missing or isn't one line: save it again as CLAUDE_CODE_OAUTH_TOKEN in istack-agents";

describe("a run whose job can't open what it was sent", () => {
  const cases: [string, string, () => void][] = [
    [
      "the key on GitHub isn't this Mac's",
      "the key on GitHub isn't this Mac's: run pnpm cloud-key again",
      () => writeFileSync(keyFile(world.hub), newKeys().privateKey),
    ],
    [
      "GitHub has no key",
      "the key on GitHub isn't this Mac's: run pnpm cloud-key again",
      () => writeFileSync(keyFile(world.hub), ""),
    ],
    [
      "it is another one than was sent",
      "the job on GitHub couldn't make out what it was sent: it and this iStack aren't of one version",
      () => {
        world.faults.before = async (args) => {
          if (!isAsk(args)) return;
          const blobs = join(world.hub.dir, "blobs");
          for (const name of readdirSync(blobs)) writeFileSync(join(blobs, name), "another");
        };
      },
    ],
    ["GitHub has no Claude login", NO_LOGIN, () => writeFileSync(loginFile(world.hub), "")],
    ["that login is two lines", NO_LOGIN, () => writeFileSync(loginFile(world.hub), "made\nup")],
  ];
  it.each(cases)(
    "goes to the Mac after one try, which cost nothing, and says why: %s",
    async (_name, reason, make) => {
      world = await cloudWorld({ plan: ["pr"] });
      await world.approve();
      make();
      await world.go(3);
      expect(world.runs()).toHaveLength(1);
      expect(readFileSync(logFile(world.hub, 1001), "utf8")).not.toMatch(/made|agent is running/);
      expect(world.attempts()).toMatchObject([{ attempt: 1, outcome: "pr" }]);
      expect(world.place()).toBeUndefined();
      expect(world.attempts()[0]?.usd).toBeLessThan(15);
      expect(world.read((store) => store.cloudRefusal(KEY.repo, KEY.number))).toBe(reason);
      expect(await world.calls()).toHaveLength(1); // the Mac's
      expect(world.kept()).toEqual([]);
    },
    SLOW,
  );

  it(
    "cost nothing either when the user stopped it meanwhile",
    async () => {
      world = await cloudWorld({ plan: ["pr"] });
      writeFileSync(keyFile(world.hub), newKeys().privateKey);
      world.faults.before = async (args) => {
        if (isFetch(args)) await world.runner.stopRun(KEY);
      };
      await world.approve();
      await world.go(2);
      expect(world.attempts()).toMatchObject([{ outcome: "stopped", usd: 0 }]);
      expect(await readLedger(world.runner.deps.ledgerFile).catch(() => [])).toEqual([]);
    },
    SLOW,
  );
});

it("reads why the API ended a run whatever the words with it are", () => {
  const event = { type: "result", is_error: true, terminal_reason: "api_error", result: 5 };
  const result = { ...event, api_error_status: 429 } as unknown as ResultEvent;
  expect(apiFailure(result)).toBe("a usage limit: 5");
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
      expect(rows).toMatchObject([{ tokens: { input: 7, output: 2 }, usd: 37.5 }]);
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
  ["cut short on GitHub by a refused login: 401", "cloud_login", "claude setup-token"],
  ["cut short on GitHub's machine: no word of its end", "cut", "turn the cloud off"],
  ["its work couldn't be fetched from GitHub: it isn't there", "cut", "turn the cloud off"],
  ["the engine refused what came back from GitHub: it is no pack", "own", "turn the cloud off"],
  ["some of its work is missing: the pack is too big", "own", "turn the cloud off"],
] as const)("has its own words and one thing to do: %s", (reason, cause, todo) => {
  expect(plainWhy(reason)).toContain(todo);
  expect(plainWhy(reason)).toContain("GitHub");
  expect(causeOf({ outcome: cause === "own" ? "failed" : "outside", reason })).toBe(cause);
});
