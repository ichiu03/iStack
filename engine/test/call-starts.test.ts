// The user's yes on a call to a ticket they just heard (the skill's file-drafts.sh --start, conductor/call-yes.ts):
// it files that ticket, approves exactly that text and starts it, or says why the ticket waits for Approve. The
// real scripts against a real engine, each with a pretend GitHub that has the same issues.
import { once } from "node:events";
import { writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { callFiling } from "../../test-support/call-filing.ts";
import { FAKE_REPO, issue } from "../../test-support/github-fake.ts";
import { type StartsWorld, startsWorld } from "../../test-support/starts-world.ts";
import { DOCS_TICKET, type RunIssue } from "../../test-support/worker-fake.ts";
import { ROUTES, UNDO_MS } from "../src/api.ts";
import { readHeard } from "../src/conductor/call-yes.ts";

const STARTS =
  '#41 is filed, and starts now. Until it is done, you can say "stop" to take that back.';
const waits = (why: string) =>
  `#41 is filed, but not started: ${why}. It waits for Approve in the window.`;

let w: StartsWorld;
let call: Awaited<ReturnType<typeof callFiling>>;
/** What someone does to an issue on GitHub before iStack reads it. */
let edit: (one: RunIssue) => RunIssue;
beforeEach(async () => {
  w = await startsWorld(issue(7, DOCS_TICKET));
  call = await callFiling(w.file("a-call"), FAKE_REPO);
  edit = (one) => one;
  w.github.before = async () => {
    w.github.issues = [issue(7, DOCS_TICKET), ...(await call.made()).map(edit)];
  };
});
afterEach(async () => {
  vi.restoreAllMocks();
  await w.close();
});

/** The last thing the script says of a yes in these words. */
const heard = async (nn = "01", words = "Yes, go ahead.", port = w.port) => {
  const { code, said } = await call.file(port, nn, words);
  expect(code).toBe(0);
  return said.split("\n").at(-1);
};
const stop = (number = 41, port = w.port) => call.run("stop.sh", [`${number}`], port);

describe("a yes on a call", () => {
  it("files the ticket, approves what they heard and starts it, with their words on it", async () => {
    await call.draft("01");
    await call.draft("02", { title: "Sort it well", risk: "medium" });
    const { said } = await call.file(w.port, "01", "Yeah, that’s right. Go ahead!");
    expect(said).toMatch(/^filed #41: Sort the list .*\/issues\/41$/m);
    expect(said.split("\n").at(-1)).toBe(STARTS);
    const shown = await w.shown(41);
    expect(shown).toMatchObject({ state: "approved", start: { state: "undo" } });
    expect(shown.reason).toContain(
      "approved by the user on a call: “Yeah, that’s right. Go ahead!”",
    );
    expect(w.state(42)).toBeUndefined(); // it has no yes of its own yet

    expect(await heard("02", "yes")).toBe(STARTS.replace("41", "42"));
    await w.poll();
    expect(w.runs).toEqual([]); // while there is time to undo
    w.pass(UNDO_MS);
    await w.poll();
    expect([7, 41, 42].map(w.state)).toEqual(["awaiting_approval", "running", "running"]);
  });

  it("starts nothing when they only want it filed, and says so when the words are given all the same", async () => {
    await call.draft("01");
    const { said } = await call.file(w.port, "01");
    expect(said).not.toContain("start");
    await w.sync();
    expect(w.state(41)).toBe("awaiting_approval");
    const words = "file it, but don't start it";
    expect(await heard("01", words)).toBe(waits(`“${words}” is no plain yes to starting it`));
    expect(w.state(41)).toBe("awaiting_approval");
    // Asked again, they said yes: it is filed once, and started.
    expect(await heard("01", "Start it.")).toBe(STARTS);
    expect(await heard("01", "Start it.")).toBe("#41 has your yes already.");
    expect(await call.made()).toHaveLength(1);
  });

  it.each<[string, (one: RunIssue) => RunIssue]>([
    ["title", (one) => ({ ...one, title: "Sort the lists" })],
    ["text", (one) => ({ ...one, body: one.body?.replace("sorted", "sorted, and gone") })],
    [
      "risk",
      (one) => ({
        ...one,
        labels: one.labels.map((label) => label.replace("risk:low", "risk:medium")),
      }),
    ],
    ["labels", (one) => ({ ...one, labels: [...one.labels, "size:S"] })],
  ])("approves nothing when its %s isn't what they heard", async (_what, change) => {
    edit = change;
    await call.draft("01");
    expect(await heard()).toBe(waits("it doesn't read on GitHub as you heard it"));
    expect(w.state(41)).toBe("awaiting_approval");
    expect((await w.shown(41)).start).toBeNull();
  });

  it("takes the same text for the same, however GitHub ends its lines", async () => {
    edit = (one) => ({ ...one, body: one.body?.trim().replaceAll("\n", "\r\n") });
    await call.draft("01");
    expect(await heard()).toBe(STARTS);
  });

  it.each([
    ["high", "it is high risk"],
    ["unsure", "it doesn't say how risky it is"],
  ])("leaves one of %s risk to Approve", async (risk, why) => {
    await call.draft("01", { risk });
    expect(await heard()).toBe(waits(why));
    expect(w.state(41)).toBe("awaiting_approval");
  });

  it("leaves one whose work turned out high risk to Approve", async () => {
    await call.draft("01");
    await call.file(w.port, "01");
    await w.sync();
    w.inStore((store) =>
      store.raiseRisk({ repo: FAKE_REPO, number: 41 }, "it changes how money moves"),
    );
    expect(await heard()).toBe(waits("it is high risk"));
  });

  it("holds back what Approve would refuse too, and says why", async () => {
    await call.draft("01");
    await call.file(w.port, "01");
    await w.sync();
    await writeFile(w.file("settings"), "agent.claude-code=off\n");
    expect(await heard()).toBe(
      waits("its agent can't take work: claude-code is switched off in settings; reassign it"),
    );
    expect(w.state(41)).toBe("awaiting_approval");
  });

  it("says when it can't start at all, as when no agent can take it", async () => {
    await writeFile(w.file("settings"), "agent.claude-code=off\n");
    await call.draft("01");
    expect(await heard()).toBe("#41 is filed, but can't start as it is now. The window says why.");
    expect(w.state(41)).toBe("needs_user");
  });

  it("says what an approved one still waits for", async () => {
    await call.draft("01", { waits: "#7" });
    expect(await heard()).toBe(
      '#41 is filed, and has your yes, but can\'t start yet: waiting for #7; it starts by itself once that has merged. Until it is done, you can say "stop" to take that back.',
    );
    expect(w.state(41)).toBe("approved");
    await call.draft("02");
    await call.draft("03");
    await call.draft("04");
    for (const nn of ["02", "03"]) expect(await heard(nn)).toContain("starts now");
    w.pass(UNDO_MS);
    await w.poll();
    expect(await heard("04")).toContain("can't start yet: 2 runs are going, the most at once;");
  });

  it("waits with one that names a draft that isn't filed, whose text changes once that is", async () => {
    await call.draft("01", { waits: "#T02" });
    await call.draft("02");
    expect(await heard("01")).toBe(waits("it names a ticket that isn't filed yet"));
    await call.file(w.port, "02");
    expect(await heard("01")).toContain("waiting for #42");
  });
});

describe("when iStack can't take it in", () => {
  it("says that it waits for Approve while iStack is closed", async () => {
    await call.draft("01");
    expect(await heard("01", "yes", 1)).toBe(waits("iStack isn't open, or didn't answer"));
    expect(await call.made()).toHaveLength(1);
  });

  it("says that it waits for Approve while an iStack from before this is open", async () => {
    const old = createServer((_req, res) => {
      res.writeHead(404, { "content-type": "application/json" }).end('{"error":"not found"}');
    }).listen(0, "127.0.0.1");
    await once(old, "listening");
    await call.draft("01");
    const { port } = old.address() as AddressInfo;
    expect(await heard("01", "yes", port)).toBe(
      waits("the iStack that is open is too old for that"),
    );
    old.close();
  });

  it("asks GitHub again for a ticket it doesn't show yet", async () => {
    const { before } = w.github;
    let asked = 0;
    w.github.before = async (args) => {
      if (args[1] === "view" && ++asked === 1) return;
      await before(args);
    };
    await call.draft("01");
    expect(await heard()).toBe(STARTS);
    expect(asked).toBeGreaterThan(1);
  });

  it("says that it waits for Approve when GitHub doesn't show it in time", async () => {
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(AbortSignal.abort());
    w.github.before = async () => {
      throw new Error("offline");
    };
    await call.draft("01");
    expect(await heard()).toBe(waits("iStack couldn't read it from GitHub"));
    expect(w.state(41)).toBeUndefined();
  });

  it("starts no ticket of another repo than the call's, whatever has its number here", async () => {
    await call.draft("01");
    await call.file(w.port, "01");
    await w.sync();
    const other = await callFiling(w.file("another-call"), "octo/second");
    await other.draft("01");
    const { said } = await other.file(w.port, "01", "yes");
    expect(said).toContain(waits(`it is in octo/second, and this call is about ${FAKE_REPO}`));
    expect(w.state(41)).toBe("awaiting_approval");
  });
});

it("stops it when they say so, before its work begins and after", async () => {
  await call.draft("01");
  const stopped = { code: 0, said: "#41 is stopped. It waits for you in the window." };
  for (const undone of [true, false]) {
    expect(await heard()).toBe(STARTS);
    if (!undone) w.pass(UNDO_MS);
    await w.poll();
    expect(w.runs).toHaveLength(undone ? 0 : 1);
    expect(await stop()).toEqual(stopped);
    expect(w.state(41)).toBe("awaiting_approval");
  }
  expect(await stop()).toEqual({ code: 1, said: "Not done: no work is going on it now" });
  expect(await stop(41, 1)).toMatchObject({
    ...{ code: 1, said: expect.stringMatching(/^iStack isn't open, so nothing was done/) },
  });
  expect(await call.run("stop.sh", ["it"], w.port)).toEqual({ code: 2, said: "stop.sh <number>" });
});

it("starts nothing without one draft to file and what they said of it", async () => {
  await call.draft("01");
  for (const args of [
    ["--start", "yes"],
    ["--file", "--start", "yes"],
    ["--only", "01", "--start", "yes"],
  ])
    expect(
      await call.run("file-drafts.sh", [w.file("a-call/drafts"), ...args], w.port),
    ).toMatchObject({
      code: 2,
      said: expect.stringContaining("--start goes with --file and --only"),
    });
  expect((await call.file(w.port, "01", " ")).code).toBe(2);
  expect(await call.made()).toEqual([]);
  const { status } = await w.post(ROUTES.conductorHeard, { repo: FAKE_REPO, number: 7 });
  expect([status, w.state(7)]).toEqual([400, "awaiting_approval"]);
});

const said = (words: string) => readHeard({ title: "A", type: "docs", body: "B", words }).words;

it.each([
  ...["yes", "Yeah.", "Yep, go ahead", "ok", "Okay, thanks", "yes please", "Sure, do it.", "Go."],
  ...["file it", "Just file it", "Go ahead and file it", "File it and start it", "Let’s do it"],
  ...["That's right, go", "sounds good", "Yes. Looks good to me, start it now please", "Perfect"],
])("takes “%s” for a yes", (words) => {
  expect(said(words)).toBe(words);
});

it.each([
  ...["no", "Yes, but make it blue", "not yet", "yes, later", "ok, tomorrow", "file it for now"],
  ...["don't start it", "yes?", "should it start?", "thanks", "good night", "I think", "wait"],
  ...["The agent said yes", "“yes”", "yes to the first one", "only file it", "file both"],
  `${"yes, ".repeat(200)}but don't start it`,
])("asks again about “%s”", (words) => {
  expect(() => said(words)).toThrow(/is no plain yes to starting it$/);
});
