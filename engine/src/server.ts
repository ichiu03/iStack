import { once } from "node:events";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { type Alfred, IDLE } from "./alfred/alfred.ts";
import { wordsOf } from "./alfred/words.ts";
import {
  type AgentDrafts,
  type AgentSwitches,
  type AlfredState,
  type AutopilotView,
  type Board,
  CATCH_UP_REASONS,
  type CatchUpAnswer,
  type CloudSetting,
  EFFORTS,
  type Effort,
  ENGINE_NAME,
  type Health,
  type HeardAnswer,
  LOOKS,
  type LookSetting,
  type NamesSetting,
  type OutsideSetting,
  type QuestionAnswer,
  REPORT_WINDOWS,
  type ReportWindow,
  type Results,
  ROLES,
  ROUTES,
  type RoughView,
  type Runs,
  type Settings,
  type TasteAnswer,
  type TastePick,
  type TicketKey,
  type Voice,
} from "./api.ts";
import { answerCall, readCalls } from "./calls/calls.ts";
import {
  approvalQueue,
  approve,
  changeEffort,
  changePlan,
  prOf,
  reassign,
  sendBack,
  stopTicket,
  unapprove,
  undoSendBack,
} from "./conductor/approval.ts";
import { approvals } from "./conductor/approvals.ts";
import { autopilotView, stillGoes, turnOff, turnOn } from "./conductor/autopilot.ts";
import type { AutopilotWatch } from "./conductor/autopilot-watch.ts";
import { readWords } from "./conductor/autopilot-words.ts";
import { runView } from "./conductor/board.ts";
import { notStarted, readHeard, startHeard, stopHeard, untilStop } from "./conductor/call-yes.ts";
import { type CatchUpSource, catchUp, lastCatchUp } from "./conductor/catch-up.ts";
import { dateOf } from "./conductor/day-spend.ts";
import { runDecisions } from "./conductor/decision-log.ts";
import { dailyLimitSetting, limitTrouble } from "./conductor/dispatch.ts";
import { readHistory } from "./conductor/history.ts";
import { canRun, launch, type Workers } from "./conductor/launch.ts";
import { cleanLeftovers, findLeftovers } from "./conductor/leftovers.ts";
import { liveReads } from "./conductor/live-reads.ts";
import { autoMergeSetting } from "./conductor/merges.ts";
import { askAgain, goWithout, outsiderOf } from "./conductor/outside-review.ts";
import { readPage } from "./conductor/page.ts";
import { plantedSetting } from "./conductor/planted.ts";
import { noteHead } from "./conductor/pr-waits.ts";
import { allOpen, answerQuestion } from "./conductor/questions.ts";
import { noteLooked } from "./conductor/review-minutes.ts";
import { evidenceShown, settlePr } from "./conductor/reviews.ts";
import { refreshWaiting, requeue, routeTickets, routingInput } from "./conductor/route.ts";
import { inStore, openStore, Refusal, type TicketStore } from "./conductor/store.ts";
import { checksOff, heldByChecks } from "./conductor/switched-off.ts";
import { syncTicket, syncTickets } from "./conductor/sync.ts";
import { draftedTaste, pickTaste } from "./conductor/taste.ts";
import { heldAs, mainView } from "./conductor/undo-words.ts";
import { reviewAgain, reviewsState } from "./conductor/verdict.ts";
import { ADAPTERS } from "./conductor/workers.ts";
import type { Gh } from "./gh.ts";
import { errorWords, inWords } from "./gh-words.ts";
import { type LedgerLine, readLedger } from "./ledger/ledger.ts";
import { buildReport, results } from "./ledger/report.ts";
import { cleanNames, faultOf } from "./names.ts";
import type { Problems } from "./problems/problems.ts";
import { NO_LOOK, noteLook, pstackHome, pstackView } from "./pstack/in-use.ts";
import { readRegistry, readRepo } from "./registry.ts";
import { type Holds, sameRepo } from "./repos.ts";
import { viewPr } from "./review/gather.ts";
import { outsiderNamed } from "./review/outside-login.ts";
import { rolesSetting } from "./roles.ts";
import type { RoughSays } from "./rough/asked.ts";
import { heardIn } from "./rough/on-ticket.ts";
import type { Rough } from "./rough/rough.ts";
import {
  limitIn,
  NOT_A_LIMIT,
  readAgentChoices,
  readCloud,
  readLook,
  readNames,
  readOutsideReviewer,
  readVoice,
  whileNothingStarts,
  writeAgent,
  writeAutoMerge,
  writeCloud,
  writeDailyLimit,
  writeLimitOfDay,
  writeLook,
  writeNames,
  writeOutsideReviewer,
  writePlanted,
  writeRole,
  writeVoice,
} from "./settings.ts";
import { finishedPage } from "./try/finished.ts";
import { COMMIT } from "./try/pull.ts";
import type { Tries } from "./try/runner.ts";
import { everyRepo, forNamed, isAnother, type Others, reposView } from "./which-repo.ts";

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
  /** iStack's own GitHub repo, `owner/name`, see readRepo; or the one a request is about (which-repo.ts). */
  repo: string;
  /** iStack's own when `repo` is another; else left out. */
  own?: string;
  /** The other repos this engine works on. */
  others?: Others;
  /** What keeps a run from starting on `repo`; nothing when left out. */
  holds?: Holds | undefined;
  /** Reported on /health; see buildId in api.ts. */
  build: string;
  /** What runs workers; without it, dispatch answers 503. */
  dispatch?: Workers;
  /** Alfred; without him, his writes answer 503. */
  alfred?: Alfred;
  /** The drafts of what agents reported; without them there are none, and their writes answer 503. */
  problems?: Problems;
  /** The rough versions Alfred makes; without them there are none, and their writes answer 503. */
  rough?: Rough;
  /** What opens a PR's version to try; without it, that answers 503. */
  tries?: Tries | undefined;
  /** What keeps the Mac awake for autopilot and ends it; without it autopilot can't be turned on. */
  autopilot?: AutopilotWatch;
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

/** The body of each write, read once: the repo it names is looked at before its handler has it. */
const bodies = new WeakMap<IncomingMessage, Promise<string>>();

function textOf(req: IncomingMessage): Promise<string> {
  const reading = async () => {
    req.setEncoding("utf8"); // a chunk may end in the middle of a character
    let body = "";
    for await (const chunk of req) body += chunk;
    return body;
  };
  const text = bodies.get(req) ?? reading();
  bodies.set(req, text);
  return text;
}

/** What a write's body names as its repo; undefined too for a body the handler is to refuse. */
async function repoIn(req: IncomingMessage): Promise<unknown> {
  if (req.method === "GET" || !req.headers["content-type"]?.startsWith("application/json")) return;
  const text = await textOf(req);
  try {
    return (JSON.parse(text) as { repo?: unknown } | null)?.repo;
  } catch {
    return undefined;
  }
}

/** The JSON object a write sends (null counts as {}), or undefined once an error has been sent. */
export async function readJson(req: IncomingMessage, res: ServerResponse) {
  // Browsers can't send application/json cross-origin without a CORS preflight, which we never grant.
  if (!req.headers["content-type"]?.startsWith("application/json")) {
    return send(res, 415, { error: "expected application/json" });
  }
  const body = await textOf(req);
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

/** A PUT of `{<key>: value}`, a setting that is one of `values`: saves it, then answers the GET. */
function putOneOf<T extends string>(
  key: string,
  values: readonly T[],
  write: (file: string, value: T, options: EngineOptions) => Promise<void>,
  read: Handler,
): Handler {
  return async (req, res, options, url) => {
    const body = await readJson(req, res);
    if (!body) return;
    const value = values.find((one) => one === body[key]);
    if (!value) return send(res, 400, { error: `${key} must be ${values.join(", ")}` });
    await write(options.settingsFile, value, options);
    await read(req, res, options, url);
  };
}

const getLook: Handler = async (_req, res, { settingsFile }) =>
  send(res, 200, { look: await readLook(settingsFile) } satisfies LookSetting);

const getNames: Handler = async (_req, res, { settingsFile }) =>
  send(res, 200, (await readNames(settingsFile)) satisfies NamesSetting);

const putNames: Handler = async (req, res, options, url) => {
  const body = await readJson(req, res);
  if (!body) return;
  const { names: typed } = body;
  if (!Array.isArray(typed) || !typed.every((name) => typeof name === "string")) {
    return send(res, 400, { error: "names must be a list of names" });
  }
  const names = cleanNames(typed);
  const fault = faultOf(names);
  if (fault) return send(res, 400, { error: fault });
  await writeNames(options.settingsFile, names);
  await getNames(req, res, options, url);
};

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

/** The ledger's results, with what became of the changes the user approved. */
async function withApprovals(
  lines: LedgerLine[],
  window: ReportWindow,
  now: Date,
  { ticketsFile, registryFile, repo, dispatch }: EngineOptions,
): Promise<Results> {
  const own = await readRepo(registryFile);
  const store = openStore(ticketsFile);
  try {
    const { isolation: places, env } = dispatch?.runner.deps ?? {};
    const history = async (since: Date) =>
      places && env ? readHistory({ places, env, repo }, since) : null;
    const all = await approvals({ store, repo, own, lines, history }, window, now);
    return { ...results(lines, window, now), ...(all && { approvals: all }) };
  } finally {
    store.close();
  }
}

/** A GET of what `read` makes of the ledger for its `?window=`. */
function ledgerView(read: typeof buildReport | typeof withApprovals): Handler {
  return async (_req, res, options, url) => {
    const window = url.searchParams.get("window") as ReportWindow;
    if (!REPORT_WINDOWS.includes(window)) {
      return send(res, 400, { error: `window must be ${REPORT_WINDOWS.join(", ")}` });
    }
    // A malformed ledger throws, naming the line; route() answers 500 with that message.
    send(
      res,
      200,
      await read(await readLedger(options.ledgerFile), window, clock(options), options),
    );
  };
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

/** The time, by the runner's clock when there is one: starts are due by it (starts.ts). */
const clock = ({ dispatch }: EngineOptions) => dispatch?.runner.now() ?? new Date();

async function postSync(req: IncomingMessage, res: ServerResponse, options: EngineOptions) {
  if (!(await readJson(req, res))) return;
  await withStore(options.ticketsFile, async (store) => {
    const synced = await syncTickets(store, inWords(options.gh), options.repo, new Date());
    liveReads(catchUpSource(options)).checked();
    send(res, 200, synced);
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

/** The daily limit, with what the agents this engine can run count toward it. */
const dailyLimit = (store: TicketStore, options: EngineOptions) =>
  dailyLimitSetting(store, options, options.dispatch?.runner.agents ?? ADAPTERS, clock(options));

async function viewAutopilot(store: TicketStore, options: EngineOptions): Promise<AutopilotView> {
  const { repo, autopilot } = options;
  const now = clock(options);
  const auto = await autoMergeSetting(store, repo, options, now);
  const goes = auto.auto_merge === "on" || store.autopilot(repo)?.merges === true;
  // Only while something merges are the checks looked at, so that this is still so.
  const checks = goes ? heldByChecks(checksOff(store, repo)) : null;
  const setting = { ...auto, held: heldAs(store, repo, auto, now) ?? checks };
  return autopilotView(store, repo, setting, (bed) => autopilot?.mac(bed) ?? null);
}

async function getBoard(_req: IncomingMessage, res: ServerResponse, options: EngineOptions) {
  const { ticketsFile, repo, tries } = options;
  await withStore(ticketsFile, async (store) => {
    const prices = options.dispatch?.runner.deps.prices;
    const [board, daily_limit, planted, pstack, auto, autopilot, wrong, login] = await Promise.all([
      readPage(catchUpSource(options)),
      dailyLimit(store, options).catch(() => undefined),
      plantedSetting(store, repo, options.settingsFile).catch(() => undefined),
      pstackView(ticketsFile).catch(() => undefined),
      autoMergeSetting(store, repo, options, clock(options)),
      viewAutopilot(store, options),
      limitTrouble({ ...options, ...(prices && { prices }) }),
      readOutsideReviewer(options.settingsFile).catch(() => undefined),
    ]);
    const on = auto.auto_merge === "on";
    // While something holds all merging nobody asks GitHub, so what was last found may no longer be so.
    const goes = on || store.autopilot(repo)?.merges === true;
    const checks_off = goes && auto.held === null && checksOff(store, repo);
    const more = {
      ...mainView(store, repo, clock(options), on),
      ...(checks_off && { checks_off }),
      ...(daily_limit && { daily_limit }),
      ...(wrong !== undefined && { limits_wrong: wrong }),
      autopilot,
      ...(login !== undefined && { outside: { login } }),
      ...(planted && { planted }),
      ...(pstack && { pstack }),
      ...(tries?.state && { trying: tries.state }),
    };
    send(res, 200, { ...board, ...more } satisfies Board);
  });
}

/** The decision logs of ticket `?number=` of the engine's repo. */
async function getDecisions(
  _req: IncomingMessage,
  res: ServerResponse,
  { ticketsFile, repo }: EngineOptions,
  url: URL,
) {
  const number = Number(url.searchParams.get("number"));
  if (!Number.isSafeInteger(number) || number <= 0) {
    return send(res, 400, { error: "number must be an issue number" });
  }
  await withStore(ticketsFile, async (store) => send(res, 200, runDecisions(store, repo, number)));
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
  if (!sameRepo(repo, engineRepo)) return `this engine works on ${engineRepo}, not ${repo}`;
  return { repo: engineRepo, number } as TicketKey;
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
    await orRefuse(res, () =>
      withStore(options.ticketsFile, async (store) => {
        send(res, 200, await decide(store, key, body, options));
      }),
    );
  };
}

/** How long GitHub may take to say how a ticket reads, before the user's press goes on without that. */
const READS_MS = 10_000;

/** Reads a ticket from GitHub into the store. */
const readNow = (store: TicketStore, key: TicketKey, options: EngineOptions, late: AbortSignal) =>
  syncTicket(
    store,
    (args) => options.gh(args, late),
    key,
    () => clock(options),
  );

/**
 * A press that has the pull request of a ticket that is the user's go on. That is their word on the ticket as it
 * reads now, so GitHub is asked first, which may know of an edit no sync has seen; the press counts all the same
 * when it can't say.
 */
const goingOn = (decide: Decide) =>
  decision(async (store, key, body, options) => {
    if (store.ticket(key.repo, key.number)?.state === "needs_user") {
      await readNow(store, key, options, AbortSignal.timeout(READS_MS)).catch(() => {});
    }
    return decide(store, key, body, options);
  });

/** Does `work`, answering a `Refusal`'s status and message. */
async function orRefuse(res: ServerResponse, work: () => Promise<void>): Promise<void> {
  try {
    await work();
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    send(res, error.status, { error: error.message });
  }
}

const postApprove = decision(async (store, key, { version, start = false }, options) => {
  if (typeof version !== "string") {
    throw new Refusal(400, "version must be the route version the queue showed");
  }
  if (typeof start !== "boolean") throw new Refusal(400, "start must be true or false");
  if (start) canRun(options.dispatch);
  const input = await routing(options);
  return approve(store, key, version, input, clock(options), start);
});

/** How often a ticket just filed is asked for: GitHub may not show it for a moment. */
const ASK_AGAIN_MS = 1_000;

async function readSoon(store: TicketStore, key: TicketKey, options: EngineOptions) {
  const late = AbortSignal.timeout(READS_MS);
  for (;;) {
    const read = await readNow(store, key, options, late).catch(() => null);
    if (read) return;
    await sleep(ASK_AGAIN_MS, null, { signal: late }).catch(() => {
      throw new Refusal(503, "iStack couldn't read it from GitHub");
    });
  }
}

/**
 * The user's yes on a call to the ticket just filed: Alfred's file-drafts.sh sends it. Who can reach this is as for
 * autopilot, below.
 */
const postHeard = decision(async (store, key, body, options) => {
  const heard = readHeard(body);
  const stopped = untilStop(store, key);
  try {
    const { runner } = canRun(options.dispatch);
    await readSoon(store, key, options);
    const input = await routing(options);
    routeTickets(store, key.repo, input, clock(options));
    const start = { input, runner, holds: options.holds, stopped };
    return { says: await startHeard(store, key, heard, start) } satisfies HeardAnswer;
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    return { says: notStarted(store, key, heard.draft, error.message) } satisfies HeardAnswer;
  }
});

/** "Stop" on the call: Alfred's stop.sh sends it. */
const postHeardStop = decision(async (store, key, _body, options) => {
  const says = await stopHeard(store, key, clock(options), () => stopNow(store, key, options));
  return { says } satisfies HeardAnswer;
});

/** What the user wants changed in a waiting plan: its agent plans again, once the undo time is up. */
const postPlanChange = decision(async (store, key, { version, text }, options) => {
  if (typeof version !== "string" || typeof text !== "string") {
    throw new Refusal(400, "version must be the queue's, and text what to change in the plan");
  }
  canRun(options.dispatch);
  return changePlan(store, key, { version, text }, await routing(options), clock(options));
});

/** The user's answer to a question about the product, which nothing but the store hears of. */
const postAnswer = decision(async (store, key, body, options) => {
  const { attempt, place, choice, text, decide } = body;
  if (![attempt, place].every(Number.isInteger)) {
    throw new Refusal(400, "attempt and place must name a question");
  }
  const given = [choice, text, decide].filter((one) => one !== undefined).length;
  const said: QuestionAnswer | null = Number.isInteger(choice)
    ? { choice: choice as number }
    : typeof text === "string"
      ? { text }
      : decide === true
        ? { decide }
        : null;
  if (!said || given !== 1) {
    throw new Refusal(400, "the answer must be one of choice, text or decide: true");
  }
  const which = { attempt, place } as { attempt: number; place: number };
  return answerQuestion(store, key, which, said, clock(options));
});

/**
 * The user's pick of another answer to a question of taste. GitHub says whether its PR is still open, as it
 * may have merged since the store last heard.
 */
const postTaste = decision(async (store, key, { attempt, place, choice }, options) => {
  if (![attempt, place, choice].every(Number.isInteger)) {
    throw new Refusal(400, "attempt and place must name a question, and choice one of its options");
  }
  const pick = { attempt, place, choice } as TastePick;
  const pr = prOf(store, key);
  const over = store.ticket(key.repo, key.number)?.state === "merged";
  const view = over || !pr ? null : await viewPr(inWords(options.gh), key.repo, pr);
  if (view?.state === "CLOSED") throw new Refusal(409, `PR #${pr} was closed without merging`);
  if (!over && view?.state !== "MERGED") {
    canRun(options.dispatch);
    // Said beside the answers from now on; what GitHub can't say now, the review watch does.
    if (view) await noteHead(store, options.gh, key, view).catch(() => {});
    return pickTaste(store, key, pick, clock(options)) satisfies TasteAnswer;
  }
  // First, or a pick that waits for its run would start the finished work over.
  if (!over && pr) {
    store.transaction(() => settlePr(store, key, { pr, merged: true }, clock(options)));
  }
  const { one, draft } = draftedTaste(store, key, pick);
  const alfred = await alfredOf(options).draft(draft);
  store.pickTaste(key, one, pick.choice, "drafted");
  return { alfred } satisfies TasteAnswer;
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

/** The user's Review again on a ticket sent to them, while its PR is open. */
const postReviewAgain = goingOn(async (store, key, _body, options) => {
  const { state, why } = await reviewsState(store, key.repo, options.registryFile);
  if (state === "off") {
    const fix = why ?? "set enabled: true under review: in .istack/agents.yaml first";
    throw new Refusal(409, `automatic reviews are off: ${fix}`);
  }
  const attempts = store.attempts(key.repo, key.number);
  const number = attempts.findLast((one) => one.pr !== null)?.pr;
  const view = number ? await viewPr(inWords(options.gh), key.repo, number) : null;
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

/**
 * Starts a worker on an approved ticket: refreshes its issue from GitHub, claims the run (one
 * transaction), then starts it, answering the attempt once claude is running.
 */
const postDispatch = decision(async (store, key, _body, options) => {
  const workers = canRun(options.dispatch);
  const run = await launch(store, key, { ...options, ...workers });
  if (run) await workers.runner.start(run.attempt, run.ticket, run.body);
  return store.attempts(key.repo, key.number).at(-1);
});

/** The user's Stop: answers once the run's end is recorded, with the ticket as that left it. */
const postStop = decision((store, key, _body, options) => stopNow(store, key, options));

async function stopNow(store: TicketStore, key: TicketKey, { dispatch }: EngineOptions) {
  const ticket = stopTicket(store, key, new Date());
  if (ticket.state !== "running") return ticket; // between two tries: the next one was all there was
  if (!(await dispatch?.runner.stopRun(key))) {
    throw new Refusal(409, "another copy of iStack is working on it, or it is just ending");
  }
  return store.routedTicket(key.repo, key.number);
}

/** The user's word on a copy that holds something nowhere else, as they were shown it. */
const postCopy = decision(async (store, key, { attempt, print, choice }) => {
  if ((attempt !== null && !Number.isInteger(attempt)) || typeof print !== "string") {
    throw new Refusal(
      400,
      "attempt must be a run's number, or null for saved work, and print what the board gave with it",
    );
  }
  if (choice !== "keep" && choice !== "delete") {
    throw new Refusal(400, "choice must be keep or delete");
  }
  const taken =
    attempt === null
      ? store.answerSaved(key, print, choice)
      : store.answerCopy({ ...key, attempt: Number(attempt) }, print, choice);
  if (!taken) {
    throw new Refusal(409, "that work has changed or gone since: look at what it holds now");
  }
  return store.routedTicket(key.repo, key.number);
});

const strings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((one) => typeof one === "string");

async function postLeftovers(req: IncomingMessage, res: ServerResponse, options: EngineOptions) {
  const body = await readJson(req, res);
  if (!body) return;
  const { shown, yes } = body;
  if (!strings(shown) || !strings(yes))
    return send(res, 400, { error: "shown and yes must be lists of leftovers' ids" });
  const { runner } = canRun(options.dispatch);
  send(res, 200, await cleanLeftovers({ runner }, { shown, yes }));
}

async function getRuns(_req: IncomingMessage, res: ServerResponse, options: EngineOptions) {
  await withStore(options.ticketsFile, async (store) => {
    const shown = store
      .routedTickets()
      .filter((t) => t.repo === options.repo && (t.state === "running" || t.state === "in_review"));
    const views = (await Promise.all(shown.map((ticket) => runView(store, ticket)))).filter(
      (view) => view !== null,
    );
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

/** The PR a write names, with the rest it says, or undefined once an error has been sent. */
async function namedPr(req: IncomingMessage, res: ServerResponse) {
  const body = await readJson(req, res);
  if (!body) return undefined;
  const { pr } = body;
  if (typeof pr === "number" && Number.isSafeInteger(pr) && pr > 0) return { ...body, pr };
  send(res, 400, { error: "pr must be a PR number" });
}

/**
 * The done check on `{pr}`, a PR of the engine's repo (evidence).
 * A POST with a JSON body, never a GET: it runs gh with the user's login, and a web page can send
 * a GET (an <img>) but not a JSON body (readJson) to 127.0.0.1.
 */
async function postEvidence(req: IncomingMessage, res: ServerResponse, options: EngineOptions) {
  const named = await namedPr(req, res);
  if (!named) return;
  const { pr } = named;
  const { ticketsFile, gh, repo, tries } = options;
  await withStore(ticketsFile, async (store) => {
    const shipped = store.ticketOfPr(repo, pr)?.state === "merged";
    // One that is merged waits for nobody any more.
    const outside = shipped ? "" : await outsiderOf(options, repo);
    const read = () => evidenceShown(store, gh, repo, pr, outside);
    const page = await finishedPage({ ticketsFile, gh, repo, pr, shipped, read });
    tries?.tell(pr, page.see);
    send(res, 200, page);
  });
}

const NO_TRIES = "this engine can't open a pull request's version";

async function postTryStart(req: IncomingMessage, res: ServerResponse, options: EngineOptions) {
  const { tries } = options;
  const named: { pr: number; head?: unknown } | undefined = await namedPr(req, res);
  if (!named) return;
  const { pr, head } = named;
  if (typeof head !== "string" || !COMMIT.test(head)) {
    return send(res, 400, { error: "head must be the commit the user looked at" });
  }
  if (!tries) return send(res, 503, { error: NO_TRIES });
  await orRefuse(res, async () => send(res, 200, tries.start(pr, head)));
}

async function postTryStop(req: IncomingMessage, res: ServerResponse, options: EngineOptions) {
  const { tries } = options;
  if (!(await readJson(req, res))) return;
  if (!tries) return send(res, 503, { error: NO_TRIES });
  await orRefuse(res, async () => send(res, 200, tries.stop()));
}

// Merging by itself, and the catch-up report.

/**
 * `handler`, answering a failure in plain words: the error itself may name this Mac's files, so only
 * the engine's log has it.
 */
const plainly =
  (what: string, handler: Handler): Handler =>
  async (req, res, options, url) => {
    try {
      await handler(req, res, options, url);
    } catch (error) {
      console.error(`istack engine: ${what}:`, error);
      send(res, 500, { error: `iStack couldn't ${what}. The engine's log says why.` });
    }
  };

const getAutoMerge: Handler = (_req, res, options) =>
  withStore(options.ticketsFile, async (store) => {
    send(res, 200, await autoMergeSetting(store, options.repo, options, clock(options)));
  });

/** Turning it off also keeps autopilot from merging, on whichever repo that is on: the user wants no merges now. */
async function saveAutoMerge(file: string, on: Voice, options: EngineOptions) {
  if (on === "off") {
    await withStore(options.ticketsFile, async (store) => {
      for (const repo of everyRepo(store, options)) store.stopAutopilotMerges(repo);
    });
  }
  await writeAutoMerge(file, on);
}

// Autopilot. Only these two routes change it, and nothing a ticket, an agent or a page says calls them:
// a worker's sandbox and a tried pull request can't reach this port, a reviewer has no shell, and a web
// page can't send JSON here (readJson, isLocalHost). Alfred's autopilot.sh and the window do.

const getAutopilot: Handler = (_req, res, options) =>
  withStore(options.ticketsFile, async (store) =>
    send(res, 200, await viewAutopilot(store, options)),
  );

/** What a yes to autopilot says: the press in the window, or the user's words on a call. */
function autopilotYes({ version, words, bed }: Record<string, unknown>) {
  if (typeof version !== "string") throw new Refusal(400, "version must be the offer's");
  if (typeof words === "string") return { version, ...readWords(words) };
  if (typeof bed !== "boolean") {
    throw new Refusal(400, "say what the user said (words), or which button they pressed (bed)");
  }
  return { version, bed };
}

const postAutopilotOn: Handler = async (req, res, options) => {
  const body = await readJson(req, res);
  if (!body) return;
  await orRefuse(res, async () => {
    const yes = autopilotYes(body);
    canRun(options.dispatch);
    if (!options.autopilot) throw new Refusal(503, "this engine can't run autopilot");
    let bed = false;
    await withStore(options.ticketsFile, async (store) => {
      bed = turnOn(store, options.repo, yes, clock(options));
    });
    options.autopilot.turned(bed);
    await getAutopilot(req, res, options, new URL(ROUTES.autopilot, `http://${HOST}`));
  });
};

/** Once this has answered, autopilot starts no merge any more, as for the setting's switch. */
const postAutopilotOff: Handler = async (req, res, options) => {
  if (!(await readJson(req, res))) return;
  let still = {};
  await whileNothingStarts(options.settingsFile, () =>
    withStore(options.ticketsFile, async (store) => {
      still = stillGoes(store, options.repo);
      turnOff(store, options.repo, "user", clock(options));
    }),
  );
  options.autopilot?.turned(false);
  await withStore(options.ticketsFile, async (store) =>
    send(res, 200, { ...(await viewAutopilot(store, options)), ...still } satisfies AutopilotView),
  );
};

const NO_CLOUD =
  "only iStack's own repo can use the cloud so far, so this one's work runs on this Mac";

const getCloud: Handler = async (_req, res, options) => {
  const saved = await readCloud(options.settingsFile);
  const off = { ...saved, cloud: "off", why: NO_CLOUD } as const;
  send(res, 200, (isAnother(options) ? off : saved) satisfies CloudSetting);
};

const saveCloud = putOneOf("cloud", ["on", "off"], writeCloud, getCloud);
const putCloud: Handler = async (req, res, options, url) => {
  if (isAnother(options)) return send(res, 409, { error: NO_CLOUD });
  await saveCloud(req, res, options, url);
};

/** The repos there are, with how much waits for the user on each one's board. */
const getRepos: Handler = async (_req, res, options) => {
  const waiting = async (one: EngineOptions) => (await readPage(catchUpSource(one))).waiting.length;
  send(res, 200, await reposView(options, waiting));
};

/** What a report is made from, as this engine has it. */
const catchUpSource = (options: EngineOptions): CatchUpSource => ({
  ...{ repo: options.repo, storeFile: options.ticketsFile, gh: options.gh },
  ...{ registryFile: options.registryFile, settingsFile: options.settingsFile },
  ...{ now: () => clock(options), agents: options.dispatch?.runner.agents },
});

const getOutside: Handler = async (_req, res, { settingsFile }) =>
  send(res, 200, { login: await readOutsideReviewer(settingsFile) } satisfies OutsideSetting);

/** Who the outside reviewer is, once GitHub knows that login; nobody for "". */
const putOutside: Handler = async (req, res, options, url) => {
  const body = await readJson(req, res);
  if (!body) return;
  if (typeof body.login !== "string") return send(res, 400, { error: "login must be a login" });
  const found = await outsiderNamed(options.gh, body.login);
  if ("error" in found) return send(res, found.status, { error: found.error });
  await writeOutsideReviewer(options.settingsFile, found.login);
  await getOutside(req, res, options, url);
};

const getRoles: Handler = async (_req, res, options) => send(res, 200, await rolesSetting(options));

const putRoles: Handler = async (req, res, options, url) => {
  const body = await readJson(req, res);
  if (!body) return;
  const role = ROLES.find((one) => one === body.role);
  if (!role) return send(res, 400, { error: `role must be ${ROLES.join(", ")}` });
  const { usual, models } = await rolesSetting(options);
  const { model, effort } = body;
  if ((model === undefined) === (effort === undefined)) {
    return send(res, 400, { error: "say either a model or an effort" });
  }
  const may = model === undefined ? EFFORTS : models.map(({ id }) => id);
  const value = may.find((one) => one === (model ?? effort));
  if (!value) {
    const what = model === undefined ? "effort must be" : "a model needs a price to be picked:";
    return send(res, 400, { error: `${what} ${may.join(", ")}` });
  }
  const of = model === undefined ? "effort" : "model";
  // The usual is saved as nothing of its own, so a role left on it follows it.
  await writeRole(options.settingsFile, role, of, value === usual[of] ? "" : value);
  if (role === "builder") {
    const input = await routing(options);
    await withStore(options.ticketsFile, async (store) =>
      store.transaction(() => {
        for (const repo of everyRepo(store, options)) refreshWaiting(store, repo, input);
      }),
    );
  }
  await getRoles(req, res, options, url);
};

const getCatchUp: Handler = async (_req, res, options) =>
  send(res, 200, await lastCatchUp(catchUpSource(options)));

const getDailyLimit: Handler = (_req, res, options) =>
  withStore(options.ticketsFile, async (store) => {
    send(res, 200, await dailyLimit(store, options));
  });

const switchDailyLimit = putOneOf("daily_limit", ["on", "off"], writeDailyLimit, getDailyLimit);

/** The switch, or what the limit is for today alone. */
const putDailyLimit: Handler = async (req, res, options, url) => {
  const body = await readJson(req, res);
  if (!body) return;
  if (body.today === undefined) return switchDailyLimit(req, res, options, url);
  const usd = body.today === null ? null : limitIn(body.today);
  if (usd === undefined) return send(res, 400, { error: NOT_A_LIMIT });
  await writeLimitOfDay(options.settingsFile, dateOf(clock(options)), usd);
  await getDailyLimit(req, res, options, url);
};

const getPlanted: Handler = (_req, res, { ticketsFile, repo, settingsFile }) =>
  withStore(ticketsFile, async (store) => {
    send(res, 200, await plantedSetting(store, repo, settingsFile));
  });

const postPlantedSeen: Handler = async (req, res, options) => {
  const body = await readJson(req, res);
  if (!body) return;
  const { id } = body;
  if (!Number.isInteger(id)) return send(res, 400, { error: "id must be a miss's id" });
  await withStore(options.ticketsFile, async (store) => {
    const known = store.seePlant(options.repo, id as number, clock(options).toISOString());
    if (!known) return send(res, 404, { error: "there is no such miss" });
    send(res, 200, await plantedSetting(store, options.repo, options.settingsFile));
  });
};

const getPstack: Handler = async (_req, res, { ticketsFile }) =>
  send(res, 200, await pstackView(ticketsFile));

const postPstackAnswer: Handler = async (req, res, options) => {
  const body = await readJson(req, res);
  if (!body) return;
  const { id, use } = body;
  if (!Number.isInteger(id) || typeof use !== "boolean")
    return send(res, 400, { error: "say which one, by id, and whether to use it" });
  const { ticketsFile } = options;
  if (id === NO_LOOK && !use) await noteLook(pstackHome(ticketsFile), null);
  const known = inStore(ticketsFile, (store) =>
    store.answerUpdate(id as number, use ? "taken" : "left"),
  );
  if (!known && (id !== NO_LOOK || use))
    return send(res, 404, { error: "that version of pstack doesn't wait for you" });
  await getPstack(req, res, options, new URL("http://engine"));
};

const postCatchUp: Handler = async (req, res, options) => {
  const body = await readJson(req, res);
  if (!body) return;
  const { reason = "requested" } = body;
  const known = CATCH_UP_REASONS.find((one) => one === reason);
  if (!known) {
    return send(res, 400, { error: `reason must be ${CATCH_UP_REASONS.join(" or ")}` });
  }
  const report = await catchUp(catchUpSource(options), known);
  send(res, 200, { report } satisfies CatchUpAnswer);
};

const postCatchUpSeen: Handler = async (req, res, options) => {
  const body = await readJson(req, res);
  if (!body) return;
  const { id } = body;
  if (typeof id !== "string") return send(res, 400, { error: "id must be a report's id" });
  await withStore(options.ticketsFile, async (store) => {
    const at = clock(options).toISOString();
    const known = store.seeCatchUp(options.repo, id, at);
    if (!known) return send(res, 404, { error: "there is no such report" });
    const report = store.lastCatchUp(options.repo) ?? null;
    if (report?.id === id) heardIn(store, report, at);
    send(res, 200, { report } satisfies CatchUpAnswer);
  });
};
function alfredOf({ alfred }: EngineOptions): Alfred {
  if (!alfred) throw new Refusal(503, "this engine doesn't run Alfred");
  return alfred;
}

/** Answers what Alfred has, or in plain words why not: never with a path. */
async function alfredAnswer(
  res: ServerResponse,
  work: () => Promise<AlfredState | AgentDrafts | RoughView | { path: string }>,
) {
  try {
    send(res, 200, await work());
  } catch (error) {
    send(res, error instanceof Refusal ? error.status : 500, { error: wordsOf(error) });
  }
}

type AlfredWrite = (
  alfred: Alfred,
  body: Record<string, unknown>,
  options: EngineOptions,
) => Promise<AlfredState>;

/** A POST about a draft of what an agent reported: answers them all as they then are. */
const draftWrite =
  (
    write: (
      problems: Problems,
      body: Record<string, unknown>,
    ) => AgentDrafts | Promise<AgentDrafts>,
  ): Handler =>
  async (req, res, { problems }) => {
    const body = await readJson(req, res);
    if (!body) return;
    await alfredAnswer(res, async () => {
      if (!problems) throw new Refusal(503, "this engine doesn't draft what agents report");
      return write(problems, body);
    });
  };

/** A POST about a rough version. */
const roughWrite =
  (write: (rough: Rough, body: Record<string, unknown>) => RoughView | { path: string }): Handler =>
  async (req, res, { rough }) => {
    const body = await readJson(req, res);
    if (!body) return;
    await alfredAnswer(res, async () => {
      if (!rough) throw new Refusal(503, "this engine makes no rough versions");
      return write(rough, body);
    });
  };
const roughSays = (says: RoughSays) => roughWrite((rough, body) => rough.say(says, body));

/** A POST about Alfred's request: answers where it stands at once. */
function alfredWrite(write: AlfredWrite): Handler {
  return async (req, res, options) => {
    const body = await readJson(req, res);
    if (body) await alfredAnswer(res, async () => write(alfredOf(options), body, options));
  };
}

const getCalls: Handler = async (_req, res, options) => send(res, 200, await readCalls(options));

/** An answer typed in the window to a question a call left open. */
const postCallAnswer: Handler = async (req, res, options) => {
  const body = await readJson(req, res);
  if (!body) return;
  await orRefuse(res, async () => send(res, 200, await answerCall(options, body, clock(options))));
};

const HANDLERS: Record<string, Handler> = {
  [`GET ${ROUTES.health}`]: async (_req, res, options) => {
    send(res, 200, { name: ENGINE_NAME, pid: process.pid, build: options.build } satisfies Health);
  },
  [`GET ${ROUTES.repos}`]: plainly("say which repos it is on", getRepos),
  [`GET ${ROUTES.settings}`]: async (_req, res, { settingsFile }) => {
    send(res, 200, { voice: await readVoice(settingsFile) } satisfies Settings);
  },
  [`PUT ${ROUTES.settings}`]: putVoice,
  [`GET ${ROUTES.agents}`]: async (_req, res, options) =>
    send(res, 200, await agentSwitches(options)),
  [`PUT ${AGENT_PATH}`]: putAgent,
  [`GET ${ROUTES.look}`]: getLook,
  [`PUT ${ROUTES.look}`]: putOneOf("look", LOOKS, writeLook, getLook),
  [`GET ${ROUTES.autoMerge}`]: plainly("read that setting", getAutoMerge),
  [`PUT ${ROUTES.autoMerge}`]: plainly(
    "save that setting",
    putOneOf("auto_merge", ["on", "off"], saveAutoMerge, getAutoMerge),
  ),
  [`GET ${ROUTES.autopilot}`]: plainly("read autopilot", getAutopilot),
  [`POST ${ROUTES.autopilotOn}`]: plainly("turn autopilot on", postAutopilotOn),
  [`POST ${ROUTES.autopilotOff}`]: plainly("turn autopilot off", postAutopilotOff),
  [`GET ${ROUTES.cloud}`]: plainly("read that setting", getCloud),
  [`PUT ${ROUTES.cloud}`]: plainly("save that setting", putCloud),
  [`GET ${ROUTES.dailyLimit}`]: plainly("read that setting", getDailyLimit),
  [`PUT ${ROUTES.dailyLimit}`]: plainly("save that setting", putDailyLimit),
  [`GET ${ROUTES.outside}`]: plainly("read that setting", getOutside),
  [`PUT ${ROUTES.outside}`]: plainly("save that setting", putOutside),
  [`GET ${ROUTES.planted}`]: plainly("read that setting", getPlanted),
  [`PUT ${ROUTES.planted}`]: plainly(
    "save that setting",
    putOneOf("planted", ["on", "off"], writePlanted, getPlanted),
  ),
  [`GET ${ROUTES.pstack}`]: plainly("say which pstack is in use", getPstack),
  [`POST ${ROUTES.pstackAnswer}`]: plainly("note that about pstack", postPstackAnswer),
  [`POST ${ROUTES.plantedSeen}`]: plainly("mark that as seen", postPlantedSeen),
  [`GET ${ROUTES.roles}`]: plainly("read that setting", getRoles),
  [`PUT ${ROUTES.roles}`]: plainly("save that setting", putRoles),
  [`GET ${ROUTES.catchUp}`]: plainly("read its last report", getCatchUp),
  [`POST ${ROUTES.catchUp}`]: plainly("make a report", postCatchUp),
  [`POST ${ROUTES.catchUpSeen}`]: plainly("mark that report as seen", postCatchUpSeen),
  [`GET ${ROUTES.names}`]: getNames,
  [`PUT ${ROUTES.names}`]: putNames,
  [`GET ${ROUTES.ledgerReport}`]: ledgerView(buildReport),
  [`GET ${ROUTES.ledgerResults}`]: ledgerView(withApprovals),
  [`POST ${ROUTES.conductorSync}`]: postSync,
  [`POST ${ROUTES.conductorRoute}`]: postRoute,
  [`POST ${ROUTES.conductorRequeue}`]: decision(async (store, key, { undo }) =>
    undo === true
      ? undoSendBack(store, key, new Date())
      : requeue(store, key.repo, key.number, new Date()),
  ),
  [`GET ${ROUTES.conductorQueue}`]: getQueue,
  [`GET ${ROUTES.conductorBoard}`]: getBoard,
  [`GET ${ROUTES.conductorDecisions}`]: getDecisions,
  [`POST ${ROUTES.conductorApprove}`]: postApprove,
  [`POST ${ROUTES.conductorHeard}`]: postHeard,
  [`POST ${ROUTES.conductorHeardStop}`]: postHeardStop,
  [`POST ${ROUTES.conductorPlanChange}`]: postPlanChange,
  [`POST ${ROUTES.conductorTaste}`]: postTaste,
  [`GET ${ROUTES.conductorQuestions}`]: async (_req, res, { ticketsFile, repo }) =>
    withStore(ticketsFile, async (store) => send(res, 200, allOpen(store, repo))),
  [`POST ${ROUTES.conductorAnswer}`]: postAnswer,
  [`POST ${ROUTES.conductorUnapprove}`]: decision(async (store, key) =>
    unapprove(store, key, new Date()),
  ),
  [`POST ${ROUTES.conductorReassign}`]: postReassign,
  [`POST ${ROUTES.conductorEffort}`]: postEffort,
  [`POST ${ROUTES.conductorSendBack}`]: decision(async (store, key) =>
    sendBack(store, key, new Date()),
  ),
  [`POST ${ROUTES.conductorDispatch}`]: postDispatch,
  [`POST ${ROUTES.conductorWithoutOutside}`]: goingOn(async (store, key, _body, options) =>
    goWithout(store, key, clock(options)),
  ),
  [`POST ${ROUTES.conductorAskOutside}`]: goingOn(async (store, key, _body, options) =>
    askAgain(store, key, clock(options)),
  ),
  [`POST ${ROUTES.conductorReviewAgain}`]: postReviewAgain,
  [`POST ${ROUTES.conductorResumeReviews}`]: postResumeReviews,
  [`POST ${ROUTES.conductorStop}`]: postStop,
  [`POST ${ROUTES.conductorCopy}`]: postCopy,
  [`GET ${ROUTES.leftovers}`]: plainly("look for leftovers", async (_req, res, { dispatch }) =>
    send(res, 200, await findLeftovers({ runner: canRun(dispatch).runner })),
  ),
  [`POST ${ROUTES.leftovers}`]: plainly("clean up the leftovers", postLeftovers),
  [`POST ${ROUTES.conductorLooked}`]: decision(async (store, key, body, options) =>
    noteLooked(store, key, body, clock(options)),
  ),
  [`GET ${ROUTES.conductorRuns}`]: getRuns,
  [`POST ${ROUTES.evidence}`]: postEvidence,
  [`GET ${ROUTES.drafts}`]: async (_req, res, { problems }) =>
    alfredAnswer(res, async () => problems?.look() ?? { drafts: [] }),
  [`POST ${ROUTES.draftFile}`]: draftWrite((problems, body) => problems.file(body)),
  [`POST ${ROUTES.draftDrop}`]: draftWrite((problems, body) => problems.drop(body)),
  [`POST ${ROUTES.draftRetry}`]: draftWrite((problems, body) => problems.retry(body)),
  [`POST ${ROUTES.draftSeen}`]: draftWrite((problems, body) => problems.seen(body)),
  [`GET ${ROUTES.rough}`]: async (_req, res, { rough, repo }) =>
    alfredAnswer(res, async () => rough?.look() ?? { repo, left: null, rough: [] }),
  [`POST ${ROUTES.roughSeen}`]: roughSays("seen"),
  [`POST ${ROUTES.roughStop}`]: roughSays("stop"),
  [`POST ${ROUTES.roughAgain}`]: roughSays("again"),
  [`POST ${ROUTES.roughOpen}`]: roughWrite((rough, body) => rough.open(body)),
  [`POST ${ROUTES.tryStart}`]: postTryStart,
  [`POST ${ROUTES.tryStop}`]: postTryStop,
  [`GET ${ROUTES.alfred}`]: async (_req, res, { alfred }) =>
    alfredAnswer(res, async () => alfred?.look() ?? IDLE),
  [`POST ${ROUTES.alfredSend}`]: alfredWrite((alfred, body) => alfred.send(body)),
  [`POST ${ROUTES.alfredRevise}`]: alfredWrite((alfred, body, { repo }) => {
    const key = ticketKey(body, repo);
    if (typeof key === "string") throw new Refusal(400, key);
    return alfred.revise(key, body);
  }),
  [`POST ${ROUTES.alfredFile}`]: alfredWrite((alfred, body) => alfred.file(body)),
  [`POST ${ROUTES.alfredCancel}`]: alfredWrite((alfred, body) => alfred.cancel(body)),
  [`GET ${ROUTES.calls}`]: plainly("read what your calls saved", getCalls),
  [`POST ${ROUTES.callAnswer}`]: plainly("save that answer", postCallAnswer),
};

async function route(req: IncomingMessage, res: ServerResponse, options: EngineOptions) {
  if (!isLocalHost(req)) return send(res, 403, { error: "forbidden host" });
  const url = new URL(req.url ?? "/", `http://${HOST}`);
  // `PUT /settings/agents/<name>` is filed under its prefix; every other route is exact.
  const path = url.pathname.startsWith(AGENT_PATH) ? AGENT_PATH : url.pathname;
  const handler = HANDLERS[`${req.method} ${path}`];
  if (!handler) return send(res, 404, { error: "not found" });
  await orRefuse(res, async () => {
    const named = { inUrl: url.searchParams.get("repo"), inBody: await repoIn(req) };
    await handler(req, res, await forNamed(options, named), url);
  });
}

/** Starts the engine on 127.0.0.1 only; resolves once it is listening. */
export async function startEngine(options: EngineOptions): Promise<Server> {
  const server = createServer((req, res) => {
    route(req, res, options).catch((error: Error) =>
      send(res, 500, { error: errorWords(error.message) }),
    );
  });
  server.listen(options.port, HOST);
  await once(server, "listening");
  return server;
}
