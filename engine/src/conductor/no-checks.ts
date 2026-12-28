// The watch that gives the user a ticket in review whose pull request CI will never have a result on: its
// review waits for one, so nothing else would ever end that. Once CI has a result this watch is done with it:
// what never comes after that is the done check's (`leftToUser`). See docs/architecture.md, "When checks never come".
import type { TicketKey } from "../api.ts";
import { forRepo } from "../gh.ts";
import { ciOn, type PrOnGithub } from "../review/facts.ts";
import { toUser } from "./route.ts";
import type { Runner } from "./run.ts";
import { inStore, type TicketStore } from "./store.ts";
import { Watch } from "./watch.ts";

const POLL_MS = 5 * 60_000;

interface NoChecksDeps {
  runner: Runner;
  repo: string;
  /** Shorter in tests. */
  pollMs?: number;
}

/** What waits: a ticket in review, and the pull request its last run opened or pushed to. */
interface Waits extends TicketKey {
  pr: number;
}

const waiting = (store: TicketStore, repo: string): Waits[] =>
  store.routedTickets().flatMap((ticket) => {
    if (ticket.repo !== repo || ticket.state !== "in_review") return [];
    const pr = store.attempts(repo, ticket.number).findLast((one) => one.pr !== null)?.pr;
    return pr ? [{ repo, number: ticket.number, pr }] : [];
  });

/** Whether a review has begun on that commit, or judged it: CI had its result then. */
function isReviewed(store: TicketStore, { repo, number }: TicketKey, head: string): boolean {
  const last = store.latestReview(repo, number);
  const open = store.openReviews().some((one) => one.repo === repo && one.number === number);
  return open || (last?.head === head && !last.stale);
}

export class NoChecks extends Watch<NoChecksDeps> {
  /** What was last printed, by pull request; 0 for the look as a whole. */
  readonly #said = new Map<number, string>();

  constructor(deps: NoChecksDeps) {
    super(deps, POLL_MS);
  }

  #inStore = <T>(work: (store: TicketStore) => T): T =>
    inStore(this.deps.runner.deps.storeFile, work);

  async poll(): Promise<void> {
    await this.#saying(0, "CI that never comes", async () => {
      for (const one of this.#inStore((store) => waiting(store, this.deps.repo))) {
        if (this.stopped) return;
        await this.#saying(one.pr, `CI on PR #${one.pr}`, () => this.#look(one));
      }
    });
  }

  /** Does it, and prints why it failed, once while that stays the same. */
  async #saying(key: number, about: string, look: () => Promise<void>): Promise<void> {
    const said = await look().then(
      () => "",
      (error: Error) => error.message,
    );
    if (said && said !== this.#said.get(key)) console.error(`istack engine: ${about}: ${said}`);
    this.#said.set(key, said);
  }

  async #look(one: Waits): Promise<void> {
    const { repo, pr } = one;
    const { runner } = this.deps;
    const { gh } = runner.deps;
    const fields = "state,mergeable,headRefOid,updatedAt,url";
    const view = JSON.parse(
      await forRepo(gh, repo)(["pr", "view", String(pr), "--json", fields]),
    ) as PrOnGithub & { state: string; mergeable: string };
    // GitHub runs no CI on one that clashes, which is settled first (reviews.ts).
    if (view.state !== "OPEN" || view.mergeable === "CONFLICTING") return;
    const { ended } = await ciOn(gh, repo, view, runner.now());
    if (!ended?.why) return;
    const why = `PR #${pr} can't be checked: ${ended.why}`;
    this.#inStore((store) =>
      store.transaction(() => {
        const still = waiting(store, repo).some(
          (now) => now.number === one.number && now.pr === pr,
        );
        if (still && !isReviewed(store, one, view.headRefOid))
          toUser(store, one, why, runner.now());
      }),
    );
  }
}
