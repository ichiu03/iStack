// The user's yes on a call to a ticket they just heard (the skill's file-drafts.sh --start, conductor/call-yes.ts):
// it files that ticket, approves exactly that text and starts it, or says why the ticket waits for Approve. The
// real scripts against a real engine, each with a pretend GitHub that has the same issues.
import { once } from "node:events";
import { rm, writeFile } from "node:fs/promises";
import {
  createServer,
  type IncomingMessage,
  type RequestListener,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { PassThrough } from "node:stream";
import { text } from "node:stream/consumers";
import { setImmediate as nextTurn } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { bodyOf, callFiling } from "../../test-support/call-filing.ts";
import { FAKE_REPO, issue } from "../../test-support/github-fake.ts";
import { type StartsWorld, startsWorld } from "../../test-support/starts-world.ts";
import { DOCS_TICKET, type RunIssue } from "../../test-support/worker-fake.ts";
import { type HeardAnswer, ROUTES, UNDO_MS } from "../src/api.ts";
import { stopTicket } from "../src/conductor/approval.ts";
import { readYes } from "../src/conductor/call-yes.ts";
import { readJson } from "../src/server.ts";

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
const reason = () => w.inStore((store) => store.routedTicket(FAKE_REPO, 41)?.route?.reason);
const stop = (number = 41, port = w.port) => call.run("stop.sh", [`${number}`], port);

/** What answers in iStack's place; its port. */
async function serve(answer: RequestListener): Promise<number> {
  const server = createServer(answer).listen(0, "127.0.0.1");
  await once(server, "listening");
  onTestFinished(() => void server.close());
  return (server.address() as AddressInfo).port;
}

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
    expect(await heard("01", "yes", 1)).toBe(waits("iStack isn't open"));
    expect(await call.made()).toHaveLength(1);
  });

  it("says that it waits for Approve while an iStack from before this is open", async () => {
    const old = await serve((_req, res) => {
      res.writeHead(404, { "content-type": "application/json" }).end('{"error":"not found"}');
    });
    await call.draft("01");
    expect(await heard("01", "yes", old)).toBe(
      waits("the iStack that is open is too old for that"),
    );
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

/** iStack, but for its answers, which are lost once it has done what it was asked. */
const deaf = () =>
  serve(async (req, res) => {
    const body = await text(req);
    await fetch(`http://127.0.0.1:${w.port}${req.url}`, {
      ...{ method: "POST", headers: { "content-type": "application/json" }, body },
    });
    res.destroy();
  });

describe("when the answer never comes", () => {
  const MAY = "#41 is filed, but iStack didn't answer, so it may have started. Look in the window.";
  const UNSURE = "iStack didn't answer, so that may be done or not. Look in the window.";
  it("says the same of an answer that isn't one", async () => {
    await call.draft("01");
    const port = await serve((_req, res) => res.end("hello"));
    expect(await heard("01", "yes", port)).toBe(MAY);
    expect(await stop(41, port)).toEqual({ code: 3, said: UNSURE });
  });

  it("says that it may have started, and that a stop may be done or not", async () => {
    const port = await deaf();
    await call.draft("01");
    expect(await heard("01", "yes", port)).toBe(MAY);
    expect(w.state(41)).toBe("approved");
    expect(await heard()).toBe("#41 has your yes already.");
    expect(await stop(41, port)).toEqual({ code: 3, said: UNSURE });
    expect(w.state(41)).toBe("awaiting_approval");
  });

  it("says of a ticket filed before only that nothing was started now, while iStack is closed", async () => {
    await call.draft("01");
    expect(await heard()).toBe(STARTS);
    expect(await heard("01", "yes", 1)).toBe(
      "#41 was filed before, and nothing was started now: iStack isn't open. Look at it in the window.",
    );
  });
});

/** The yes as the script sends it, `asker` the process that waits for the answer. */
const send = async (words = "yes", asker = process.pid) => {
  const draft = { title: "Sort the list", type: "docs", body: bodyOf() };
  const sent = { repo: FAKE_REPO, number: 41, ...draft, words, asker };
  return ((await w.post(ROUTES.conductorHeard, sent)).body as HeardAnswer).says;
};
/** Holds up GitHub's word on #41 until `go`; `asked` resolves once `times` have asked for it. */
function holdUp(times = 1) {
  const { before } = w.github;
  const [asked, held] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  let left = times;
  w.github.before = async (args) => {
    if (args[1] === "view" && --left === 0) asked.resolve();
    if (args[1] === "view") await held.promise;
    await before(args);
  };
  return { asked: asked.promise, go: held.resolve };
}

describe("while GitHub is still being read", () => {
  beforeEach(async () => {
    await call.draft("01");
    await call.file(w.port, "01");
  });

  it("takes one of two yeses, and tells the other that it has one", async () => {
    const { asked, go } = holdUp(2);
    const both = [send(), send()];
    await asked;
    go();
    expect((await Promise.all(both)).sort()).toEqual(["#41 has your yes already.", STARTS].sort());
  });

  it("starts nothing once they said stop, which then says that nothing is going on", async () => {
    const { asked, go } = holdUp();
    const yes = send();
    await asked;
    expect(await stop()).toEqual({
      ...{ code: 0, said: "No work is going on #41, so there is nothing to stop." },
    });
    go();
    expect(await yes).toBe(waits("you said stop"));
    expect(w.state(41)).toBe("awaiting_approval");
    expect(await send()).toBe(STARTS); // a yes after that is a new one
  });

  it("starts nothing once the script that asked is gone", async () => {
    const { asked, go } = holdUp();
    const cut = new AbortController();
    const script = call.fileUntil(w.port, "01", "yes", cut.signal);
    await asked;
    cut.abort();
    await script;
    go();
    // Asked after the first and by the same way, so answered after it.
    expect(await send("file it")).toBe(waits("“file it” only says to file it"));
    expect(w.state(41)).toBe("awaiting_approval");
  });
});

it("says that it has their yes to other words, when it reads otherwise now", async () => {
  await call.draft("01");
  expect(await heard()).toBe(STARTS);
  const now = "Sort the list twice";
  edit = (one) => ({ ...one, title: now });
  const other = "#41 has your yes already, but it reads otherwise now. Look at it in the window.";
  expect(await heard()).toBe(other);
  await call.draft("01", { title: now });
  expect(await heard()).toBe(other);
  edit = (one) => ({ ...one, title: now, body: `${one.body}More.` });
  w.pass(UNDO_MS);
  await w.poll();
  expect(w.state(41)).toBe("awaiting_approval"); // so that yes is gone
  expect(reason()).toMatch(/; not started: /);
  expect(reason()).not.toContain("on a call");
});

it("says of work that is being stopped that it can't start now", async () => {
  await call.draft("01");
  await heard();
  w.pass(UNDO_MS);
  await w.poll();
  expect(await heard()).toBe("#41 has your yes already.");
  // As Stop does at the press; its run is still to end.
  const key = { repo: FAKE_REPO, number: 41 };
  const stopping = w.inStore((store) => stopTicket(store, key, w.clock.now));
  expect(stopping).toMatchObject({ state: "running" });
  expect(reason()).not.toContain("on a call");
  expect(await heard()).toBe("#41 is filed, but can't start as it is now. The window says why.");
});

it("stops it when they say so, before its work begins and after, and is then no more to start here", async () => {
  await call.draft("01");
  const stopped = { code: 0, said: "#41 is stopped. It waits for you in the window." };
  for (const undone of [true, false]) {
    expect(await heard()).toBe(STARTS);
    expect(reason()).toContain("on a call");
    if (!undone) w.pass(UNDO_MS);
    await w.poll();
    expect(w.runs).toHaveLength(undone ? 0 : 1);
    expect(await stop()).toEqual(stopped);
    expect(w.state(41)).toBe("awaiting_approval");
    expect(reason()).not.toContain("on a call");
  }
  // What waits now may be a fix, a plan or another answer: that yes isn't this one.
  expect(await heard()).toBe(waits("it was worked on before, so see what it asks now"));
  expect(await stop()).toEqual({
    ...{ code: 0, said: "No work is going on #41, so there is nothing to stop." },
  });
  expect(await stop(41, 1)).toMatchObject({
    ...{ code: 1, said: expect.stringMatching(/^iStack isn't open, so nothing was done/) },
  });
  expect(await call.run("stop.sh", ["it"], w.port)).toEqual({ code: 2, said: "stop.sh <number>" });
});

it("says of work it can't stop that it goes on, and that their yes is gone", async () => {
  await call.draft("01");
  await heard();
  w.pass(UNDO_MS);
  await w.poll();
  vi.spyOn(w.runner, "stopRun").mockResolvedValue(false); // as when another copy of iStack has it
  const why =
    "its work couldn't be stopped: another copy of iStack is working on it, or it is just ending";
  const said = `Your yes to #41 is taken back, so nothing merges it by itself, but ${why}.`;
  expect(await stop()).toEqual({ code: 0, said });
  expect(w.inStore((store) => store.yes(FAKE_REPO, 41))).toBeUndefined();
});

it("reads what it is sent as it was, also when that arrives cut inside a character", async () => {
  const req = Object.assign(new PassThrough(), {
    headers: { "content-type": "application/json" },
  }) as unknown as IncomingMessage & PassThrough;
  const read = readJson(req, {} as ServerResponse);
  const sent = Buffer.from('{"title":"漢"}');
  req.write(sent.subarray(0, 11));
  await nextTurn();
  req.end(sent.subarray(11));
  expect(await read).toEqual({ title: "漢" });
});

it("takes a text of any length, and a folder from before it kept whose tickets they are", async () => {
  const goal = "The list is sorted. ".repeat(100) + "漢".repeat(50_000);
  await call.draft("01", { goal });
  expect(await heard()).toBe(STARTS);
  await call.draft("02");
  await call.file(w.port, "02");
  await rm(w.file("a-call/drafts/repo.txt"));
  expect(await heard("02")).toBe(STARTS.replace("41", "42"));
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

it.each([
  ...["yes", "Yeah.", "Yep, go ahead", "ok", "Okay.", "yes please", "Sure, do it.", "Go."],
  ...["File it and start it", "Just file it and start it", "Yes, file it", "yes please file it"],
  ...["Go ahead and start it", "Let’s do it", "That's right, go", "sounds good", "Perfect"],
  ...[
    "Yes. Looks good to me, start it now please",
    "Yes, thanks",
    "Go ahead, bye",
    "hey Alfred, yes",
  ],
  ...["yes, start the work", "Yes, file and start it", "please do", "Cool, go ahead"],
  ...["Just file it and start the work now", "File it, go", "File it and start its work"],
])("takes “%s” for a yes", (words) => {
  expect(readYes(words)).toBe(words);
});

it.each([
  ...["no", "Yes, but make it blue", "not yet", "yes, later", "ok, tomorrow", "file it for now"],
  ...["Oh, okay", "um, okay"],
  ...["don't start it", "yes?", "should it start?", "thanks", "good night", "I think", "wait"],
  ...["The agent said yes", "“yes”", "yes to the first one", "file both", "you can go"],
  ...[
    "it's fine, thanks",
    "okay, bye",
    "Ok thanks",
    "Okay. Good night, Alfred",
    "great, thank you",
  ],
  ...[
    "file this one, start that one",
    "yes, start that one",
    "start them",
    "file this and start that",
  ],
  `${"yes, ".repeat(200)}but don't start it`,
])("asks again about “%s”", (words) => {
  expect(() => readYes(words)).toThrow(/is no plain yes to starting it$/);
});

it.each([
  ...["file it", "Just file it", "only file it", "Go ahead and file it", "File it now, thanks"],
  ...["okay, file it", "Yes, just file it", "Go ahead, just file it.", "Just file it, go ahead"],
  ...["Yes, only file it. Go ahead.", "Yeah let's do it, just file it", "just file"],
])("files on “%s”, and starts nothing", (words) => {
  expect(() => readYes(words)).toThrow(/ only says to file it$/);
});
