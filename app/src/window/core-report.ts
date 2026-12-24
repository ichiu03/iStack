// "What you missed": when the window reads, asks for and marks the engine's catch-up report. One is
// made only when the user asks, here, or as the app quits (session-end.ts), never by itself.
import type { CatchUpAnswer } from "../../../engine/src/api.ts";
import type { IstackBridge } from "../bridge.ts";
import { unread } from "./core-report-view.ts";
import { type State, whyNot } from "./core-state.ts";

/** How long after leaving the report for a ticket in it the way back leads to that same report. */
const BACK_MS = 5 * 60_000;

export interface ReportDeps {
  state: State;
  bridge: Pick<IstackBridge, "catchUp" | "makeCatchUp" | "seenCatchUp">;
  changed(): void;
}

export function reportPart({ state, bridge, changed }: ReportDeps) {
  const mine = state.report;
  const keep = ({ report }: CatchUpAnswer) =>
    void Object.assign(mine, { last: report, read: true });

  /** Reads the last one made; unanswered, it is read again when the user opens the panel. */
  const read = () =>
    bridge.catchUp().then(
      (answer) => {
        if (!mine.read) keep(answer); // else a newer one was made meanwhile
      },
      () => {},
    );

  /** Whether the engine says the unread report is behind: things have happened since it was made. */
  const behind = () =>
    bridge.catchUp().then(
      (answer) => {
        // The same one stays as it is, as the engine may be being told that it was seen.
        if (answer.report?.id !== mine.last?.id) keep(answer);
        return answer.behind === true;
      },
      () => false, // unanswered, there is the one the window has
    );

  /** The one the engine is told of as seen, and that telling. */
  let marked: string | null = null;
  let marking: Promise<void> = Promise.resolve();

  /** Tells the engine, once, that the user has the report on show. */
  function shown(): void {
    const { last, making } = mine;
    if (state.panel !== "report" || !last || last.seen || making || marked === last.id) return;
    marked = last.id;
    marking = bridge.seenCatchUp(last.id).then(
      () => {
        last.seen = true;
      },
      () => {
        marked = null; // it stays new, and is told again
      },
    );
  }

  /** Has the user wait for `run`, then shows the report there is. */
  async function wait(run: () => Promise<void>): Promise<void> {
    if (mine.making) return;
    Object.assign(mine, { making: true, error: null, left: null });
    changed();
    await run();
    mine.making = false;
    shown();
    changed();
  }

  const ask = async () => {
    await marking; // so the new one starts where the seen one ended
    await bridge.makeCatchUp().then(keep, (why) => {
      mine.error = `Couldn't make a new report: ${whyNot(why)}`;
    });
  };
  const make = () => wait(ask);

  const justLeft = () => mine.left !== null && Date.now() - mine.left < BACK_MS;

  /**
   * The panel opened: on the report the user just left, else an unread one, else a new one. An unread
   * one may be from as the app quit, before all of a night: when more has happened, a new one says all.
   */
  function opened(): Promise<void> | void {
    if (justLeft()) {
      Object.assign(mine, { left: null, error: null });
      shown();
      return changed();
    }
    return wait(async () => {
      const late = (!mine.read || unread(state) !== null) && (await behind());
      if (late || !unread(state)) await ask();
    });
  }

  return { read: () => read().then(changed), opened, make };
}
