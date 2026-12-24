// What iStack left on this Mac: the question about a copy that holds work which is nowhere else, on its
// ticket; and "Clean up old leftovers" in the settings, which lists before it deletes.
import type { BoardTicket, LeftoverItem } from "../../../engine/src/api.ts";
import type { IstackBridge } from "../bridge.ts";
import { type State, whyNot } from "./core-state.ts";
import type { Handlers, LeftoversView, TicketView } from "./view.ts";

/** The ticket waits for the user's word on a copy. */
export const asksOfCopy = ({ copies = [] }: BoardTicket) => copies.some(({ going }) => !going);

const COPY_BUTTONS = [
  { choice: "keep" as const, label: "Keep it" },
  { choice: "delete" as const, label: "Delete it" },
];

/** What the ticket's page says of what is left of it on this Mac. */
export function leftView(ticket: BoardTicket): Pick<TicketView, "copies" | "notDeleted"> {
  const { copies = [], not_deleted } = ticket;
  const why = `iStack couldn't delete all it made for this ticket on your Mac, and tries again later: ${not_deleted}`;
  return {
    copies: copies.map(({ attempt, holds, path, going }) => {
      const copy = copies.length > 1 ? `the copy that try ${attempt} worked in` : "its copy";
      const asks = `Not all of this ticket's work on your Mac is on GitHub: ${copy} holds ${holds}. Keep that copy, or delete it for good?`;
      const goes = `You gave up ${copy}, which holds ${holds}. It is deleted in a moment.`;
      const said = { attempt, path, text: going ? goes : asks };
      return { ...said, buttons: going ? [] : COPY_BUTTONS };
    }),
    notDeleted: not_deleted === undefined ? null : why,
  };
}

/** "1.2 GB", as the Mac's Finder counts it. */
export function sizeText(kb: number): string {
  const mb = (kb * 1024) / 1e6;
  if (mb >= 1000) return `${(mb / 1000).toFixed(1)} GB`;
  return mb >= 1 ? `${Math.round(mb)} MB` : "under 1 MB";
}

const sizeOf = (items: LeftoverItem[]) => sizeText(items.reduce((sum, { kb }) => sum + kb, 0));

const NOTES: Record<LeftoverItem["state"], (item: LeftoverItem) => string | null> = {
  clean: () => null,
  unsaved: ({ holds }) => `Not on GitHub: ${holds}. It stays unless you tick it.`,
  unknown: () => "iStack couldn't check what is in it. It stays unless you tick it.",
};

const DOING = { looking: "Looking for leftovers…", cleaning: "Deleting them…" };

/** The settings' part for it. */
export function leftoversView({ leftovers }: State): LeftoversView {
  const { found, doing, error, said, ticked } = leftovers;
  const items = found?.items ?? [];
  const going = items.filter(({ id, state }) => state === "clean" || ticked.has(id));
  const free = found && `${sizeText(found.free_kb)} free on this Mac.`;
  const count = `${items.length} leftover${items.length === 1 ? "" : "s"}, ${sizeOf(items)}.`;
  return {
    ...{ error, said, busy: doing && DOING[doing] },
    summary: free && `${items.length ? count : "Nothing is left over."} ${free}`,
    items: items.map((item) => ({
      ...{ id: item.id, text: item.what, size: sizeText(item.kb), path: item.path },
      ...{
        note: NOTES[item.state](item),
        tick: item.state === "clean" ? null : ticked.has(item.id),
      },
    })),
    simulators: (found?.simulators ?? []).map(({ name, kb }) => `${name}: ${sizeText(kb)}`),
    findLabel: found ? "Look again" : "Clean up old leftovers",
    cleanLabel: going.length ? `Delete ${going.length}, ${sizeOf(going)}` : null,
  };
}

export interface LeftoversDeps {
  state: State;
  bridge: Pick<IstackBridge, "leftovers" | "cleanLeftovers">;
  changed(): void;
}

/** What the settings' intents about leftovers do. */
export function leftoversPart({ state, bridge, changed }: LeftoversDeps) {
  const mine = state.leftovers;

  /** Has the user wait for `run`, one at a time; what is found anew has nothing ticked. */
  async function wait(doing: "looking" | "cleaning", verb: string, run: () => Promise<void>) {
    if (mine.doing) return;
    Object.assign(mine, { doing, error: null, said: null });
    changed();
    await run().then(
      () => mine.ticked.clear(),
      (why) => {
        mine.error = `Couldn't ${verb}: ${whyNot(why)}`;
      },
    );
    mine.doing = null;
    changed();
  }

  async function look(): Promise<void> {
    mine.found = await bridge.leftovers();
  }

  /** Deletes what the list shows as clean, and what the user ticked. */
  async function clean(): Promise<void> {
    const items = mine.found?.items ?? [];
    const shown = items.filter(({ state }) => state === "clean").map(({ id }) => id);
    const done = await bridge.cleanLeftovers({ shown, yes: [...mine.ticked] });
    const { deleted, freed_kb, failed, now } = done;
    const asked = shown.length + mine.ticked.size;
    const stayed = asked - deleted - failed.length;
    const changedSince =
      stayed > 0 ? ` ${stayed} changed since you saw the list, so nothing was done to it.` : "";
    mine.found = now;
    const went = deleted
      ? `Deleted ${deleted}, which freed ${sizeText(freed_kb)}.`
      : "Nothing was deleted.";
    mine.said = `${went}${changedSince}`;
    if (failed.length) mine.error = `Couldn't delete ${failed.length}: ${failed.join("; ")}`;
  }

  return {
    findLeftovers: () => wait("looking", "look for leftovers", look),
    tickLeftover: ({ id }) => {
      if (mine.doing) return;
      if (!mine.ticked.delete(id)) mine.ticked.add(id);
      changed();
    },
    cleanLeftovers: () => wait("cleaning", "clean up", clean),
  } satisfies Handlers;
}
