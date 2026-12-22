// A fake Alfred for the window: his routes' contract (engine/src/api.ts) over replies a test plans,
// with no claude and no gh. Unit tests hand it to the window as its bridge and call `step` to let
// him finish; e2e tests put it in front of a real engine (`serveAlfred`), where he steps by himself.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AlfredBridge } from "../app/src/window/alfred.ts";
import type {
  AlfredCancel,
  AlfredDraft,
  AlfredFile,
  AlfredQuestion,
  AlfredRevise,
  AlfredSend,
  AlfredState,
} from "../engine/src/api.ts";

/** What he comes back with after thinking. */
export type Reply =
  { ask: string; choices?: string[] } | { drafts: AlfredDraft[] } | { fail: string };

export function draft(title: string, more: Partial<AlfredDraft> = {}): AlfredDraft {
  return {
    ...{ title, goal: `${title}, so it helps.`, reasoning: "People asked for it.", number: null },
    done: [{ id: "C1", text: `${title} works`, check: "unit test" }],
    ...{ body: `### Goal\n${title}`, ...more },
  };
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
    this.#current(send.request, ["asking", "drafted"]);
    if (phase === "asking" && send.question !== question?.id) {
      throw new Refused(409, "that question isn't open any more");
    }
    return this.#hear(send.text);
  }

  async alfredRevise({ text, ...revises }: AlfredRevise) {
    this.calls.push({ route: "alfredRevise", body: { text, ...revises } });
    return this.#start(text, { revises });
  }

  async alfredFile({ request, version }: AlfredFile) {
    this.calls.push({ route: "alfredFile", body: { request, version } });
    this.#current(request, ["drafted", "filing", "filed"]);
    if (version !== this.state.version) throw new Refused(409, "the drafts changed");
    if (this.state.phase !== "drafted") return this.state;
    return this.#set({ phase: "filing", error: null });
  }

  async alfredCancel({ request }: AlfredCancel) {
    this.calls.push({ route: "alfredCancel", body: { request } });
    this.#current(request, ["thinking", "asking", "drafted"]);
    return this.#set({ phase: "cancelled", question: null });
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
    } else this.#ask({ id: `q${this.#made}`, text: reply.ask, choices: reply.choices ?? [] });
  }

  #set(change: Partial<AlfredState>): AlfredState {
    this.state = { ...this.state, ...change };
    return this.state;
  }

  #start(text: string, more: Partial<AlfredState>): AlfredState {
    if (ACTIVE.includes(this.state.phase)) throw new Refused(409, "Alfred is on a request");
    this.#made += 1;
    const { public_repo } = this.state;
    this.state = { ...IDLE, public_repo, request: `r${this.#made}`, ...more };
    return this.#hear(text);
  }

  #hear(text: string): AlfredState {
    return this.#set({ phase: "thinking", question: null, messages: this.#said("user", text) });
  }

  #ask(question: AlfredQuestion) {
    this.#set({ phase: "asking", question, messages: this.#said("alfred", question.text) });
  }

  #said(from: "user" | "alfred", text: string) {
    return [...this.state.messages, { from, text, at: "2026-12-22T12:00:00Z" }];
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
  "/alfred/send": "alfredSend",
  "/alfred/revise": "alfredRevise",
  "/alfred/file": "alfredFile",
  "/alfred/cancel": "alfredCancel",
};

/** Long enough for a test to see him at work. */
const STEP_MS = 400;

/**
 * An engine with this Alfred: his routes answered here, everything else passed to the real engine
 * at `engineUrl`. The app takes it for the real one, whose health it passes on.
 */
export async function serveAlfred(alfred: FakeAlfred, engineUrl: string, port: number) {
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
  setTimeout(() => alfred.step(), STEP_MS);
  return json(res, 200, state);
}

async function forward(engineUrl: string, req: IncomingMessage, res: ServerResponse) {
  const body = req.method === "GET" ? null : await text(req);
  const headers = { "content-type": req.headers["content-type"] ?? "application/json" };
  const got = await fetch(`${engineUrl}${req.url}`, { method: req.method ?? "GET", headers, body });
  res.writeHead(got.status, { "content-type": "application/json" }).end(await got.text());
}
