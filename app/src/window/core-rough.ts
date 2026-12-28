// The rough versions and measurements Alfred makes to settle a question (engine/src/rough), as the
// window shows them with what the calls saved. The engine makes and keeps them; each read of it, a
// second apart, is what shows. A page opens only when the user presses for it.
import type { RoughOnTicket, RoughView, RoughWork } from "../../../engine/src/api.ts";
import type { IstackBridge } from "../bridge.ts";
import { whyNot } from "./core-state.ts";
import type { Handlers, MadeView, RoughAction } from "./view.ts";

export interface RoughDeps {
  bridge: Pick<IstackBridge, "rough" | "roughSay" | "roughOpen">;
  changed(): void;
  /** Says why a press did nothing, for one that isn't on show with what the calls saved. */
  failed(why: string): void;
}

type Button = MadeView["buttons"][number];
const button = (action: RoughAction, label: string, main = false): Button => ({
  ...{ action, label, main },
});

const WHAT = { sketch: "A rough version", measure: "A measurement" };
const STANDS = {
  waiting: "waits its turn",
  building: "Alfred is making it, and goes on after a call",
  done: "done",
  failed: "it can't go on",
};

function buttonsOf({ state, page }: RoughWork): Button[] {
  if (state === "failed") return [button("again", "Try again", true), button("stop", "Let it go")];
  if (state !== "done") return [button("stop", "Stop it")];
  return [...(page ? [button("open", "Open it", true)] : []), button("seen", "Got it", !page)];
}

/** What a ticket's page offers of those it names. */
export const roughButtons = (rough: RoughOnTicket[] = []) =>
  rough.map(({ id, title }) => ({ id, label: `Open the rough version: ${title}` }));

export function roughPart({ bridge, changed, failed }: RoughDeps) {
  let read: RoughWork[] = [];
  /** Why what a call asked for isn't among them, or null. */
  let left: string | null = null;
  /** What each press on one has come to: under way, or why nothing came of it. */
  const pressed = new Map<string, { busy: boolean; problem: string | null }>();
  let reads = 0;

  function shown(one: RoughWork): MadeView {
    const { id, title, kind, state, note, says } = one;
    const { busy = false, problem = null } = pressed.get(id) ?? {};
    const buttons = buttonsOf(one);
    return {
      id,
      title,
      kind: `${WHAT[kind]}: ${STANDS[state]}`,
      note,
      says,
      buttons,
      busy,
      problem,
    };
  }

  /** All there is to show. */
  const view = () => ({
    made: read.map(shown),
    passed: left ? [left] : [],
    // Named with its state, so that one the user folded away comes back once it is over.
    waiting: read.map(({ id, state, at }) => ({ id: `${id} ${state}`, at })),
    coming: read.filter(({ state }) => state === "waiting" || state === "building").length,
  });

  function keep({ rough = [], left: why = null }: Partial<RoughView>): void {
    if (JSON.stringify([rough, why]) === JSON.stringify([read, left])) return;
    read = rough;
    left = why;
    changed();
  }

  async function poll(): Promise<void> {
    const mine = ++reads;
    // Unanswered, what was read before stays, and the window's status says that the engine is gone.
    try {
      const answer = await bridge.rough();
      if (mine === reads) keep(answer);
    } catch {}
  }

  /** Has the engine do what the user pressed; why it didn't, or null. */
  async function done(id: string, action: RoughAction): Promise<string | null> {
    try {
      if (action === "open") {
        await bridge.roughOpen(id);
        return null;
      }
      const { rough } = await bridge.roughSay(action, id);
      reads++; // a read under way is older than this
      read = rough;
      return null;
    } catch (error) {
      return `Not done: ${whyNot(error)}`;
    }
  }

  async function press(id: string, action: RoughAction): Promise<void> {
    if (pressed.get(id)?.busy) return;
    pressed.set(id, { busy: true, problem: null });
    changed();
    const problem = await done(id, action);
    if (problem && !read.some((one) => one.id === id)) failed(problem);
    pressed.set(id, { busy: false, problem });
    changed();
  }

  const handlers = { rough: ({ id, action }) => press(id, action) } satisfies Handlers;

  return { view, poll, handlers };
}

export type RoughPart = ReturnType<typeof roughPart>;
