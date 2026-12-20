import { once } from "node:events";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import {
  type AgentSwitches,
  EFFORTS,
  type Effort,
  type EffortSetting,
  ENGINE_NAME,
  type Health,
  REPORT_WINDOWS,
  type ReportWindow,
  ROUTES,
  type RoutedTicket,
  type Runs,
  type RunView,
  type Settings,
  type TicketKey,
} from "./api.ts";
import {
  approvalQueue,
  approve,
  changeEffort,
  reassign,
  sendBack,
  unapprove,
} from "./conductor/approval.ts";
import { claimRun, type FixedPr, type RunPlaces } from "./conductor/dispatch.ts";
import { evidence } from "./conductor/reviews.ts";
import { requeue, routeTickets, routingInput } from "./conductor/route.ts";
import type { Runner } from "./conductor/run.ts";
import {
  bodyFacts,
  openStore,
  type PendingFix,
  Refusal,
  type TicketStore,
} from "./conductor/store.ts";
import { fetchIssue, syncTickets } from "./conductor/sync.ts";
import { reviewAgain, reviewsState, reviewView } from "./conductor/verdict.ts";
import { forRepo, type Gh } from "./gh.ts";
import { readLedger } from "./ledger/ledger.ts";
import { buildReport } from "./ledger/report.ts";
import { tail } from "./lines.ts";
import { readRegistry, readRunLimits } from "./registry.ts";
import { readCi, viewPr } from "./review/gather.ts";
import {
  readAgentChoices,
  readEffort,
  readVoice,
  writeAgent,
  writeEffort,
  writeVoice,
} from "./settings.ts";

export interface EngineOptions {
  port: number;
  settingsFile: string;
  /** The attempt ledger the report reads; see ledgerPath. */
  ledgerFile: string;
  /** The agent registry, `.istack/agents.yaml`; see registryPath. */
  registryFile: string;
  /** The conductor's ticket store; see storePath. Opened per request, never at startup. */
  ticketsFile: string;
  /** How the conductor reaches GitHub. */
  gh: Gh;
  /** The GitHub repo the conductor works on, `owner/name`; see readRepo. */
  repo: string;
  /** Reported on /health; see buildId in api.ts. */
  build: string;
  /** What runs workers; without it, dispatch answers 503. */
  dispatch?: { runner: Runner; places: RunPlaces };
}

type Handler = (
  req: IncomingMessage,
  res: ServerResponse,
  options: EngineOptions,
  url: URL,
) => Promise<void>;

const HOST = "127.0.0.1";
const LOCAL_NAMES = new Set([HOST, "localhost"]);
const AGENT_PATH = `${ROUTES.agents}/`;

export function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

// Only this machine's own names: a web page that rebinds its domain to 127.0.0.1 is refused.
export function isLocalHost(req: IncomingMessage): boolean {
  const name = (req.headers.host ?? "").replace(/:\d+$/, "");
  return LOCAL_NAMES.has(name);
}

/** The JSON object a write sends (null counts as {}), or undefined once an error has been sent. */
export async function readJson(req: IncomingMessage, res: ServerResponse) {
  // Browsers can't send application/json cross-origin without a CORS preflight, which we never grant.
  if (!req.headers["content-type"]?.startsWith("application/json")) {
    return send(res, 415, { error: "expected application/json" });
  }
  let body = "";
  for await (const chunk of req) body += chunk;
  let parsed: unknown;
  try {
    parsed = JSON.parse(body) ?? {};
  } catch {
    return send(res, 400, { error: "body is not JSON" });
  }
  // A bare 0, false or string would read as "no body" to the handlers, which then never answer.
  if (typeof parsed !== "object" || Array.isArray(parsed)) {
    return send(res, 400, { error: "body must be a JSON object" });
  }
  return parsed as Record<string, unknown>;
}

async function agentSwitches(options: EngineOptions): Promise<AgentSwitches> {
  const choices = await readAgentChoices(options.settingsFile);
  const agents = (await readRegistry(options.registryFile)).map(({ name, enabled }) => ({
    name,
    enabled: choices[name] ?? enabled,
  }));
  return { agents };
}

async function putVoice(
  req: IncomingMessage,
  res: ServerResponse,
  { settingsFile }: EngineOptions,
) {
  const body = await readJson(req, res);
  if (!body) return;
  if (body.voice !== "on" && body.voice !== "off") {
    return send(res, 400, { error: 'voice must be "on" or "off"' });
  }
  await writeVoice(settingsFile, body.voice);
  send(res, 200, { voice: await readVoice(settingsFile) } satisfies Settings);
}

async function putEffort(
  req: IncomingMessage,
  res: ServerResponse,
  { settingsFile }: EngineOptions,
) {
  const body = await readJson(req, res);
  if (!body) return;
  if (!EFFORTS.includes(body.effort as Effort)) {
    return send(res, 400, { error: `effort must be ${EFFORTS.join(", ")}; never higher` });
  }
  await writeEffort(settingsFile, body.effort as Effort);
  send(res, 200, { effort: await readEffort(settingsFile) } satisfies EffortSetting);
}

async function putAgent(
  req: IncomingMessage,
  res: ServerResponse,
  options: EngineOptions,
  url: URL,
) {
  const name = decodeURIComponent(url.pathname.slice(AGENT_PATH.length));
  const known = (await readRegistry(options.registryFile)).some((agent) => agent.name === name);
  if (!known) return send(res, 404, { error: `no agent "${name}" in .istack/agents.yaml` });
  const body = await readJson(req, res);
  if (!body) return;
  if (typeof body.enabled !== "boolean") {
    return send(res, 400, { error: "enabled must be true or false" });
  }
  await writeAgent(options.settingsFile, name, body.enabled);
  send(res, 200, await agentSwitches(options));
}

async function getReport(
  _req: IncomingMessage,
  res: ServerResponse,
  options: EngineOptions,
  url: URL,
) {
  const window = url.searchParams.get("window") as ReportWindow;
  if (!REPORT_WINDOWS.includes(window)) {
    return send(res, 400, { error: `window must be ${REPORT_WINDOWS.join(", ")}` });
  }
  // A malformed ledger throws, naming the line; route() answers 500 with that message.
  send(res, 200, buildReport(await readLedger(options.ledgerFile), window, new Date()));
}

/** Runs `work` on the ticket store, opened for this request only. */
async function withStore(file: string, work: (store: TicketStore) => Promise<void>) {
  const store = openStore(file);
  try {
    await work(store);
  } finally {
    store.close();
  }
}

/** The routing input, with the agents this engine's runner has adapters for. */
const routing = (options: EngineOptions) =>
  routingInput(options.registryFile, options.settingsFile, options.dispatch?.runner.agents);

async function postSync(req: IncomingMessage, res: ServerResponse, options: EngineOptions) {
  if (!(await readJson(req, res))) return;
  await withStore(options.ticketsFile, async (store) => {
    send(res, 200, await syncTickets(store, options.gh, options.repo, new Date()));
  });
}

async function postRoute(req: IncomingMessage, res: ServerResponse, options: EngineOptions) {
  if (!(await readJson(req, res))) return;
  const input = await routing(options);
  await withStore(options.ticketsFile, async (store) => {
    send(res, 200, routeTickets(store, options.repo, input, new Date()));
  });
}

async function getQueue(_req: IncomingMessage, res: ServerResponse, options: EngineOptions) {
  const input = await routing(options);
  await withStore(options.ticketsFile, async (store) => {
    send(res, 200, approvalQueue(store, options.repo, input));
  });
}

type Decide = (
  store: TicketStore,
  key: TicketKey,
  body: Record<string, unknown>,
  options: EngineOptions,
) => Promise<unknown>;

/** The ticket a decision names, or why it can't be one of the engine's repo's tickets. */
function ticketKey({ repo, number }: Record<string, unknown>, engineRepo: string) {
  if (typeof repo !== "string" || !Number.isInteger(number)) {
    return "repo must be owner/name and number an issue number";
  }
  if (repo !== engineRepo) return `this engine works on ${engineRepo}, not ${repo}`;
  return { repo, number } as TicketKey;
}

/**
 * A POST that decides one ticket, named by `{repo, number}` in its body (the engine's repo only):
 * answers the ticket as the decision left it, or the `Refusal`'s status and message.
 */
function decision(decide: Decide): Handler {
  return async (req, res, options) => {
    const body = await readJson(req, res);
    if (!body) return;
    const key = ticketKey(body, options.repo);
    if (typeof key === "string") return send(res, 400, { error: key });
    try {
      await withStore(options.ticketsFile, async (store) => {
        send(res, 200, await decide(store, key, body, options));
      });
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      send(res, error.status, { error: error.message });
    }
  };
}

const postApprove = decision(async (store, key, { version }, options) => {
  if (typeof version !== "string") {
    throw new Refusal(400, "version must be the route version the queue showed");
  }
  const input = await routing(options);
  return approve(store, key, version, input, new Date());
});

const postReassign = decision(async (store, key, { agent, model = "default" }, options) => {
  if (typeof agent !== "string" || typeof model !== "string") {
    throw new Refusal(400, "agent and model must be names from .istack/agents.yaml");
  }
  const input = await routing(options);
  return reassign(store, key, { agent, model }, input);
});

const postEffort = decision(async (store, key, { effort }) => {
  if (!EFFORTS.includes(effort as Effort)) {
    throw new Refusal(400, `effort must be ${EFFORTS.join(", ")}; never higher`);
  }
  return changeEffort(store, key, effort as Effort);
});

/** The PR a fix would run on, as GitHub has it now. */
async function fixedPr(gh: Gh, repo: string, { pr, head, review }: PendingFix): Promise<FixedPr> {
  const view = await viewPr(gh, repo, pr);
  const ciPassed = review.adapter === "ci" && (await readCi(gh, repo, head)).state === "green";
  return { ...view, ciPassed };
}

/** The user's Review again on a ticket sent to them, while its PR is open. */
const postReviewAgain = decision(async (store, key, _body, options) => {
  const { state, why } = await reviewsState(store, key.repo, options.registryFile);
  if (state === "off") {
    const fix = why ?? "set enabled: true under review: in .istack/agents.yaml first";
    throw new Refusal(409, `automatic reviews are off: ${fix}`);
  }
  const attempts = store.attempts(key.repo, key.number);
  const number = attempts.findLast((one) => one.pr !== null)?.pr;
  const view = number ? await viewPr(options.gh, key.repo, number) : null;
  return reviewAgain(store, key, view, new Date());
});

/** The user's Resume reviews: the next poll tries the reviewer again. */
async function postResumeReviews(
  req: IncomingMessage,
  res: ServerResponse,
  options: EngineOptions,
) {
  if (!(await readJson(req, res))) return;
  await withStore(options.ticketsFile, async (store) => {
    store.resumeReviews(options.repo);
    send(res, 200, await reviewsState(store, options.repo, options.registryFile));
  });
}

/** Where a ticket that couldn't start a run went, in words. */
const WENT = {
  needs_user: "went to you",
  awaiting_approval: "went back for approval",
  in_review: "went back to review",
};

/**
 * Starts a worker on an approved ticket: refreshes its issue from GitHub, claims the run (one
 * transaction), then starts it, answering the attempt once claude is running.
 */
const postDispatch = decision(async (store, key, _body, options) => {
  if (!options.dispatch) {
    throw new Refusal(503, "this engine doesn't run workers");
  }
  const { runner, places } = options.dispatch;
  if (!runner.deps.sandbox) {
    throw new Refusal(
      503,
      "workers run only in Claude Code's sandbox, and this engine has it off (ISTACK_WORKER_SANDBOX=0)",
    );
  }
  if (!store.ticket(key.repo, key.number))
    throw new Refusal(404, `no ticket ${key.repo}#${key.number}`);
  const issue = await fetchIssue(forRepo(options.gh, key.repo), key.repo, key.number);
  const now = new Date();
  store.upsert(issue.facts, now);
  store.setBody(key.repo, key.number, issue.body);
  const [input, limits, owner, login] = await Promise.all([
    routing(options),
    readRunLimits(options.registryFile),
    runner.owner(),
    runner.login(),
  ]);
  const trusted = [key.repo.split("/")[0] as string, ...(login ? [login] : [])];
  const bodyHash = bodyFacts(issue.body).hash;
  // A fix runs on its PR's branch: only while GitHub has the PR open at the commit reviewed.
  const fix = store.pendingFix(key.repo, key.number);
  const pr = fix && (await fixedPr(options.gh, key.repo, fix));
  const run = { input, limits, places, owner, author: issue.author, trusted, bodyHash, pr };
  const claim = claimRun(store, key, run, now);
  if ("back" in claim) {
    throw new Refusal(409, `ticket ${key.repo}#${key.number} ${WENT[claim.to]}: ${claim.back}`);
  }
  const ticket = store.routedTicket(key.repo, key.number) as RoutedTicket;
  await runner.start(claim.attempt, ticket, issue.body ?? "");
  return store.attempts(key.repo, key.number).at(-1);
});

/** A running or in-review ticket as the app shows it; none for one with no attempt. */
async function runView(store: TicketStore, ticket: RoutedTicket): Promise<RunView[]> {
  const { repo, number, state } = ticket;
  const attempt = store.attempts(repo, number).at(-1);
  if (!attempt) return [];
  const log_tail = await tail(attempt.log);
  if (state !== "in_review")
    return [{ ...ticket, attempt, log_tail, review: null, review_wait: null }];
  const review = reviewView(store, ticket);
  return [{ ...ticket, attempt, log_tail, review, review_wait: store.reviewWait(repo, number) }];
}

async function getRuns(_req: IncomingMessage, res: ServerResponse, options: EngineOptions) {
  await withStore(options.ticketsFile, async (store) => {
    const shown = store
      .routedTickets()
      .filter((t) => t.repo === options.repo && (t.state === "running" || t.state === "in_review"));
    const views = (await Promise.all(shown.map((ticket) => runView(store, ticket)))).flat();
    const inState = (state: string) => views.filter((view) => view.state === state);
    const runs: Runs = {
      repo: options.repo,
      running: inState("running"),
      in_review: inState("in_review"),
      reviews: await reviewsState(store, options.repo, options.registryFile),
    };
    send(res, 200, runs);
  });
}

/**
 * The done check on `{pr}`, a PR of the engine's repo (evidence).
 * A POST with a JSON body, never a GET: it runs gh with the user's login, and a web page can send
 * a GET (an <img>) but not a JSON body (readJson) to 127.0.0.1.
 */
async function postEvidence(req: IncomingMessage, res: ServerResponse, options: EngineOptions) {
  const body = await readJson(req, res);
  if (!body) return;
  const { pr } = body;
  if (typeof pr !== "number" || !Number.isSafeInteger(pr) || pr <= 0)
    return send(res, 400, { error: "pr must be a PR number" });
  await withStore(options.ticketsFile, async (store) => {
    send(res, 200, await evidence(store, options.gh, options.repo, pr));
  });
}

const HANDLERS: Record<string, Handler> = {
  [`GET ${ROUTES.health}`]: async (_req, res, options) => {
    send(res, 200, { name: ENGINE_NAME, pid: process.pid, build: options.build } satisfies Health);
  },
  [`GET ${ROUTES.settings}`]: async (_req, res, { settingsFile }) => {
    send(res, 200, { voice: await readVoice(settingsFile) } satisfies Settings);
  },
  [`PUT ${ROUTES.settings}`]: putVoice,
  [`GET ${ROUTES.agents}`]: async (_req, res, options) =>
    send(res, 200, await agentSwitches(options)),
  [`PUT ${AGENT_PATH}`]: putAgent,
  [`GET ${ROUTES.effort}`]: async (_req, res, { settingsFile }) => {
    send(res, 200, { effort: await readEffort(settingsFile) } satisfies EffortSetting);
  },
  [`PUT ${ROUTES.effort}`]: putEffort,
  [`GET ${ROUTES.ledgerReport}`]: getReport,
  [`POST ${ROUTES.conductorSync}`]: postSync,
  [`POST ${ROUTES.conductorRoute}`]: postRoute,
  [`POST ${ROUTES.conductorRequeue}`]: decision(async (store, { repo, number }) =>
    requeue(store, repo, number, new Date()),
  ),
  [`GET ${ROUTES.conductorQueue}`]: getQueue,
  [`POST ${ROUTES.conductorApprove}`]: postApprove,
  [`POST ${ROUTES.conductorUnapprove}`]: decision(async (store, key) =>
    unapprove(store, key, new Date()),
  ),
  [`POST ${ROUTES.conductorReassign}`]: postReassign,
  [`POST ${ROUTES.conductorEffort}`]: postEffort,
  [`POST ${ROUTES.conductorSendBack}`]: decision(async (store, key) =>
    sendBack(store, key, new Date()),
  ),
  [`POST ${ROUTES.conductorDispatch}`]: postDispatch,
  [`POST ${ROUTES.conductorReviewAgain}`]: postReviewAgain,
  [`POST ${ROUTES.conductorResumeReviews}`]: postResumeReviews,
  [`GET ${ROUTES.conductorRuns}`]: getRuns,
  [`POST ${ROUTES.evidence}`]: postEvidence,
};

async function route(req: IncomingMessage, res: ServerResponse, options: EngineOptions) {
  if (!isLocalHost(req)) return send(res, 403, { error: "forbidden host" });
  const url = new URL(req.url ?? "/", `http://${HOST}`);
  // `PUT /settings/agents/<name>` is filed under its prefix; every other route is exact.
  const path = url.pathname.startsWith(AGENT_PATH) ? AGENT_PATH : url.pathname;
  const handler = HANDLERS[`${req.method} ${path}`];
  if (!handler) return send(res, 404, { error: "not found" });
  await handler(req, res, options, url);
}

/** Starts the engine on 127.0.0.1 only; resolves once it is listening. */
export async function startEngine(options: EngineOptions): Promise<Server> {
  const server = createServer((req, res) => {
    route(req, res, options).catch((error: Error) => send(res, 500, { error: error.message }));
  });
  server.listen(options.port, HOST);
  await once(server, "listening");
  return server;
}
