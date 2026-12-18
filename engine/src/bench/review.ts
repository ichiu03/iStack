// The blinded review timer (docs/plans/benchmark-v1.md, Metrics: the user's review minutes). A small
// page on 127.0.0.1, started by `node engine/src/bench/cli.ts review`, apart from the app and the
// engine: it shows a seeded subsample (6 cases × 2 arms, one resolved repeat each) in random order
// under neutral labels, times each review from open to verdict, and appends a `review` line to the
// results file. The page never learns the arm, repeat or attempt: only a position in the order.
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { dirname, join } from "node:path";
import { appendLine } from "../ledger/ledger.ts";
import { isLocalHost, readJson, send } from "../server.ts";
import {
  type Arm,
  type AttemptKey,
  type AttemptResult,
  foldResults,
  keyOf,
  RESULTS_VERSION,
  type ReviewResult,
  readResults,
  USER_VERDICTS,
  type UserVerdict,
} from "./results.ts";
import { REVIEW_HTML, REVIEW_JS } from "./review-page.ts";
import { seededRandom } from "./stats.ts";

/** The plan's blinded subsample: this many cases, each arm's one resolved repeat. */
export const SAMPLE_CASES = 6;

export interface ReviewOptions {
  /** The run's results.jsonl; attempts' `diff` paths are relative to it. */
  results: string;
  /** The golden set, a folder of `<case>/ticket.md`. */
  golden: string;
  seed: number;
  arms: [Arm, Arm];
  port: number;
  now?: () => Date;
}

interface Item {
  key: AttemptKey;
  ticket: string;
  diff: string;
}

function shuffle<T>(list: T[], random: () => number): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

/**
 * The subsample, in review order: up to SAMPLE_CASES cases that both arms resolved at least once,
 * and for each arm one of its resolved attempts, all drawn and shuffled from the seed.
 */
export function pickSample(
  attempts: AttemptResult[],
  arms: [Arm, Arm],
  seed: number,
): AttemptResult[] {
  const random = seededRandom(seed);
  const resolved = (id: string, arm: Arm) =>
    attempts.filter((a) => a.case === id && a.arm === arm && a.resolved);
  const ids = [...new Set(attempts.map((a) => a.case))].sort();
  const eligible = ids.filter((id) => arms.every((arm) => resolved(id, arm).length > 0));
  const picked = shuffle(eligible, random).slice(0, SAMPLE_CASES);
  const items = picked.flatMap((id) =>
    arms.map((arm) => {
      const choices = resolved(id, arm);
      return choices[Math.floor(random() * choices.length)] as AttemptResult;
    }),
  );
  return shuffle(items, random);
}

async function loadItems(options: ReviewOptions, sample: AttemptResult[]): Promise<Item[]> {
  return Promise.all(
    sample.map(async (attempt) => {
      if (!attempt.diff) throw new Error(`Attempt ${keyOf(attempt)} has no diff to review`);
      const ticket = await readFile(join(options.golden, attempt.case, "ticket.md"), "utf8");
      const diff = await readFile(join(dirname(options.results), attempt.diff), "utf8");
      const { case: id, arm, repeat, attempt: n } = attempt;
      return { key: { case: id, arm, repeat, attempt: n }, ticket, diff };
    }),
  );
}

interface Session {
  options: ReviewOptions;
  items: Item[];
  done: Set<number>;
  /** When each position was last opened (ms), for the timer. */
  opened: Map<number, number>;
  now: () => Date;
}

function next(session: Session, res: ServerResponse) {
  const { items, done } = session;
  const index = items.findIndex((_, i) => !done.has(i + 1));
  if (index < 0) return send(res, 200, { done: true, total: items.length });
  const position = index + 1;
  const { ticket, diff } = items[index] as Item;
  session.opened.set(position, session.now().getTime());
  send(res, 200, { position, total: items.length, ticket, diff });
}

async function verdict(session: Session, req: IncomingMessage, res: ServerResponse) {
  const body = await readJson(req, res);
  if (!body) return;
  const { position, verdict } = body;
  const item = Number.isInteger(position) ? session.items[(position as number) - 1] : undefined;
  if (!item) return send(res, 400, { error: "position must be a review's position" });
  if (!USER_VERDICTS.includes(verdict as UserVerdict)) {
    return send(res, 400, { error: `verdict must be ${USER_VERDICTS.join(", ")}` });
  }
  const opened = session.opened.get(position as number);
  if (session.done.has(position as number)) return send(res, 409, { error: "already reviewed" });
  if (opened === undefined) return send(res, 409, { error: "open this review first" });
  const now = session.now();
  const line: ReviewResult = {
    v: RESULTS_VERSION,
    kind: "review",
    recorded_at: now.toISOString(),
    ...item.key,
    minutes: Math.round(((now.getTime() - opened) / 60_000) * 100) / 100,
    verdict: verdict as UserVerdict,
  };
  // Marked before the write, so a double click can't record the review twice.
  session.done.add(position as number);
  try {
    await appendLine(session.options.results, line);
  } catch (error) {
    session.done.delete(position as number);
    throw error;
  }
  send(res, 200, { recorded: true });
}

function page(res: ServerResponse, type: string, body: string) {
  res.writeHead(200, {
    "content-type": `${type}; charset=utf-8`,
    "content-security-policy":
      "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'",
  });
  res.end(body);
}

async function route(session: Session, req: IncomingMessage, res: ServerResponse) {
  if (!isLocalHost(req)) return send(res, 403, { error: "forbidden host" });
  const at = `${req.method} ${new URL(req.url ?? "/", "http://127.0.0.1").pathname}`;
  if (at === "GET /") return page(res, "text/html", REVIEW_HTML);
  if (at === "GET /review.js") return page(res, "text/javascript", REVIEW_JS);
  if (at === "GET /next") return next(session, res);
  if (at === "POST /verdict") return verdict(session, req, res);
  send(res, 404, { error: "not found" });
}

export interface ReviewServer {
  server: Server;
  url: string;
  total: number;
  remaining: number;
}

/** Starts the review page on 127.0.0.1; reviews already in the results file are skipped. */
export async function startReview(options: ReviewOptions): Promise<ReviewServer> {
  const attempts = foldResults(await readResults(options.results));
  const sample = pickSample(attempts, options.arms, options.seed);
  if (sample.length === 0) throw new Error("No case was resolved by both arms: nothing to review");
  const items = await loadItems(options, sample);
  const done = new Set(
    sample.flatMap((attempt, i) => (attempt.review_minutes === null ? [] : [i + 1])),
  );
  const session: Session = {
    options,
    items,
    done,
    opened: new Map(),
    now: options.now ?? (() => new Date()),
  };
  const server = createServer((req, res) => {
    route(session, req, res).catch((error: Error) => send(res, 500, { error: error.message }));
  });
  server.listen(options.port, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as { port: number };
  return {
    server,
    url: `http://127.0.0.1:${port}/`,
    total: items.length,
    remaining: items.length - done.size,
  };
}
