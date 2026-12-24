// Alfred at the screen: he has a rough version made beside his question, hears what came of it, and its
// line is on the ticket he drafts. And the engine's routes for them, and the page the user opens.
import { afterEach, expect, it } from "vitest";
import {
  type AlfredWorld,
  alfredWorld,
  drafts,
  question,
  ticketBody,
} from "../../test-support/alfred-world.ts";
import { LEARNED, SAYS } from "../../test-support/rough-claude.ts";
import { type RoughWorld, roughWorld } from "../../test-support/rough-world.ts";
import { ROUTES } from "../src/api.ts";
import { holding } from "../src/rough/page.ts";
import { startEngine } from "../src/server.ts";

let a: AlfredWorld | undefined;
let x: RoughWorld | undefined;
const servers: Awaited<ReturnType<typeof startEngine>>[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await new Promise((done) => server.close(done));
  await a?.close();
  await x?.close();
  a = x = undefined;
});

const NONE = { repo: "owner/repo", left: null, rough: [] };
const ASK = { kind: "sketch", title: "The board's list", ask: "Wide or narrow?" };
const system = (args: string[]) => args[args.indexOf("--append-system-prompt") + 1] ?? "";
const schema = (args: string[]) => args[args.indexOf("--json-schema") + 1] ?? "";

it("has one made beside his question, is told what came of it, and it is on the ticket", async () => {
  x = await roughWorld();
  const { rough } = x;
  a = await alfredWorld([{ answer: { ...question("Which list?"), rough: ASK } }], {
    deps: { rough },
  });
  const asked = await a.say("a better list");
  expect(asked).toMatchObject({ phase: "asking", question: { text: "Which list?" } });
  const [first] = await a.claudeCalls();
  expect(system(first?.args ?? [])).toContain("When words can't settle a question");
  const [made] = await x.look();
  expect(made).toMatchObject({
    ...{ title: ASK.title, on_call: false, state: "done", page: true },
  });
  const id = made?.id as string;
  await a.answer([
    { answer: question("x") },
    { answer: question("And the font?") },
    { answer: drafts("One") },
  ]);
  await a.more("the wide one");
  const [, second] = await a.claudeCalls();
  expect(second?.stdin).toContain(id);
  expect(second?.stdin).toContain(SAYS);
  const now = await a.more("the same");
  expect(now.phase).toBe("drafted");
  const line = `A rough version, to learn from and not to copy (\`${id}\`, kept on the user's Mac): ${LEARNED}`;
  expect(now.drafts[0]?.reasoning).toContain(line);
  await a.fileIt();
  expect((await a.github()).issues[0]?.body).toContain(line);
});

it("leaves out one the user let go, and names none twice", async () => {
  x = await roughWorld();
  const { rough } = x;
  const both = { ...question("Which list?"), rough: ASK };
  a = await alfredWorld([{ answer: both }, { answer: both }], { deps: { rough } });
  await a.say("a better list");
  await a.more("another");
  const [one, two] = await x.look();
  rough.say("stop", { id: one?.id });
  x.store((s) => {
    const row = s.rough(one?.id ?? "");
    if (row) s.putRough({ ...row, state: "stopped" }, "now");
  });
  const said = `It was \`${two?.id}\`.`;
  await a.answer([
    {},
    {},
    { answer: { ...drafts(), drafts: [{ title: "One", body: ticketBody({ Why: said }) }] } },
  ]);
  const now = await a.more("the wide one");
  expect(now.drafts[0]?.reasoning).toBe(said);
  const heard = (await a.claudeCalls())[2]?.stdin;
  expect(heard).toContain(two?.id);
  expect(heard).not.toContain(one?.id);
});

it("asks for none where none can be made", async () => {
  a = await alfredWorld([{ answer: { ...question("Which?"), rough: ASK } }]);
  expect((await a.say("a better list")).phase).toBe("asking");
  const [first] = await a.claudeCalls();
  expect(system(first?.args ?? [])).not.toContain("When words can't settle a question");
  expect(schema(first?.args ?? [])).not.toContain('"rough"');
});

it("answers the window's routes, and with none to make has none", async () => {
  x = await roughWorld();
  const open = async (rough?: RoughWorld["rough"]) => {
    const file = (x as RoughWorld).file;
    const server = await startEngine({
      ...{
        port: 0,
        build: "test",
        gh: async () => "",
        repo: "owner/repo",
        ...(rough && { rough }),
      },
      ...{ registryFile: file("agents.yaml"), settingsFile: file("settings") },
      ...{ ledgerFile: file("ledger.jsonl"), ticketsFile: file("conductor.db") },
    });
    servers.push(server);
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    return async (path: string, body?: object) => {
      const headers = { "content-type": "application/json" };
      const write = { method: "POST", headers, body: JSON.stringify(body) };
      const res = await fetch(base + path, body && write);
      return [res.status, await res.json()];
    };
  };
  const call = await open(x.rough);
  const id = await x.ask();
  await x.look();
  const [status, view] = await call(ROUTES.rough);
  expect([status, view.rough[0]]).toMatchObject([200, { id, state: "done" }]);
  expect(await call(ROUTES.roughOpen, { id })).toEqual([
    200,
    { path: x.file(`rough/${id}/open.html`) },
  ]);
  expect(await call(ROUTES.roughOpen, { id: "../.." })).toEqual([
    404,
    { error: "there is no such rough version" },
  ]);
  expect((await call(ROUTES.roughAgain, { id }))[1].rough[0].state).toBe("done"); // only a failed one
  expect(await call(ROUTES.roughSeen, { id })).toEqual([200, NONE]);
  expect((await call(ROUTES.roughStop, {}))[0]).toBe(404);
  const none = await open();
  expect(await none(ROUTES.rough)).toEqual([200, NONE]);
  expect((await none(ROUTES.roughStop, { id }))[0]).toBe(503);
});

it("holds what he made in a frame of its own, whatever it says", () => {
  const page = holding('The "wide" <list>', `<a href="x">&amp;</a></iframe><script>"1"</script>`);
  expect(page).toContain("The &quot;wide&quot; &lt;list&gt;");
  const inside = /srcdoc="([^"]*)"><\/iframe>\s*$/.exec(page)?.[1];
  expect(inside?.replaceAll("&quot;", '"').replaceAll("&amp;", "&")).toBe(
    `<a href="x">&amp;</a></iframe><script>"1"</script>`,
  );
  expect(page).toContain('sandbox="allow-scripts"');
  // The whole of it: one more source, or one rule less, is a way out.
  const rules = /http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(page)?.[1];
  expect(rules?.split("; ")).toEqual([
    ...["default-src 'none'", "script-src 'unsafe-inline'", "style-src 'unsafe-inline'"],
    ...["img-src data: blob:", "font-src data:", "media-src data: blob:"],
    ...["frame-src 'none'", "form-action 'none'", "base-uri 'none'", "webrtc 'block'"],
  ]);
  expect(page.indexOf("http-equiv")).toBeLessThan(page.indexOf("<iframe"));
});
