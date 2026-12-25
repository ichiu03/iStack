// The user's review time: what the window says of it is kept in the ticket store as it comes (`noteLooked`),
// and once they have said yes or no it goes in the ledger (`ReviewMinutes`), as `review_minutes` of the pull
// request's attempt. See docs/architecture.md, "Review time and approvals".
import type { RoutedTicket, TicketKey } from "../api.ts";
import { appendRow, foldAttempts, isOfPr, readLedger, rowRepo } from "../ledger/ledger.ts";
import type { LookRow } from "./look-rows.ts";
import type { Runner } from "./run.ts";
import { openStore, Refusal, type TicketStore } from "./store.ts";
import { Watch } from "./watch.ts";

const EVERY_MS = 10_000;
const VISIT = /^[\w-]{1,80}$/;
const whole = (value: unknown): value is number => Number.isSafeInteger(value);

/** Keeps how long the user's visit to a waiting ticket's page is by now, from the window's own words. */
export function noteLooked(
  store: TicketStore,
  key: TicketKey,
  { visit, pr, waits, ms }: Record<string, unknown>,
  now: Date,
): RoutedTicket {
  const ticket = store.routedTicket(key.repo, key.number);
  if (!ticket) throw new Refusal(404, `no ticket ${key.repo}#${key.number}`);
  if (typeof visit !== "string" || !VISIT.test(visit))
    throw new Refusal(400, "visit must be a name");
  if (!whole(pr) || !store.attempts(key.repo, key.number).some((run) => run.pr === pr)) {
    throw new Refusal(400, "pr must be a pull request of the ticket's");
  }
  if (waits !== "check" && waits !== "label") throw new Refusal(400, "waits must be check, label");
  if (!whole(ms) || ms < 0) throw new Refusal(400, "ms must be a whole number of milliseconds");
  store.noteLook({ ...key, visit, pr, waits, ms, at: now.toISOString() });
  return ticket;
}

/** Whether the user has said yes or no to `pr`: it merged, was closed, or gave way to another. */
function answered(store: TicketStore, { repo, number, pr }: LookRow): boolean {
  const ticket = store.routedTicket(repo, number);
  const last = store.attempts(repo, number).findLast((run) => run.pr !== null)?.pr;
  if (!ticket || ticket.state === "merged" || last !== pr) return true;
  return (
    ticket.state === "needs_user" && ticket.route?.reason === `PR #${pr} was closed without merging`
  );
}

/** The time looked at each pull request the user has answered, in ms, by its number. */
function answeredTimes(store: TicketStore, repo: string): Map<number, number> {
  const times = new Map<number, number>();
  for (const look of store.looks(repo)) {
    if (answered(store, look)) times.set(look.pr, (times.get(look.pr) ?? 0) + look.ms);
  }
  return times;
}

/** In minutes, to the hundredth. */
const minutesOf = (ms: number) => Math.round(ms / 600) / 100;

export interface ReviewMinutesDeps {
  runner: Runner;
  repo: string;
  /** iStack's own repo, whose ledger rows name none; `repo` when left out. */
  own?: string;
  pollMs?: number;
}

/** Puts the time in the ledger once the user has answered. */
export class ReviewMinutes extends Watch<ReviewMinutesDeps> {
  /** The pull requests that are in the ledger with their time, or have no line in it. */
  readonly #done = new Set<number>();

  constructor(deps: ReviewMinutesDeps) {
    super(deps, EVERY_MS);
  }

  async poll(): Promise<void> {
    try {
      await this.#look();
    } catch (error) {
      console.error(`istack engine: review time not in the ledger: ${(error as Error).message}`);
    }
  }

  /**
   * An attempt whose line has no minutes gets its line once more, with them: a pull request's last line
   * counts. Minutes that are there stay, as `pnpm ledger record` puts them there at the user's word.
   */
  async #look(): Promise<void> {
    const { runner, repo, own = repo } = this.deps;
    const { storeFile, ledgerFile } = runner.deps;
    const store = openStore(storeFile);
    let times: [number, number][];
    try {
      times = [...answeredTimes(store, repo)].filter(([pr]) => !this.#done.has(pr));
    } finally {
      store.close();
    }
    if (!times.length) return;
    const rows = foldAttempts(await readLedger(ledgerFile));
    const of = rowRepo(repo, own);
    for (const [pr, ms] of times) {
      const row = rows.find((one) => isOfPr(one, pr, of));
      if (row?.review_minutes === null) {
        const recorded_at = runner.now().toISOString();
        await appendRow(ledgerFile, { ...row, recorded_at, review_minutes: minutesOf(ms) });
      }
      this.#done.add(pr);
    }
  }
}
