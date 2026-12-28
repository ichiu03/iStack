// A fake Alfred for the window: his routes' contract (engine/src/api.ts) over replies a test plans,
// with no claude and no gh. Unit tests hand it to the window as its bridge and call `step` to let
// him finish; e2e tests put it in front of a real engine (`alfredWorld`), where he steps by himself.
import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import type { AlfredBridge } from "../app/src/window/alfred.ts";
import type {
  AlfredCancel,
  AlfredDraft,
  AlfredFile,
  AlfredQuestion,
  AlfredRevise,
  AlfredSend,
  AlfredState,
  Board,
  TicketKey,
  TicketState,
} from "../engine/src/api.ts";
import { ROUTES } from "../engine/src/api.ts";
import { readRepo } from "../engine/src/registry.ts";
import { issue, writeWorld } from "./github-fake.ts";
import { engineHealth, freePort } from "./helpers.ts";
import {
  DOCS_TICKET,
  engineEnv,
  fakeRunGhBin,
  REGISTRY,
  type RunIssue,
  runWorld,
} from "./worker-fake.ts";

/** What he comes back with after thinking. */
export type Reply =
  | ({ ask: string; choices?: string[] } & Pick<AlfredQuestion, "kind" | "recommended">)
  | { drafts: AlfredDraft[] }
  | { fail: string };

export function draft(title: string, more: Partial<AlfredDraft> = {}): AlfredDraft {
  const one = {
    ...{ title, goal: `${title}, so it helps.`, reasoning: "People asked for it.", number: null },
    done: [{ id: "C1", text: `${title} works`, check: "unit test" }],
    ...more,
  };
  return { body: issueBody(one), ...one };
}

/** The issue the draft is filed as (.github/ISSUE_TEMPLATE/ticket.yml). */
function issueBody({ goal, reasoning, done }: Omit<AlfredDraft, "body">): string {
  const criteria = done.map(({ text, check }) => `- [ ] ${text}. Check: ${check}`).join("\n");
  return `### Goal\n\n${goal}\n\n### Why\n\n${reasoning}\n\n### Done criteria\n\n${criteria}\n`;
}

const IDLE: AlfredState = {
  ...{ phase: "idle", request: null, revises: null, messages: [], question: null, drafts: [] },
  ...{ version: null, filed: [], error: null, usd: 0, public_repo: false },
};

/** A refusal, worded as engine-client.ts throws it and as Electron's IPC then wraps it. */
export class Refused extends Error {
  readonly status: number;
  readonly why: string;
  constructor(status: number, why: string) {
    const body = JSON.stringify({ error: why });
    super(`Error invoking remote method 'alfred': Error: Engine answered ${status}: ${body}`);
    this.status = status;
    this.why = why;
  }
}

const ACTIVE = ["thinking", "asking", "drafted", "filing"];

export class FakeAlfred implements AlfredBridge {
  state: AlfredState = IDLE;
  /** Every call, in order, with what it carried. */
  calls: { route: string; body?: object }[] = [];
  /** What he says next, first to last. */
  replies: Reply[] = [];
  /** Titles GitHub refuses, once each. */
  refuse = new Set<string>();
  dictation = true;
  /** Where the engine has a ticket; undefined when it has none. */
  stateOf: (ticket: TicketKey) => Promise<TicketState | undefined> = async () => "needs_user";
  /** Writes one draft to GitHub and answers its number. */
  write: (one: AlfredDraft) => Promise<number> = async (one) => one.number ?? this.#nextIssue++;
  #nextIssue = 14;
  #made = 0;

  async alfred() {
    this.calls.push({ route: "alfred" });
    return this.state;
  }

  async alfredSend(send: AlfredSend) {
    this.calls.push({ route: "alfredSend", body: send });
    const { phase, question } = this.state;
    if (send.request === undefined) return this.#start(send.text, {});
    this.#current(send.request, ["asking", "drafted", "failed"]);
    if (phase === "failed") {
      const { revises, messages } = this.state;
      if (revises) await this.#sentBack(revises);
      return this.#start(send.text, { revises, messages });
    }
    if (phase === "asking" && send.question !== question?.id) {
      throw new Refused(409, "that question isn't open any more");
    }
    return this.#hear(send.text, send.ticked);
  }

  async alfredRevise({ text, ...revises }: AlfredRevise) {
    this.calls.push({ route: "alfredRevise", body: { text, ...revises } });
    await this.#sentBack(revises);
    return this.#start(text, { revises });
  }

  async alfredFile({ request, version }: AlfredFile) {
    this.calls.push({ route: "alfredFile", body: { request, version } });
    this.#current(request, ["drafted", "filing", "filed"]);
    if (version !== this.state.version) throw new Refused(409, "the drafts changed");
    if (this.state.phase !== "drafted") return this.state;
    return this.#set({ phase: "filing", error: null });
  }

  async alfredCancel({ request, changing }: AlfredCancel) {
    this.calls.push({ route: "alfredCancel", body: { request, ...(changing && { changing }) } });
    this.#current(request, ["thinking", "asking", "drafted", "failed"]);
    const { phase, drafts, messages } = this.state;
    // While he changes drafts, only the change is dropped, and a new request makes the next.
    if (phase === "thinking" && drafts.length) {
      this.#made += 1;
      const request = `r${this.#made}`;
      return this.#set({ phase: "drafted", request, messages: messages.slice(0, -1) });
    }
    if (changing) return this.state;
    return this.#set({ phase: "cancelled", question: null, error: null });
  }

  async dictate() {
    this.calls.push({ route: "dictate" });
    return this.dictation;
  }

  /** The bodies of the calls to one route. */
  sent(route: string): (object | undefined)[] {
    return this.calls.filter((one) => one.route === route).map((one) => one.body);
  }

  /** Lets him finish what he is at: his next reply, or the filing. */
  async step(): Promise<void> {
    if (this.state.phase === "filing") return this.#fileAll();
    const reply = this.state.phase === "thinking" && this.replies.shift();
    if (!reply) return;
    this.#made += 1;
    if ("fail" in reply) this.#set({ phase: "failed", error: reply.fail });
    else if ("drafts" in reply) {
      const { drafts } = reply;
      this.#set({ phase: "drafted", drafts, version: `v${this.#made}`, filed: [] });
    } else {
      const { ask, choices = [], ...more } = reply;
      this.#ask({ id: `q${this.#made}`, text: ask, choices, ...more });
    }
  }

  #set(change: Partial<AlfredState>): AlfredState {
    this.state = { ...this.state, ...change };
    return this.state;
  }

  /** Refuses a ticket that isn't waiting for the user's change, in the engine's words. */
  async #sentBack(ticket: TicketKey): Promise<void> {
    const state = await this.stateOf(ticket);
    if (!state) throw new Refused(404, `no ticket #${ticket.number}`);
    if (state === "needs_user") return;
    const why = `ticket #${ticket.number} is ${state}; only one sent back can be changed`;
    throw new Refused(409, why);
  }

  #start(text: string, more: Partial<AlfredState>): AlfredState {
    if (ACTIVE.includes(this.state.phase)) throw new Refused(409, "Alfred is on a request");
    this.#made += 1;
    const { public_repo } = this.state;
    this.state = { ...IDLE, public_repo, request: `r${this.#made}`, ...more };
    return this.#hear(text);
  }

  #hear(text: string, ticked?: string[]): AlfredState {
    const messages = this.#said("user", text, ticked && { ticked });
    return this.#set({ phase: "thinking", question: null, messages });
  }

  #ask(question: AlfredQuestion) {
    this.#set({ phase: "asking", question, messages: this.#said("alfred", question.text) });
  }

  #said(from: "user" | "alfred", text: string, more: { ticked?: string[] } = {}) {
    return [...this.state.messages, { from, text, at: "2026-12-22T12:00:00Z", ...more }];
  }

  #current(request: string, phases: string[]) {
    if (request !== this.state.request) throw new Refused(409, "that isn't the current request");
    if (!phases.includes(this.state.phase)) throw new Refused(409, `he is ${this.state.phase}`);
  }

  async #fileAll(): Promise<void> {
    for (const one of this.state.drafts.slice(this.state.filed.length)) {
      if (this.refuse.delete(one.title)) {
        this.#set({ phase: "drafted", error: `GitHub refused "${one.title}"` });
        return;
      }
      this.#set({ filed: [...this.state.filed, await this.write(one)] });
    }
    this.#set({ phase: "filed" });
  }
}

type Write = "alfredSend" | "alfredRevise" | "alfredFile" | "alfredCancel";
const WRITES: Record<string, Write> = {
  [ROUTES.alfredSend]: "alfredSend",
  [ROUTES.alfredRevise]: "alfredRevise",
  [ROUTES.alfredFile]: "alfredFile",
  [ROUTES.alfredCancel]: "alfredCancel",
};

const ENGINE = join(import.meta.dirname, "..", "dist", "engine", "src", "main.js");

/** Long enough for a test to see him at work. */
const STEP_MS = 400;

/**
 * An engine with this Alfred: his routes answered here, everything else passed to the real engine
 * at `engineUrl`. The app takes it for the real one, whose health it passes on.
 */
async function serveAlfred(alfred: FakeAlfred, engineUrl: string, port: number) {
  const server: Server = createServer((req, res) => {
    const answered = req.url?.startsWith("/alfred")
      ? answer(alfred, req, res)
      : forward(engineUrl, req, res);
    answered.catch((error: unknown) => {
      const refused = error instanceof Refused ? error : new Refused(502, String(error));
      json(res, refused.status, { error: refused.why });
    });
  });
  await new Promise<void>((done) => server.listen(port, "127.0.0.1", done));
  return server;
}

const json = (res: ServerResponse, status: number, body: object) =>
  res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));

async function text(req: IncomingMessage): Promise<string> {
  const parts: Buffer[] = [];
  for await (const part of req) parts.push(part as Buffer);
  return Buffer.concat(parts).toString("utf8");
}

async function answer(alfred: FakeAlfred, req: IncomingMessage, res: ServerResponse) {
  const write = WRITES[req.url ?? ""];
  if (!write) return json(res, 200, await alfred.alfred());
  const state = await alfred[write](JSON.parse(await text(req)));
  void setTimeout(STEP_MS).then(() => alfred.step());
  return json(res, 200, state);
}

async function forward(engineUrl: string, req: IncomingMessage, res: ServerResponse) {
  const body = req.method === "GET" ? null : await text(req);
  const headers = { "content-type": req.headers["content-type"] ?? "application/json" };
  const got = await fetch(`${engineUrl}${req.url}`, { method: req.method ?? "GET", headers, body });
  res.writeHead(got.status, { "content-type": "application/json" }).end(await got.text());
}

/**
 * What the app needs to talk to this Alfred, in a temp world: a real engine on a fake GitHub that
 * holds `issues`, synced and routed, with him in front of it at `port`. What he files or changes
 * lands on that GitHub, as the engine's `file-drafts.sh` would put it there. `entry` is the engine
 * to run: the app takes only one of its own build.
 */
export async function alfredWorld(issues: RunIssue[], settings = "", entry = ENGINE) {
  const world = await runWorld();
  const repo = await readRepo(REGISTRY);
  const worldFile = join(world.dir, "world.json");
  await fakeRunGhBin(world.bin, worldFile, world.prsFile, repo);
  await writeWorld(worldFile, ...issues);
  const enginePort = await freePort();
  const env = engineEnv(world, enginePort);
  await writeFile(join(world.dir, "settings"), settings);
  const engine = spawn(process.execPath, [entry], { env, stdio: "ignore" });
  const engineUrl = `http://127.0.0.1:${enginePort}`;
  const post = (route: string, body: object) =>
    fetch(`${engineUrl}${route}`, {
      ...{ method: "POST", headers: { "content-type": "application/json" } },
      body: JSON.stringify(body),
    });
  while (!(await engineHealth(enginePort))) {
    if (engine.exitCode !== null) throw new Error(`the engine ended with ${engine.exitCode}`);
    await setTimeout(50);
  }
  await post(ROUTES.conductorSync, {});
  await post(ROUTES.conductorRoute, {});

  const alfred = new FakeAlfred();
  alfred.write = async ({ title, body, number }) => {
    const known = issues.find((one) => one.number === number);
    const written = known?.number ?? Math.max(0, ...issues.map((one) => one.number)) + 1;
    if (known) Object.assign(known, { title, body });
    else issues.push({ ...issue(written, DOCS_TICKET, { title }), body });
    await writeWorld(worldFile, ...issues);
    if (known) await post(ROUTES.conductorRequeue, { repo, number });
    return written;
  };
  alfred.stateOf = async ({ number }) => {
    const board = (await (await fetch(`${engineUrl}${ROUTES.conductorBoard}`)).json()) as Board;
    return board.tickets.find((one) => one.number === number)?.state;
  };
  const port = await freePort();
  const front = await serveAlfred(alfred, engineUrl, port);
  return {
    ...{ alfred, repo, port, issues },
    env: { ...env, ISTACK_ENGINE_PORT: String(port) },
    async close() {
      engine.kill();
      front.closeAllConnections();
      await new Promise((done) => front.close(done));
    },
  };
}
