// The page's tickets and what of them waits for the user (api.ts, Board): the catch-up's own list
// (`forYou`), read every second. GitHub is asked beside that and never waited for: until it has
// answered, the page says that it is being asked.
import type { Board } from "../api.ts";
import type { BoardTickets } from "./board.ts";
import {
  type CatchUpSource,
  finishedOn,
  forYou,
  look,
  readAll,
  scrubbed,
  withStore,
} from "./catch-up.ts";
import { pressFor } from "./catch-up-picks.ts";
import { liveReads } from "./live-reads.ts";
import { routingInput } from "./route.ts";

/** How long one round of asking GitHub may take. */
const ROUND_MS = 60_000;

/** The page as the store has it, by what GitHub showed when it was last read. */
export async function readPage(
  source: CatchUpSource,
): Promise<BoardTickets & Pick<Board, "waiting" | "ready">> {
  const { storeFile, now = () => new Date() } = source;
  const seen = liveReads(source);
  // Not `namesFrom`: a registry that can't be read is an error here, which the window shows.
  const input = await routingInput(source.registryFile, source.settingsFile, source.agents);
  const reading = await withStore(storeFile, (store) =>
    readAll(
      store,
      { ...source, input, now },
      (tickets) => ({ live: seen.live(tickets), asking: seen.unasked(tickets) }),
      null,
    ).then((read) => ({ board: read.board, ...scrubbed(forYou(read)) })),
  );
  const { board, waiting, ready } = reading;
  askGitHub(source, board);
  return {
    ...{ ...board, ready },
    waiting: waiting.map((one) => ({ ...one, press: pressFor(one) })),
  };
}

/** Asks GitHub about the finished PRs it is time to, for the next reading of the page. */
async function askGitHub(source: CatchUpSource, { tickets }: BoardTickets): Promise<void> {
  const { storeFile, repo, now = () => new Date() } = source;
  const seen = liveReads(source);
  if (seen.busy) return;
  seen.busy = true;
  try {
    await withStore(storeFile, async (store) => {
      const finished = new Set(finishedOn(store, repo).map(({ number }) => number));
      const due = seen.due(
        tickets.filter(({ number }) => finished.has(number)),
        now(),
      );
      if (!due.length) return;
      const { live } = await look(store, { ...source, now }, ROUND_MS, due);
      seen.keep(
        due,
        live,
        now(),
        due.map(({ number }) => number),
      );
    });
  } catch {
    // The store is gone or can't be read: the page's own next read says so.
  } finally {
    seen.busy = false;
  }
}
